import type { Locale } from "@/lib/i18n";
import type {
  AccountProfile,
  ResetPasswordResult,
  SendCodeResult,
} from "@/lib/types";
import {
  registerSchema,
  resetPasswordSchema,
  sendCodeSchema,
} from "@/lib/validations/auth";
import {
  getAllowedEmailDomainsHint,
  isAllowedRegistrationEmail,
} from "@/lib/validations/email-policy";
import { signSessionToken, verifySessionToken } from "@/server/auth/jwt";
import {
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from "@/server/auth/password";
import {
  issueOtpChallenge,
  reserveSilentOtpCooldown,
  rollbackOtpChallenge,
  verifyAndConsumeOtp,
  type VerifyOtpResult,
} from "@/server/cache/otp";
import {
  checkLoginRateLimit,
  checkResetPasswordRateLimit,
} from "@/server/cache/rate-limiter";
import { buildCacheKey } from "@/server/cache/keys";
import { cacheClient } from "@/server/cache/redis";
import { sendVerificationEmail } from "@/server/mail/mailer";
import { auditLogRepository } from "@/server/repositories/audit-log.repository";
import { sessionRepository } from "@/server/repositories/session.repository";
import {
  isUniqueConstraintError,
  toAccountProfile,
  userRepository,
  type CachedUserProfile,
} from "@/server/repositories/user.repository";
import { formatZodFieldErrors } from "@/server/services/account.service";

/** 认证业务领域异常（由路由层映射为标准化 ApiError 响应） */
export class AuthServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterSeconds?: number,
    public readonly fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "AuthServiceError";
  }
}

export interface PasswordLoginOutput {
  user: AccountProfile;
  token: string;
  jti: string;
  expiresInSeconds: number;
}

/** 服务端鉴权通过后的已认证用户上下文（携带当前令牌会话 ID 与版本号） */
export interface AuthenticatedUser extends CachedUserProfile {
  sessionId: string;
}

export interface AuthClientContext {
  ip?: string;
  userAgent?: string | null;
}

/** 生成已登出 Token 的黑名单 Key（默认 acct:revoked:{jti}） */
export function getRevokedTokenKey(jti: string): string {
  return buildCacheKey("revoked", jti);
}

function buildOtpQuotaError(result: {
  reason: "IP_RATE_LIMITED" | "COOLDOWN" | "EMAIL_RATE_LIMITED";
  retryAfterSeconds: number;
}): AuthServiceError {
  if (result.reason === "COOLDOWN") {
    return new AuthServiceError(
      429,
      "OTP_COOLDOWN",
      `验证码发送过于频繁，请在 ${result.retryAfterSeconds} 秒后再试`,
      result.retryAfterSeconds
    );
  }
  if (result.reason === "EMAIL_RATE_LIMITED") {
    return new AuthServiceError(
      429,
      "OTP_EMAIL_RATE_LIMITED",
      "该邮箱发送验证码次数已达上限，请稍后再试",
      result.retryAfterSeconds
    );
  }
  return new AuthServiceError(
    429,
    "OTP_IP_RATE_LIMITED",
    "当前网络请求验证码过于频繁，请稍后再试",
    result.retryAfterSeconds
  );
}

function buildOtpVerifyError(
  result: Extract<VerifyOtpResult, { ok: false }>
): AuthServiceError {
  if (result.reason === "MAX_ATTEMPTS_EXCEEDED") {
    const message = "验证码错误次数过多已自动作废，请重新获取";
    return new AuthServiceError(400, "OTP_MAX_ATTEMPTS", message, undefined, {
      code: message,
    });
  }
  if (result.reason === "INVALID_CODE") {
    const remaining = result.remainingAttempts ?? 0;
    const message = `验证码不正确，还可尝试 ${remaining} 次`;
    return new AuthServiceError(400, "OTP_INVALID", message, undefined, {
      code: message,
    });
  }
  const message = "验证码无效或已过期，请重新获取";
  return new AuthServiceError(400, "OTP_EXPIRED", message, undefined, {
    code: message,
  });
}

/**
 * 公开认证场景发送 6 位邮箱验证码：
 * - register：强制主流邮箱白名单校验 + 查重 409 + 冷却/双维度限流 + 真实 SMTP 投递
 * - reset_password：兼容存量邮箱；若账号不存在则执行静默冷却并返回同结构防枚举提示
 */
export async function sendPublicVerificationCode(params: {
  email: string;
  purpose: "register" | "reset_password";
  ip: string;
  locale?: Locale;
}): Promise<SendCodeResult> {
  const parsed = sendCodeSchema.safeParse({
    email: params.email,
    purpose: params.purpose,
  });

  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage =
      parsed.error.issues[0]?.message ?? "邮箱地址格式或域名不符合要求";
    throw new AuthServiceError(
      400,
      "VALIDATION_ERROR",
      firstMessage,
      undefined,
      fieldErrors
    );
  }

  const normalizedEmail = parsed.data.email;

  if (parsed.data.purpose === "register") {
    if (!isAllowedRegistrationEmail(normalizedEmail)) {
      const hint = getAllowedEmailDomainsHint();
      throw new AuthServiceError(
        400,
        "EMAIL_DOMAIN_NOT_ALLOWED",
        hint,
        undefined,
        { email: hint }
      );
    }

    const existing = await userRepository.findByEmailForAuth(normalizedEmail);
    if (existing) {
      const message = "该邮箱已被注册，请直接登录或找回密码";
      throw new AuthServiceError(
        409,
        "EMAIL_ALREADY_EXISTS",
        message,
        undefined,
        { email: message }
      );
    }

    const issued = await issueOtpChallenge({
      email: normalizedEmail,
      purpose: "register",
      ip: params.ip,
    });
    if (!issued.ok) {
      throw buildOtpQuotaError(issued);
    }

    try {
      await sendVerificationEmail({
        to: normalizedEmail,
        code: issued.code,
        purpose: "register",
        locale: params.locale,
      });
    } catch (error) {
      await rollbackOtpChallenge({
        email: normalizedEmail,
        purpose: "register",
      });
      console.error("[auth.service] 注册验证码邮件发送失败:", error);
      throw new AuthServiceError(
        502,
        "MAIL_DELIVERY_FAILED",
        "验证码邮件发送失败，请稍后重试"
      );
    }

    return {
      cooldownSeconds: issued.cooldownSeconds,
      expiresInSeconds: issued.expiresInSeconds,
      message: "验证码已发送至您的邮箱，5 分钟内有效",
    };
  }

  // reset_password 场景：兼容存量邮箱并严格防止用户枚举
  const antiEnumMessage = "若该邮箱已注册，验证码已发送至您的邮箱，5 分钟内有效";
  const existing = await userRepository.findByEmailForAuth(normalizedEmail);

  if (!existing || existing.status !== "active") {
    const silentQuota = await reserveSilentOtpCooldown({
      email: normalizedEmail,
      purpose: "reset_password",
      ip: params.ip,
    });
    if (!silentQuota.ok) {
      throw buildOtpQuotaError(silentQuota);
    }

    return {
      cooldownSeconds: silentQuota.cooldownSeconds,
      expiresInSeconds: silentQuota.expiresInSeconds,
      message: antiEnumMessage,
    };
  }

  const issued = await issueOtpChallenge({
    email: normalizedEmail,
    purpose: "reset_password",
    ip: params.ip,
  });
  if (!issued.ok) {
    throw buildOtpQuotaError(issued);
  }

  try {
    await sendVerificationEmail({
      to: normalizedEmail,
      code: issued.code,
      purpose: "reset_password",
      locale: params.locale,
    });
  } catch (error) {
    await rollbackOtpChallenge({
      email: normalizedEmail,
      purpose: "reset_password",
    });
    console.error("[auth.service] 找回密码验证码邮件发送失败:", error);
    throw new AuthServiceError(
      502,
      "MAIL_DELIVERY_FAILED",
      "验证码邮件发送失败，请稍后重试"
    );
  }

  return {
    cooldownSeconds: issued.cooldownSeconds,
    expiresInSeconds: issued.expiresInSeconds,
    message: antiEnumMessage,
  };
}

/**
 * 新用户自助注册流程：
 * 1. 校验主流邮箱白名单、强密码、确认密码一致与 6 位验证码格式
 * 2. 查重防止重复注册（409）
 * 3. 校验并一次性消费邮箱 OTP
 * 4. Argon2id 哈希密码并写入数据库（UUIDv7 主键）
 * 5. 自动签发无状态 HS256 JWT、登记首条活跃会话并记录注册审计日志
 */
export async function registerUser(
  rawInput: unknown,
  context?: AuthClientContext
): Promise<PasswordLoginOutput> {
  const parsed = registerSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage =
      parsed.error.issues[0]?.message ?? "请检查填写的注册信息";
    throw new AuthServiceError(
      400,
      "VALIDATION_ERROR",
      firstMessage,
      undefined,
      fieldErrors
    );
  }

  const { email, code, password, displayName } = parsed.data;

  if (!isAllowedRegistrationEmail(email)) {
    const hint = getAllowedEmailDomainsHint();
    throw new AuthServiceError(
      400,
      "EMAIL_DOMAIN_NOT_ALLOWED",
      hint,
      undefined,
      { email: hint }
    );
  }

  const existing = await userRepository.findByEmailForAuth(email);
  if (existing) {
    const message = "该邮箱已被注册，请直接登录或找回密码";
    throw new AuthServiceError(
      409,
      "EMAIL_ALREADY_EXISTS",
      message,
      undefined,
      { email: message }
    );
  }

  const otpResult = await verifyAndConsumeOtp({
    email,
    purpose: "register",
    code,
  });
  if (!otpResult.ok) {
    throw buildOtpVerifyError(otpResult);
  }

  const passwordHash = await hashPassword(password);

  let created: CachedUserProfile;
  try {
    created = await userRepository.createUser({
      email,
      passwordHash,
      displayName,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const message = "该邮箱已被注册，请直接登录或找回密码";
      throw new AuthServiceError(
        409,
        "EMAIL_ALREADY_EXISTS",
        message,
        undefined,
        { email: message }
      );
    }
    throw error;
  }

  const signed = await signSessionToken({
    userId: created.id,
    sessionVersion: created.sessionVersion,
  });

  await sessionRepository.createSession({
    id: signed.jti,
    userId: created.id,
    sessionVersion: created.sessionVersion,
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    expiresInSeconds: signed.expiresInSeconds,
  });

  await auditLogRepository.recordAuditLog({
    userId: created.id,
    eventType: "register",
    status: "success",
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    detail: "通过主流邮箱验证码完成新账户注册并自动登录",
  });

  return {
    user: toAccountProfile(created),
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
  };
}

/**
 * 找回并重置密码流程：
 * 1. 校验邮箱、6 位验证码、强密码与两次输入一致
 * 2. 前置限流防爆破
 * 3. 校验并一次性消费 reset_password OTP
 * 4. 原子更新密码哈希、递增 sessionVersion、批量吊销全端会话并记录审计日志
 */
export async function resetPassword(
  rawInput: unknown,
  ip: string,
  userAgent?: string | null
): Promise<ResetPasswordResult> {
  const parsed = resetPasswordSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage =
      parsed.error.issues[0]?.message ?? "请检查输入的重置密码信息";
    throw new AuthServiceError(
      400,
      "VALIDATION_ERROR",
      firstMessage,
      undefined,
      fieldErrors
    );
  }

  const { email, code, newPassword } = parsed.data;

  const rateLimit = await checkResetPasswordRateLimit({ ip, email });
  if (!rateLimit.allowed) {
    throw new AuthServiceError(
      429,
      "RATE_LIMITED",
      `重置密码操作过于频繁，请在 ${rateLimit.retryAfterSeconds} 秒后重试`,
      rateLimit.retryAfterSeconds
    );
  }

  const otpResult = await verifyAndConsumeOtp({
    email,
    purpose: "reset_password",
    code,
  });
  if (!otpResult.ok) {
    throw buildOtpVerifyError(otpResult);
  }

  const user = await userRepository.findByEmailForAuth(email);
  if (!user) {
    const message = "验证码无效或已过期，请重新获取";
    throw new AuthServiceError(400, "OTP_INVALID", message, undefined, {
      code: message,
    });
  }

  if (user.status !== "active") {
    throw new AuthServiceError(
      403,
      "ACCOUNT_DISABLED",
      "该账户已被禁用，请联系管理员"
    );
  }

  const newPasswordHash = await hashPassword(newPassword);
  const updated = await userRepository.updatePasswordAndBumpSessionVersion(
    user.id,
    newPasswordHash
  );
  if (!updated) {
    throw new AuthServiceError(500, "PASSWORD_RESET_FAILED", "重置密码失败");
  }

  const revokedSessions = await sessionRepository.revokeAllSessionsByUserId(
    user.id
  );
  if (revokedSessions.length > 0) {
    await Promise.all(
      revokedSessions.map((item) =>
        cacheClient.set(
          getRevokedTokenKey(item.id),
          "1",
          Math.max(1, item.remainingSeconds)
        )
      )
    );
  }

  await auditLogRepository.recordAuditLog({
    userId: user.id,
    eventType: "password_reset",
    status: "success",
    ipAddress: ip,
    userAgent,
    detail: `通过邮箱验证码重置密码，会话版本升级至 v${updated.sessionVersion} 并强制下线全部设备`,
  });

  return {
    reset: true,
    message: "密码重置成功，所有已登录设备已强制下线，请使用新密码重新登录",
  };
}

/**
 * 邮箱密码登录主流程：
 * 1. 前置 IP + 邮箱双维度限流（触库前拦截爆破）
 * 2. 规范化邮箱唯一索引查库
 * 3. 防枚举常量时间密码校验（用户存在但错密时落盘 login_failed 审计日志）
 * 4. 账户启用状态检查
 * 5. 更新登录次数/时间并失效旧资料缓存
 * 6. 签发无状态 HS256 JWT、登记活跃会话并记录 login_success 审计日志
 */
export async function loginWithPassword(params: {
  email: string;
  password: string;
  ip: string;
  userAgent?: string | null;
}): Promise<PasswordLoginOutput> {
  const normalizedEmail = params.email.trim().toLowerCase();

  const rateLimit = await checkLoginRateLimit({
    ip: params.ip,
    email: normalizedEmail,
  });

  if (!rateLimit.allowed) {
    throw new AuthServiceError(
      429,
      "RATE_LIMITED",
      `登录尝试过于频繁，请在 ${rateLimit.retryAfterSeconds} 秒后重试`,
      rateLimit.retryAfterSeconds
    );
  }

  const user = await userRepository.findByEmailForAuth(normalizedEmail);
  if (!user) {
    await verifyDummyPassword(params.password);
    throw new AuthServiceError(401, "INVALID_CREDENTIALS", "邮箱或密码错误");
  }

  const isPasswordValid = await verifyPassword(
    user.passwordHash,
    params.password
  );
  if (!isPasswordValid) {
    await auditLogRepository.recordAuditLog({
      userId: user.id,
      eventType: "login_failed",
      status: "failure",
      ipAddress: params.ip,
      userAgent: params.userAgent,
      detail: "密码校验未通过",
    });
    throw new AuthServiceError(401, "INVALID_CREDENTIALS", "邮箱或密码错误");
  }

  if (user.status !== "active") {
    await auditLogRepository.recordAuditLog({
      userId: user.id,
      eventType: "login_failed",
      status: "failure",
      ipAddress: params.ip,
      userAgent: params.userAgent,
      detail: "账户处于禁用状态，登录请求已拦截",
    });
    throw new AuthServiceError(
      403,
      "ACCOUNT_DISABLED",
      "该账户已被禁用，请联系管理员"
    );
  }

  const updatedProfile = await userRepository.recordSuccessfulLogin(user.id);
  if (!updatedProfile) {
    throw new AuthServiceError(500, "LOGIN_UPDATE_FAILED", "更新登录状态失败");
  }

  const signed = await signSessionToken({
    userId: user.id,
    sessionVersion: user.sessionVersion,
  });

  await sessionRepository.createSession({
    id: signed.jti,
    userId: user.id,
    sessionVersion: user.sessionVersion,
    ipAddress: params.ip,
    userAgent: params.userAgent,
    expiresInSeconds: signed.expiresInSeconds,
  });

  await auditLogRepository.recordAuditLog({
    userId: user.id,
    eventType: "login_success",
    status: "success",
    ipAddress: params.ip,
    userAgent: params.userAgent,
    detail: "通过邮箱与密码验证登录成功",
  });

  return {
    user: toAccountProfile(updatedProfile),
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
  };
}

/** 登出会话：写入 Redis JTI 黑名单、标记数据库会话已吊销并记录登出审计日志 */
export async function logoutSession(
  token: string | undefined | null,
  context?: AuthClientContext
): Promise<void> {
  if (!token) {
    return;
  }

  const payload = await verifySessionToken(token);
  if (!payload) {
    return;
  }

  const remainingSeconds = Math.max(
    1,
    payload.exp - Math.floor(Date.now() / 1000)
  );

  await Promise.all([
    cacheClient.set(getRevokedTokenKey(payload.jti), "1", remainingSeconds),
    sessionRepository.revokeSessionByJti(payload.jti),
  ]);

  await auditLogRepository.recordAuditLog({
    userId: payload.sub,
    eventType: "logout",
    status: "success",
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    detail: "主动退出当前设备会话",
  });
}

/** 检查指定 jti 是否已被登出或远程下线吊销 */
export async function isTokenRevoked(jti: string): Promise<boolean> {
  return cacheClient.exists(getRevokedTokenKey(jti));
}

/**
 * 服务端完整鉴权校验：
 * 1. 验证 HS256 JWT 签名与有效期
 * 2. 检查 Redis jti 登出/远程下线黑名单
 * 3. 读取用户资料（优先命中缓存）并校验账户启用状态与 sessionVersion
 * 4. 异步非阻断触发 5 分钟写削峰节流更新会话 last_active_at
 */
export async function getAuthenticatedUser(
  token: string | undefined | null
): Promise<AuthenticatedUser | null> {
  const payload = await verifySessionToken(token);
  if (!payload) {
    return null;
  }

  const revoked = await isTokenRevoked(payload.jti);
  if (revoked) {
    return null;
  }

  const profile = await userRepository.findProfileById(payload.sub);
  if (!profile) {
    return null;
  }

  if (profile.status !== "active" || profile.sessionVersion !== payload.ver) {
    return null;
  }

  // 非阻断 5 分钟写削峰节流刷新当前设备最近活跃时间
  void sessionRepository.touchSessionLastActive(payload.jti);

  return {
    ...profile,
    sessionId: payload.jti,
  };
}
