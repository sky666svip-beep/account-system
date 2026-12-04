import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { getServerEnv } from "../config/env";
import { logger } from "../http/logger";
import { recordRateLimitBlockMetric } from "../observability/metrics";
import { buildCacheKey } from "./keys";
import {
  consumeMemorySlidingWindow,
  getRedisInstance,
  incrementMemoryWindow,
  type SlidingWindowConsumeResult,
} from "./redis";

const MAX_CLIENT_IP_LENGTH = 64;
const INVALID_IP_CHAR_REGEX = /[\s\u0000-\u001f\u007f]/;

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

/** 管理后台登录限流策略（比门户更严格） */
export const ADMIN_IP_LOGIN_RATE_LIMIT = {
  maxAttempts: 15,
  windowSeconds: 60,
} as const;

export const ADMIN_EMAIL_LOGIN_RATE_LIMIT = {
  maxAttempts: 5,
  windowSeconds: 300,
} as const;

/** 注册提交限流策略：单 IP 每 60 秒最多 20 次，单邮箱每 300 秒最多 10 次 */
export const IP_REGISTER_RATE_LIMIT = {
  maxAttempts: 20,
  windowSeconds: 60,
} as const;

export const EMAIL_REGISTER_RATE_LIMIT = {
  maxAttempts: 10,
  windowSeconds: 300,
} as const;

/** 自主改密限流策略：单 IP 每 60 秒最多 20 次，单主体每 300 秒最多 5 次 */
export const IP_CHANGE_PASSWORD_RATE_LIMIT = {
  maxAttempts: 20,
  windowSeconds: 60,
} as const;

export const SUBJECT_CHANGE_PASSWORD_RATE_LIMIT = {
  maxAttempts: 5,
  windowSeconds: 300,
} as const;

/**
 * Redis 原子双窗口加权滑动窗口限流 Lua 脚本（O(1) 内存、零 ZSET 膨胀）：
 * - 使用 Redis 服务端 TIME 计算时间槽，规避多副本节点时钟漂移
 * - 仅在加权估算值严格小于 limit 时 INCR 当前槽并设置 EXPIRE 2*W+1（超限不虚增计数）
 * - 精确计算等待时长并返回 retryAfterSeconds = max(1, ceil(waitMs / 1000))
 */
const ATOMIC_SLIDING_WINDOW_LUA = `
if redis.replicate_commands then
  redis.replicate_commands()
end
local limit = tonumber(ARGV[1])
local windowSec = tonumber(ARGV[2])
local windowMs = windowSec * 1000
local nowParts = redis.call('TIME')
local nowMs = tonumber(nowParts[1]) * 1000 + math.floor(tonumber(nowParts[2]) / 1000)
local bucket = math.floor(nowMs / windowMs)
local elapsed = nowMs - bucket * windowMs
local currKey = KEYS[1] .. ':w:' .. tostring(bucket)
local prevKey = KEYS[1] .. ':w:' .. tostring(bucket - 1)
local curr = tonumber(redis.call('GET', currKey) or '0')
local prev = tonumber(redis.call('GET', prevKey) or '0')
local weightedSum = curr * windowMs + prev * (windowMs - elapsed)
local limitScaled = limit * windowMs
if weightedSum < limitScaled then
  redis.call('INCR', currKey)
  redis.call('EXPIRE', currKey, windowSec * 2 + 1)
  return { 1, 0, tostring((weightedSum + windowMs) / windowMs) }
end
local waitMs
if curr >= limit then
  waitMs = windowMs - elapsed
else
  waitMs = math.ceil((weightedSum - limitScaled) / prev)
end
local retryAfter = math.max(1, math.ceil(waitMs / 1000))
return { 0, retryAfter, tostring(weightedSum / windowMs) }
`;

/**
 * Redis 原子固定窗口计数 Lua 脚本（向后兼容保留）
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

export interface RateLimitWindowPolicy {
  maxAttempts: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  blockedBy?: "ip" | "email" | "subject";
}

export interface DualDimensionRateLimitOptions {
  /** 可选业务命名空间（如 ""、"reset"、"register"、"admin-login"） */
  namespace?: string;
  ip: string;
  email: string;
  ipLimit: RateLimitWindowPolicy;
  emailLimit: RateLimitWindowPolicy;
}

/** 对规范化邮箱或主体标识计算 SHA-256 摘要，避免明文直接暴露在 Redis Key 中 */
export function hashEmailForRateLimit(email: string): string {
  const normalized = email.trim().toLowerCase();
  return createHash("sha256").update(normalized).digest("hex");
}

/** 校验并规范化客户端 IP（限长 64 字符、拒绝空白/控制字符、校验合法 IPv4/IPv6） */
function normalizeValidClientIp(raw: string | undefined | null): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_CLIENT_IP_LENGTH ||
    INVALID_IP_CHAR_REGEX.test(trimmed)
  ) {
    return null;
  }
  if (isIP(trimmed) !== 0) {
    return trimmed;
  }

  // 兼容反向代理附带端口的 [IPv6]:port 或 IPv4:port
  const ipv6WithPort = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(trimmed);
  if (ipv6WithPort && isIP(ipv6WithPort[1]) === 6) {
    return ipv6WithPort[1];
  }
  const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(trimmed);
  if (ipv4WithPort && isIP(ipv4WithPort[1]) === 4) {
    return ipv4WithPort[1];
  }

  return null;
}

/**
 * 从请求头提取客户端真实 IP：
 * - 仅当 TRUST_PROXY=true 时采信 X-Forwarded-For / X-Real-IP
 * - 严格校验 IP 格式与 64 字符上限，过滤非法控制字符、空白与超长脏头
 */
export function extractClientIp(request: Request): string {
  if (getServerEnv().TRUST_PROXY) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const firstToken = forwarded.split(",")[0];
      const validForwarded = normalizeValidClientIp(firstToken);
      if (validForwarded) {
        return validForwarded;
      }
    }

    const validRealIp = normalizeValidClientIp(
      request.headers.get("x-real-ip")
    );
    if (validRealIp) {
      return validRealIp;
    }
  }

  return "127.0.0.1";
}

/**
 * 通用双窗口加权滑动窗口限流消耗（Redis Lua 原子脚本 / 内存 Tier 2 等价同步实现）
 * 超限时绝不虚增计数，规避固定窗口边界 2× 突发穿透
 */
export async function consumeSlidingWindow(
  key: string,
  maxAttempts: number,
  windowSeconds: number,
  nowMs?: number
): Promise<SlidingWindowConsumeResult> {
  const safeLimit = Math.max(1, Math.floor(maxAttempts));
  const safeWindowSeconds = Math.max(1, Math.floor(windowSeconds));
  const redis = getRedisInstance();
  if (!redis) {
    return consumeMemorySlidingWindow(key, safeLimit, safeWindowSeconds, nowMs);
  }

  if (redis.status === "wait") {
    await redis.connect();
  }

  const raw = (await redis.eval(
    ATOMIC_SLIDING_WINDOW_LUA,
    1,
    key,
    String(safeLimit),
    String(safeWindowSeconds)
  )) as [number | string, number | string, number | string];

  return {
    allowed: Number(raw[0]) === 1,
    retryAfterSeconds: Math.max(0, Number(raw[1])),
    estimatedCount: Number(raw[2]) || 0,
  };
}

/** 通用原子固定窗口计数（保留兼容导出，新业务优先使用 consumeSlidingWindow） */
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

/** 在 Redis 存储异常时统一降级至进程内滑动窗口限流，避免防爆破防护彻底失效 */
function consumeMemoryDualDimensionRateLimit(params: {
  primaryKey: string;
  primaryLimit: RateLimitWindowPolicy;
  primaryBlockedBy: "ip";
  secondaryKey: string;
  secondaryLimit: RateLimitWindowPolicy;
  secondaryBlockedBy: "email" | "subject";
  namespace: string;
}): RateLimitResult {
  const primaryState = consumeMemorySlidingWindow(
    params.primaryKey,
    params.primaryLimit.maxAttempts,
    params.primaryLimit.windowSeconds
  );
  if (!primaryState.allowed) {
    recordRateLimitBlockMetric(params.namespace, params.primaryBlockedBy);
    return {
      allowed: false,
      retryAfterSeconds: primaryState.retryAfterSeconds,
      blockedBy: params.primaryBlockedBy,
    };
  }

  const secondaryState = consumeMemorySlidingWindow(
    params.secondaryKey,
    params.secondaryLimit.maxAttempts,
    params.secondaryLimit.windowSeconds
  );
  if (!secondaryState.allowed) {
    recordRateLimitBlockMetric(params.namespace, params.secondaryBlockedBy);
    return {
      allowed: false,
      retryAfterSeconds: secondaryState.retryAfterSeconds,
      blockedBy: params.secondaryBlockedBy,
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

/** 泛化双维度（IP + 邮箱哈希）滑动窗口限流校验，存储异常时自动降级至进程内内存滑动窗口 */
export async function checkDualDimensionRateLimit(
  options: DualDimensionRateLimitOptions
): Promise<RateLimitResult> {
  const normalizedIp =
    normalizeValidClientIp(options.ip) ??
    (options.ip.trim().slice(0, MAX_CLIENT_IP_LENGTH) || "127.0.0.1");
  const emailHash = hashEmailForRateLimit(options.email);
  const ns = options.namespace?.trim();

  const ipKey = ns
    ? buildCacheKey("rl", ns, "ip", normalizedIp)
    : buildCacheKey("rl", "ip", normalizedIp);
  const emailKey = ns
    ? buildCacheKey("rl", ns, "email", emailHash)
    : buildCacheKey("rl", "email", emailHash);

  try {
    const ipState = await consumeSlidingWindow(
      ipKey,
      options.ipLimit.maxAttempts,
      options.ipLimit.windowSeconds
    );
    if (!ipState.allowed) {
      recordRateLimitBlockMetric(ns || "login", "ip");
      return {
        allowed: false,
        retryAfterSeconds: ipState.retryAfterSeconds,
        blockedBy: "ip",
      };
    }

    const emailState = await consumeSlidingWindow(
      emailKey,
      options.emailLimit.maxAttempts,
      options.emailLimit.windowSeconds
    );
    if (!emailState.allowed) {
      recordRateLimitBlockMetric(ns || "login", "email");
      return {
        allowed: false,
        retryAfterSeconds: emailState.retryAfterSeconds,
        blockedBy: "email",
      };
    }

    return { allowed: true, retryAfterSeconds: 0 };
  } catch (error) {
    logger.warn("cache/rate-limiter", "限流存储异常，已降级至进程内滑动窗口限流", {
      error,
    });
    return consumeMemoryDualDimensionRateLimit({
      primaryKey: ipKey,
      primaryLimit: options.ipLimit,
      primaryBlockedBy: "ip",
      secondaryKey: emailKey,
      secondaryLimit: options.emailLimit,
      secondaryBlockedBy: "email",
      namespace: ns || "login",
    });
  }
}

/** 校验门户登录请求的 IP 与邮箱双维度滑动窗口限流配额 */
export async function checkLoginRateLimit(params: {
  ip: string;
  email: string;
}): Promise<RateLimitResult> {
  return checkDualDimensionRateLimit({
    ip: params.ip,
    email: params.email,
    ipLimit: IP_LOGIN_RATE_LIMIT,
    emailLimit: EMAIL_LOGIN_RATE_LIMIT,
  });
}

/** 校验找回密码提交接口的防爆破限流（同 IP 20 次/分钟，同邮箱 10 次/5 分钟） */
export async function checkResetPasswordRateLimit(params: {
  ip: string;
  email: string;
}): Promise<RateLimitResult> {
  return checkDualDimensionRateLimit({
    namespace: "reset",
    ip: params.ip,
    email: params.email,
    ipLimit: IP_LOGIN_RATE_LIMIT,
    emailLimit: { maxAttempts: 10, windowSeconds: 300 },
  });
}

/** 校验管理后台登录请求的 IP 与邮箱双维度防爆破限流 */
export async function checkAdminLoginRateLimit(params: {
  ip: string;
  email: string;
}): Promise<RateLimitResult> {
  return checkDualDimensionRateLimit({
    namespace: "admin-login",
    ip: params.ip,
    email: params.email,
    ipLimit: ADMIN_IP_LOGIN_RATE_LIMIT,
    emailLimit: ADMIN_EMAIL_LOGIN_RATE_LIMIT,
  });
}

/** 校验注册提交接口的防枚举限流（同 IP 20 次/60 秒，同邮箱 10 次/300 秒） */
export async function checkRegisterRateLimit(params: {
  ip: string;
  email: string;
}): Promise<RateLimitResult> {
  return checkDualDimensionRateLimit({
    namespace: "register",
    ip: params.ip,
    email: params.email,
    ipLimit: IP_REGISTER_RATE_LIMIT,
    emailLimit: EMAIL_REGISTER_RATE_LIMIT,
  });
}

/** 校验双端自主修改密码接口的防爆破限流（同 IP 20 次/60 秒，同主体 ID 5 次/300 秒） */
export async function checkChangePasswordRateLimit(params: {
  ip: string;
  subjectId: string;
  namespace?: string;
}): Promise<RateLimitResult> {
  const normalizedIp =
    normalizeValidClientIp(params.ip) ??
    (params.ip.trim().slice(0, MAX_CLIENT_IP_LENGTH) || "127.0.0.1");
  const subjectHash = hashEmailForRateLimit(params.subjectId);
  const ns = params.namespace?.trim() || "change-password";

  const ipKey = buildCacheKey("rl", ns, "ip", normalizedIp);
  const subjectKey = buildCacheKey("rl", ns, "subject", subjectHash);

  try {
    const ipState = await consumeSlidingWindow(
      ipKey,
      IP_CHANGE_PASSWORD_RATE_LIMIT.maxAttempts,
      IP_CHANGE_PASSWORD_RATE_LIMIT.windowSeconds
    );
    if (!ipState.allowed) {
      recordRateLimitBlockMetric(ns, "ip");
      return {
        allowed: false,
        retryAfterSeconds: ipState.retryAfterSeconds,
        blockedBy: "ip",
      };
    }

    const subjectState = await consumeSlidingWindow(
      subjectKey,
      SUBJECT_CHANGE_PASSWORD_RATE_LIMIT.maxAttempts,
      SUBJECT_CHANGE_PASSWORD_RATE_LIMIT.windowSeconds
    );
    if (!subjectState.allowed) {
      recordRateLimitBlockMetric(ns, "subject");
      return {
        allowed: false,
        retryAfterSeconds: subjectState.retryAfterSeconds,
        blockedBy: "subject",
      };
    }

    return { allowed: true, retryAfterSeconds: 0 };
  } catch (error) {
    logger.warn("cache/rate-limiter", "改密限流存储异常，已降级至进程内滑动窗口限流", {
      error,
    });
    return consumeMemoryDualDimensionRateLimit({
      primaryKey: ipKey,
      primaryLimit: IP_CHANGE_PASSWORD_RATE_LIMIT,
      primaryBlockedBy: "ip",
      secondaryKey: subjectKey,
      secondaryLimit: SUBJECT_CHANGE_PASSWORD_RATE_LIMIT,
      secondaryBlockedBy: "subject",
      namespace: ns,
    });
  }
}
