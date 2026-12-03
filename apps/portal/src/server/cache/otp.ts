import {
  createHmac,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { isWeakOrPlaceholderSecret } from "@account-system/shared/auth/jwt";
import {
  buildCacheKey,
  cacheClient,
  consumeSlidingWindow,
  getRedisInstance,
  hashEmailForRateLimit,
  mutateSecurityCacheSync,
} from "@account-system/shared/cache";
import type { VerificationPurpose } from "@account-system/shared/types";

/** 验证码有效期：5 分钟（300 秒） */
export const OTP_TTL_SECONDS = 300;
/** 同邮箱同场景发送冷却：60 秒 */
export const OTP_COOLDOWN_SECONDS = 60;
/** 单次验证码最多允许试错次数，超过立即作废 */
export const OTP_MAX_ATTEMPTS = 5;

/** 发码接口 IP 维度限流：15 次 / 10 分钟 */
export const OTP_IP_RATE_LIMIT = {
  maxAttempts: 15,
  windowSeconds: 600,
} as const;

/** 发码接口单邮箱维度限流：10 次 / 小时 */
export const OTP_EMAIL_RATE_LIMIT = {
  maxAttempts: 10,
  windowSeconds: 3_600,
} as const;

const DEV_OTP_HMAC_FALLBACK =
  "dev-fallback-otp-hmac-secret-key-at-least-32-bytes";
const OTP_HMAC_KDF_DOMAIN = "account-system:otp-hmac:v1";

/** Redis 原子写入 Hash + PEXPIRE（基于 Redis TIME 计算过期时间戳，消除多副本时钟漂移） */
const ATOMIC_OTP_SET_LUA = `
if redis.replicate_commands then
  redis.replicate_commands()
end
local nowParts = redis.call('TIME')
local nowMs = tonumber(nowParts[1]) * 1000 + math.floor(tonumber(nowParts[2]) / 1000)
local ttlMs = tonumber(ARGV[3])
local expiresAt = nowMs + ttlMs
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1], 'hash', ARGV[1], 'attempts', '0', 'expires_at', tostring(expiresAt), 'cid', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ttlMs)
return 1
`;

/**
 * Redis 单脚本原子校验并一次性消费 OTP：
 * 1. 基于 Redis TIME 校验过期与完整性
 * 2. 固定 64 字节 hex 常量时间异或循环比对（严禁短路）
 * 3. 命中立即 DEL 返回 OK；失败 HINCRBY attempts 1（天然保留原 TTL）并在达上限时立即 DEL
 */
const ATOMIC_OTP_VERIFY_LUA = `
if redis.replicate_commands then
  redis.replicate_commands()
end
local key = KEYS[1]
local submitted = ARGV[1]
local maxAttempts = tonumber(ARGV[2])
local nowParts = redis.call('TIME')
local nowMs = tonumber(nowParts[1]) * 1000 + math.floor(tonumber(nowParts[2]) / 1000)

local values = redis.call('HMGET', key, 'hash', 'attempts', 'expires_at')
local storedHash = values[1]
local attemptsRaw = values[2]
local expiresAtRaw = values[3]

if not storedHash or not attemptsRaw or not expiresAtRaw then
  return { 'EXPIRED_OR_MISSING', 0 }
end

local expiresAt = tonumber(expiresAtRaw)
local attempts = tonumber(attemptsRaw)
if not expiresAt or not attempts or nowMs >= expiresAt then
  redis.call('DEL', key)
  return { 'EXPIRED_OR_MISSING', 0 }
end

if #storedHash ~= 64 or #submitted ~= 64 then
  redis.call('DEL', key)
  return { 'EXPIRED_OR_MISSING', 0 }
end

local diff = 0
for i = 1, 64 do
  diff = bit.bor(diff, bit.bxor(string.byte(storedHash, i), string.byte(submitted, i)))
end

if diff == 0 then
  redis.call('DEL', key)
  return { 'OK', 0 }
end

local nextAttempts = redis.call('HINCRBY', key, 'attempts', 1)
if nextAttempts >= maxAttempts then
  redis.call('DEL', key)
  return { 'MAX_ATTEMPTS_EXCEEDED', 0 }
end

return { 'INVALID_CODE', maxAttempts - nextAttempts }
`;

/** Redis 原子 CAS 回滚 OTP Hash：仅删除匹配 challengeId 的记录，避免误删新发验证码 */
const ATOMIC_OTP_ROLLBACK_LUA = `
if redis.call('HGET', KEYS[1], 'cid') == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

interface StoredOtpRecord {
  hash: string;
  attempts: number;
  expiresAt: number;
  challengeId?: string;
}

export type OtpQuotaFailureReason =
  | "IP_RATE_LIMITED"
  | "COOLDOWN"
  | "EMAIL_RATE_LIMITED";

export type IssueOtpResult =
  | {
      ok: true;
      code: string;
      challengeId: string;
      cooldownSeconds: number;
      expiresInSeconds: number;
    }
  | {
      ok: false;
      reason: OtpQuotaFailureReason;
      retryAfterSeconds: number;
    };

export type VerifyOtpResult =
  | { ok: true }
  | {
      ok: false;
      reason: "EXPIRED_OR_MISSING" | "INVALID_CODE" | "MAX_ATTEMPTS_EXCEEDED";
      remainingAttempts?: number;
    };

function resolveRawOtpBaseSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && configured.length >= 32) {
    if (
      process.env.NODE_ENV === "production" &&
      isWeakOrPlaceholderSecret(configured)
    ) {
      throw new Error(
        "生产环境严禁使用弱密钥或模板占位 JWT_SECRET，请替换为随机高熵密钥"
      );
    }
    return configured;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "生产环境必须配置至少 32 字节长度的 JWT_SECRET 环境变量以派生 OTP 密钥"
    );
  }

  return configured || DEV_OTP_HMAC_FALLBACK;
}

/** 从基础密钥经域分离派生独立 OTP HMAC-SHA256 子密钥（不直接复用原始 JWT 签发密钥） */
function deriveOtpHmacKey(): Buffer {
  return createHmac("sha256", resolveRawOtpBaseSecret())
    .update(OTP_HMAC_KDF_DOMAIN)
    .digest();
}

/** 生成 6 位密码学安全随机数字验证码 */
export function generateSixDigitOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/** 计算域分离的 OTP HMAC-SHA256 哈希（严禁在缓存中明文落盘验证码） */
export function hashOtpCode(params: {
  email: string;
  purpose: VerificationPurpose;
  code: string;
}): string {
  const normalizedEmail = params.email.trim().toLowerCase();
  return createHmac("sha256", deriveOtpHmacKey())
    .update(`${params.purpose}:${normalizedEmail}:${params.code}`)
    .digest("hex");
}

export function getOtpCodeCacheKey(
  purpose: VerificationPurpose,
  email: string
): string {
  return buildCacheKey("otp", "code", purpose, hashEmailForRateLimit(email));
}

export function getOtpCooldownCacheKey(
  purpose: VerificationPurpose,
  email: string
): string {
  return buildCacheKey("otp", "cd", purpose, hashEmailForRateLimit(email));
}

function getOtpIpLimitKey(ip: string): string {
  return buildCacheKey("otp", "rl", "ip", ip.trim() || "127.0.0.1");
}

function getOtpEmailLimitKey(email: string): string {
  return buildCacheKey("otp", "rl", "email", hashEmailForRateLimit(email));
}

function constantTimeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/** 前置校验发码接口 IP 维度双窗口滑动窗口限流（可在触库前调用封堵邮箱枚举） */
export async function checkOtpIpRateLimit(
  ip: string
): Promise<
  | { ok: true }
  | { ok: false; reason: "IP_RATE_LIMITED"; retryAfterSeconds: number }
> {
  const ipState = await consumeSlidingWindow(
    getOtpIpLimitKey(ip),
    OTP_IP_RATE_LIMIT.maxAttempts,
    OTP_IP_RATE_LIMIT.windowSeconds
  );
  if (!ipState.allowed) {
    return {
      ok: false,
      reason: "IP_RATE_LIMITED",
      retryAfterSeconds: ipState.retryAfterSeconds,
    };
  }
  return { ok: true };
}

/**
 * 原子校验发码配额并抢占带唯一 challengeId 的 60s 冷却锁：
 * 1. IP 滑动窗口限流（支持调用方已前置检查时跳过避免重复计数）
 * 2. SET NX EX 原子抢占冷却锁，彻底消除并发连发多封 SMTP 邮件竞态
 * 3. 单邮箱小时滑动窗口限流（超限时 CAS 释放刚抢占的冷却锁）
 */
async function enforceAndAcquireOtpSlot(params: {
  email: string;
  purpose: VerificationPurpose;
  ip: string;
  skipIpRateLimit?: boolean;
}): Promise<
  | { ok: true; challengeId: string }
  | {
      ok: false;
      reason: OtpQuotaFailureReason;
      retryAfterSeconds: number;
    }
> {
  if (!params.skipIpRateLimit) {
    const ipQuota = await checkOtpIpRateLimit(params.ip);
    if (!ipQuota.ok) {
      return ipQuota;
    }
  }

  const cooldownKey = getOtpCooldownCacheKey(params.purpose, params.email);
  const challengeId = randomUUID();
  const acquiredCooldown = await cacheClient.setNx(
    cooldownKey,
    challengeId,
    OTP_COOLDOWN_SECONDS
  );

  if (!acquiredCooldown) {
    const cooldownTtl = await cacheClient.ttl(cooldownKey);
    return {
      ok: false,
      reason: "COOLDOWN",
      retryAfterSeconds: cooldownTtl > 0 ? cooldownTtl : OTP_COOLDOWN_SECONDS,
    };
  }

  const emailState = await consumeSlidingWindow(
    getOtpEmailLimitKey(params.email),
    OTP_EMAIL_RATE_LIMIT.maxAttempts,
    OTP_EMAIL_RATE_LIMIT.windowSeconds
  );
  if (!emailState.allowed) {
    await cacheClient.delIfEquals(cooldownKey, challengeId).catch(() => {});
    return {
      ok: false,
      reason: "EMAIL_RATE_LIMITED",
      retryAfterSeconds: emailState.retryAfterSeconds,
    };
  }

  return { ok: true, challengeId };
}

async function storeOtpRecord(params: {
  codeKey: string;
  hash: string;
  challengeId: string;
}): Promise<void> {
  const redis = getRedisInstance();
  if (redis) {
    if (redis.status === "wait") {
      await redis.connect();
    }
    await redis.eval(
      ATOMIC_OTP_SET_LUA,
      1,
      params.codeKey,
      params.hash,
      params.challengeId,
      String(OTP_TTL_SECONDS * 1_000)
    );
    return;
  }

  const record: StoredOtpRecord = {
    hash: params.hash,
    attempts: 0,
    expiresAt: Date.now() + OTP_TTL_SECONDS * 1_000,
    challengeId: params.challengeId,
  };
  await cacheClient.set(
    params.codeKey,
    JSON.stringify(record),
    OTP_TTL_SECONDS
  );
}

/**
 * 签发并缓存 6 位邮箱验证码（执行滑动窗口限流、原子冷却锁抢占与域分离 HMAC-SHA256 哈希落缓存）
 */
export async function issueOtpChallenge(params: {
  email: string;
  purpose: VerificationPurpose;
  ip: string;
  skipIpRateLimit?: boolean;
}): Promise<IssueOtpResult> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const slot = await enforceAndAcquireOtpSlot({
    email: normalizedEmail,
    purpose: params.purpose,
    ip: params.ip,
    skipIpRateLimit: params.skipIpRateLimit,
  });

  if (!slot.ok) {
    return slot;
  }

  const code = generateSixDigitOtp();
  const hash = hashOtpCode({
    email: normalizedEmail,
    purpose: params.purpose,
    code,
  });
  const codeKey = getOtpCodeCacheKey(params.purpose, normalizedEmail);
  const cooldownKey = getOtpCooldownCacheKey(params.purpose, normalizedEmail);

  try {
    await storeOtpRecord({
      codeKey,
      hash,
      challengeId: slot.challengeId,
    });
  } catch (error) {
    await cacheClient.delIfEquals(cooldownKey, slot.challengeId).catch(() => {});
    throw error;
  }

  return {
    ok: true,
    code,
    challengeId: slot.challengeId,
    cooldownSeconds: OTP_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_TTL_SECONDS,
  };
}

/**
 * 防枚举静默冷却占位（用于找回密码邮箱不存在场景：施加同等限流与原子 60s 冷却，但不落码不发信）
 */
export async function reserveSilentOtpCooldown(params: {
  email: string;
  purpose: VerificationPurpose;
  ip: string;
  skipIpRateLimit?: boolean;
}): Promise<
  | {
      ok: true;
      challengeId: string;
      cooldownSeconds: number;
      expiresInSeconds: number;
    }
  | {
      ok: false;
      reason: OtpQuotaFailureReason;
      retryAfterSeconds: number;
    }
> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const slot = await enforceAndAcquireOtpSlot({
    email: normalizedEmail,
    purpose: params.purpose,
    ip: params.ip,
    skipIpRateLimit: params.skipIpRateLimit,
  });

  if (!slot.ok) {
    return slot;
  }

  return {
    ok: true,
    challengeId: slot.challengeId,
    cooldownSeconds: OTP_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_TTL_SECONDS,
  };
}

/**
 * SMTP 投递失败时原子回滚已写入的验证码与冷却锁：
 * 传入 challengeId 时采用 CAS 删除，确保仅回滚本次失败挑战、不误删并发/后续新签发记录
 */
export async function rollbackOtpChallenge(params: {
  email: string;
  purpose: VerificationPurpose;
  challengeId?: string;
}): Promise<void> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const codeKey = getOtpCodeCacheKey(params.purpose, normalizedEmail);
  const cooldownKey = getOtpCooldownCacheKey(params.purpose, normalizedEmail);

  if (!params.challengeId) {
    await Promise.all([cacheClient.del(codeKey), cacheClient.del(cooldownKey)]);
    return;
  }

  const targetChallengeId = params.challengeId;
  const redis = getRedisInstance();

  const rollbackCode = async (): Promise<void> => {
    if (redis) {
      if (redis.status === "wait") {
        await redis.connect();
      }
      await redis.eval(
        ATOMIC_OTP_ROLLBACK_LUA,
        1,
        codeKey,
        targetChallengeId
      );
      return;
    }

    mutateSecurityCacheSync<void>(codeKey, (current) => {
      if (!current) {
        return { action: { op: "noop" }, result: undefined };
      }
      try {
        const parsed = JSON.parse(current.value) as Partial<StoredOtpRecord>;
        if (parsed.challengeId === targetChallengeId) {
          return { action: { op: "delete" }, result: undefined };
        }
      } catch {
        // 忽略损坏记录，避免误删其他结构
      }
      return { action: { op: "noop" }, result: undefined };
    });
  };

  await Promise.all([
    rollbackCode(),
    cacheClient.delIfEquals(cooldownKey, targetChallengeId),
  ]);
}

/** 内存模式零 await 全同步原子校验消费（依托 Node 单线程与 Tier 1 安全桶杜绝 TOCTOU） */
function verifyAndConsumeMemoryOtp(
  codeKey: string,
  submittedHash: string
): VerifyOtpResult {
  return mutateSecurityCacheSync<VerifyOtpResult>(codeKey, (current) => {
    if (!current) {
      return {
        action: { op: "noop" },
        result: { ok: false, reason: "EXPIRED_OR_MISSING" },
      };
    }

    let record: Partial<StoredOtpRecord>;
    try {
      record = JSON.parse(current.value) as Partial<StoredOtpRecord>;
    } catch {
      return {
        action: { op: "delete" },
        result: { ok: false, reason: "EXPIRED_OR_MISSING" },
      };
    }

    const now = Date.now();
    if (
      !record ||
      typeof record.hash !== "string" ||
      typeof record.attempts !== "number" ||
      typeof record.expiresAt !== "number" ||
      now >= record.expiresAt
    ) {
      return {
        action: { op: "delete" },
        result: { ok: false, reason: "EXPIRED_OR_MISSING" },
      };
    }

    if (constantTimeHexEquals(record.hash, submittedHash)) {
      return {
        action: { op: "delete" },
        result: { ok: true },
      };
    }

    const nextAttempts = record.attempts + 1;
    if (nextAttempts >= OTP_MAX_ATTEMPTS) {
      return {
        action: { op: "delete" },
        result: { ok: false, reason: "MAX_ATTEMPTS_EXCEEDED" },
      };
    }

    const remainingTtlMs = Math.max(
      1,
      Math.min(current.remainingTtlMs, record.expiresAt - now)
    );

    return {
      action: {
        op: "set",
        value: JSON.stringify({
          hash: record.hash,
          attempts: nextAttempts,
          expiresAt: record.expiresAt,
          ...(record.challengeId ? { challengeId: record.challengeId } : {}),
        } satisfies StoredOtpRecord),
        ttlMs: remainingTtlMs,
      },
      result: {
        ok: false,
        reason: "INVALID_CODE",
        remainingAttempts: OTP_MAX_ATTEMPTS - nextAttempts,
      },
    };
  });
}

/**
 * 原子校验并一次性消费验证码：
 * - Redis 模式：单条 Lua 脚本完成过期检查、64 字节常量时间异或比对、命中 DEL 或失败 HINCRBY
 * - 内存模式：零 await 同步原子校验消费（timingSafeEqual + Tier 1 安全桶），彻底封堵并发重放与绕过 5 次上限
 */
export async function verifyAndConsumeOtp(params: {
  email: string;
  purpose: VerificationPurpose;
  code: string;
}): Promise<VerifyOtpResult> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const codeKey = getOtpCodeCacheKey(params.purpose, normalizedEmail);
  const submittedHash = hashOtpCode({
    email: normalizedEmail,
    purpose: params.purpose,
    code: params.code.trim(),
  });

  const redis = getRedisInstance();
  if (!redis) {
    return verifyAndConsumeMemoryOtp(codeKey, submittedHash);
  }

  if (redis.status === "wait") {
    await redis.connect();
  }

  const raw = (await redis.eval(
    ATOMIC_OTP_VERIFY_LUA,
    1,
    codeKey,
    submittedHash,
    String(OTP_MAX_ATTEMPTS)
  )) as [string, number | string];

  const status = raw?.[0];
  if (status === "OK") {
    return { ok: true };
  }
  if (status === "MAX_ATTEMPTS_EXCEEDED") {
    return { ok: false, reason: "MAX_ATTEMPTS_EXCEEDED" };
  }
  if (status === "INVALID_CODE") {
    return {
      ok: false,
      reason: "INVALID_CODE",
      remainingAttempts: Math.max(0, Number(raw[1]) || 0),
    };
  }
  return { ok: false, reason: "EXPIRED_OR_MISSING" };
}
