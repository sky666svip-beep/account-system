import { createHash } from "node:crypto";
import { getServerEnv } from "@/server/config/env";
import { buildCacheKey } from "./keys";
import { getRedisInstance, incrementMemoryWindow } from "./redis";

/** 登录接口 IP 维度限流策略：单 IP 每 60 秒最多 20 次请求 */
export const IP_LOGIN_RATE_LIMIT = {
  maxAttempts: 20,
  windowSeconds: 60,
} as const;

/** 登录接口邮箱维度限流策略：单邮箱每 300 秒最多 5 次请求 */
export const EMAIL_LOGIN_RATE_LIMIT = {
  maxAttempts: 5,
  windowSeconds: 300,
} as const;

/**
 * Redis 原子固定窗口计数 Lua 脚本
 * 保证 INCR 与 EXPIRE 原子执行，并在极端异常 TTL 丢失时自动兜底续期
 */
const ATOMIC_FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  blockedBy?: "ip" | "email";
}

/** 对规范化邮箱计算 SHA-256 摘要，避免明文邮箱直接暴露在 Redis Key 中 */
export function hashEmailForRateLimit(email: string): string {
  const normalized = email.trim().toLowerCase();
  return createHash("sha256").update(normalized).digest("hex");
}

/** 从请求头提取客户端真实 IP（仅当 TRUST_PROXY=true 时信任 X-Forwarded-For / X-Real-IP，防伪造绕过限流） */
export function extractClientIp(request: Request): string {
  if (getServerEnv().TRUST_PROXY) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const firstIp = forwarded.split(",")[0]?.trim();
      if (firstIp) {
        return firstIp;
      }
    }

    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) {
      return realIp;
    }
  }

  return "127.0.0.1";
}

/** 通用原子固定窗口计数（Redis 模式使用 Lua 脚本，内存模式使用等价原子计数） */
export async function incrementFixedWindowCounter(
  key: string,
  windowSeconds: number
): Promise<{ count: number; ttlSeconds: number }> {
  const redis = getRedisInstance();
  if (!redis) {
    return incrementMemoryWindow(key, windowSeconds);
  }

  if (redis.status === "wait") {
    await redis.connect();
  }

  const raw = (await redis.eval(
    ATOMIC_FIXED_WINDOW_LUA,
    1,
    key,
    String(windowSeconds)
  )) as [number | string, number | string];

  const count = Number(raw[0]);
  const ttlSeconds = Math.max(1, Number(raw[1]));
  return { count, ttlSeconds };
}

/**
 * 校验登录请求的 IP 与邮箱双维度限流配额
 * 优先校验 IP 维度，再校验邮箱哈希维度；Redis 短暂异常时降级放行避免全站阻断
 */
export async function checkLoginRateLimit(params: {
  ip: string;
  email: string;
}): Promise<RateLimitResult> {
  const normalizedIp = params.ip.trim() || "127.0.0.1";
  const emailHash = hashEmailForRateLimit(params.email);

  const ipKey = buildCacheKey("rl", "ip", normalizedIp);
  const emailKey = buildCacheKey("rl", "email", emailHash);

  try {
    const ipState = await incrementFixedWindowCounter(
      ipKey,
      IP_LOGIN_RATE_LIMIT.windowSeconds
    );
    if (ipState.count > IP_LOGIN_RATE_LIMIT.maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: ipState.ttlSeconds,
        blockedBy: "ip",
      };
    }

    const emailState = await incrementFixedWindowCounter(
      emailKey,
      EMAIL_LOGIN_RATE_LIMIT.windowSeconds
    );
    if (emailState.count > EMAIL_LOGIN_RATE_LIMIT.maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: emailState.ttlSeconds,
        blockedBy: "email",
      };
    }

    return {
      allowed: true,
      retryAfterSeconds: 0,
    };
  } catch (error) {
    console.warn("[rate-limiter] 限流存储异常，已降级放行:", error);
    return {
      allowed: true,
      retryAfterSeconds: 0,
    };
  }
}

/** 校验找回密码提交接口的防爆破限流（同 IP 20 次/分钟，同邮箱 10 次/5 分钟） */
export async function checkResetPasswordRateLimit(params: {
  ip: string;
  email: string;
}): Promise<RateLimitResult> {
  const normalizedIp = params.ip.trim() || "127.0.0.1";
  const emailHash = hashEmailForRateLimit(params.email);

  const ipKey = buildCacheKey("rl", "reset", "ip", normalizedIp);
  const emailKey = buildCacheKey("rl", "reset", "email", emailHash);

  try {
    const ipState = await incrementFixedWindowCounter(
      ipKey,
      IP_LOGIN_RATE_LIMIT.windowSeconds
    );
    if (ipState.count > IP_LOGIN_RATE_LIMIT.maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: ipState.ttlSeconds,
        blockedBy: "ip",
      };
    }

    const emailState = await incrementFixedWindowCounter(emailKey, 300);
    if (emailState.count > 10) {
      return {
        allowed: false,
        retryAfterSeconds: emailState.ttlSeconds,
        blockedBy: "email",
      };
    }

    return { allowed: true, retryAfterSeconds: 0 };
  } catch (error) {
    console.warn("[rate-limiter] 重置密码限流存储异常，已降级放行:", error);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
