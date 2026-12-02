import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { VerificationPurpose } from "@/lib/types";
import { buildCacheKey } from "./keys";
import {
  hashEmailForRateLimit,
  incrementFixedWindowCounter,
} from "./rate-limiter";
import { cacheClient } from "./redis";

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

interface StoredOtpRecord {
  hash: string;
  attempts: number;
  expiresAt: number;
}

export type IssueOtpResult =
  | {
      ok: true;
      code: string;
      cooldownSeconds: number;
      expiresInSeconds: number;
    }
  | {
      ok: false;
      reason: "IP_RATE_LIMITED" | "COOLDOWN" | "EMAIL_RATE_LIMITED";
      retryAfterSeconds: number;
    };

export type VerifyOtpResult =
  | { ok: true }
  | {
      ok: false;
      reason: "EXPIRED_OR_MISSING" | "INVALID_CODE" | "MAX_ATTEMPTS_EXCEEDED";
      remainingAttempts?: number;
    };

function getOtpHmacSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && configured.length >= 32) {
    return configured;
  }
  return configured || DEV_OTP_HMAC_FALLBACK;
}

/** 生成 6 位密码学安全随机数字验证码 */
export function generateSixDigitOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/** 计算域隔离的 OTP HMAC-SHA256 哈希（严禁在缓存中明文落盘验证码） */
export function hashOtpCode(params: {
  email: string;
  purpose: VerificationPurpose;
  code: string;
}): string {
  const normalizedEmail = params.email.trim().toLowerCase();
  return createHmac("sha256", getOtpHmacSecret())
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

/** 校验发码 IP 限流、60s 冷却与邮箱小时限流 */
async function enforceOtpSendQuota(params: {
  email: string;
  purpose: VerificationPurpose;
  ip: string;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      reason: "IP_RATE_LIMITED" | "COOLDOWN" | "EMAIL_RATE_LIMITED";
      retryAfterSeconds: number;
    }
> {
  const ipState = await incrementFixedWindowCounter(
    getOtpIpLimitKey(params.ip),
    OTP_IP_RATE_LIMIT.windowSeconds
  );
  if (ipState.count > OTP_IP_RATE_LIMIT.maxAttempts) {
    return {
      ok: false,
      reason: "IP_RATE_LIMITED",
      retryAfterSeconds: ipState.ttlSeconds,
    };
  }

  const cooldownKey = getOtpCooldownCacheKey(params.purpose, params.email);
  const cooldownTtl = await cacheClient.ttl(cooldownKey);
  if (cooldownTtl > 0) {
    return {
      ok: false,
      reason: "COOLDOWN",
      retryAfterSeconds: cooldownTtl,
    };
  }

  const emailState = await incrementFixedWindowCounter(
    getOtpEmailLimitKey(params.email),
    OTP_EMAIL_RATE_LIMIT.windowSeconds
  );
  if (emailState.count > OTP_EMAIL_RATE_LIMIT.maxAttempts) {
    return {
      ok: false,
      reason: "EMAIL_RATE_LIMITED",
      retryAfterSeconds: emailState.ttlSeconds,
    };
  }

  return { ok: true };
}

/**
 * 签发并缓存 6 位邮箱验证码（执行限流、冷却与 HMAC-SHA256 哈希落缓存）
 */
export async function issueOtpChallenge(params: {
  email: string;
  purpose: VerificationPurpose;
  ip: string;
}): Promise<IssueOtpResult> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const quota = await enforceOtpSendQuota({
    email: normalizedEmail,
    purpose: params.purpose,
    ip: params.ip,
  });

  if (!quota.ok) {
    return quota;
  }

  const code = generateSixDigitOtp();
  const hash = hashOtpCode({
    email: normalizedEmail,
    purpose: params.purpose,
    code,
  });

  const record: StoredOtpRecord = {
    hash,
    attempts: 0,
    expiresAt: Date.now() + OTP_TTL_SECONDS * 1_000,
  };

  await Promise.all([
    cacheClient.set(
      getOtpCodeCacheKey(params.purpose, normalizedEmail),
      JSON.stringify(record),
      OTP_TTL_SECONDS
    ),
    cacheClient.set(
      getOtpCooldownCacheKey(params.purpose, normalizedEmail),
      "1",
      OTP_COOLDOWN_SECONDS
    ),
  ]);

  return {
    ok: true,
    code,
    cooldownSeconds: OTP_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_TTL_SECONDS,
  };
}

/**
 * 防枚举静默冷却占位（用于找回密码邮箱不存在场景：施加同等限流与 60s 冷却，但不落码不发信）
 */
export async function reserveSilentOtpCooldown(params: {
  email: string;
  purpose: VerificationPurpose;
  ip: string;
}): Promise<
  | { ok: true; cooldownSeconds: number; expiresInSeconds: number }
  | {
      ok: false;
      reason: "IP_RATE_LIMITED" | "COOLDOWN" | "EMAIL_RATE_LIMITED";
      retryAfterSeconds: number;
    }
> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const quota = await enforceOtpSendQuota({
    email: normalizedEmail,
    purpose: params.purpose,
    ip: params.ip,
  });

  if (!quota.ok) {
    return quota;
  }

  await cacheClient.set(
    getOtpCooldownCacheKey(params.purpose, normalizedEmail),
    "1",
    OTP_COOLDOWN_SECONDS
  );

  return {
    ok: true,
    cooldownSeconds: OTP_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_TTL_SECONDS,
  };
}

/** SMTP 投递失败时回滚已写入的验证码与冷却锁，避免用户被无故锁定 60 秒 */
export async function rollbackOtpChallenge(params: {
  email: string;
  purpose: VerificationPurpose;
}): Promise<void> {
  const normalizedEmail = params.email.trim().toLowerCase();
  await Promise.all([
    cacheClient.del(getOtpCodeCacheKey(params.purpose, normalizedEmail)),
    cacheClient.del(getOtpCooldownCacheKey(params.purpose, normalizedEmail)),
  ]);
}

/**
 * 校验并一次性消费验证码：
 * - 验证通过立即销毁，不可重复使用
 * - 错误时累计试错次数（保留原剩余 TTL），达到 5 次立即作废销毁
 */
export async function verifyAndConsumeOtp(params: {
  email: string;
  purpose: VerificationPurpose;
  code: string;
}): Promise<VerifyOtpResult> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const codeKey = getOtpCodeCacheKey(params.purpose, normalizedEmail);
  const raw = await cacheClient.get(codeKey);

  if (!raw) {
    return { ok: false, reason: "EXPIRED_OR_MISSING" };
  }

  let record: StoredOtpRecord;
  try {
    record = JSON.parse(raw) as StoredOtpRecord;
  } catch {
    await cacheClient.del(codeKey);
    return { ok: false, reason: "EXPIRED_OR_MISSING" };
  }

  if (
    !record ||
    typeof record.hash !== "string" ||
    typeof record.attempts !== "number" ||
    typeof record.expiresAt !== "number" ||
    Date.now() >= record.expiresAt
  ) {
    await cacheClient.del(codeKey);
    return { ok: false, reason: "EXPIRED_OR_MISSING" };
  }

  const submittedHash = hashOtpCode({
    email: normalizedEmail,
    purpose: params.purpose,
    code: params.code.trim(),
  });

  if (constantTimeHexEquals(record.hash, submittedHash)) {
    await cacheClient.del(codeKey);
    return { ok: true };
  }

  const nextAttempts = record.attempts + 1;
  if (nextAttempts >= OTP_MAX_ATTEMPTS) {
    await cacheClient.del(codeKey);
    return { ok: false, reason: "MAX_ATTEMPTS_EXCEEDED" };
  }

  const remainingSeconds = Math.max(
    1,
    Math.ceil((record.expiresAt - Date.now()) / 1_000)
  );
  await cacheClient.set(
    codeKey,
    JSON.stringify({
      hash: record.hash,
      attempts: nextAttempts,
      expiresAt: record.expiresAt,
    } satisfies StoredOtpRecord),
    remainingSeconds
  );

  return {
    ok: false,
    reason: "INVALID_CODE",
    remainingAttempts: OTP_MAX_ATTEMPTS - nextAttempts,
  };
}
