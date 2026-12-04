import type { Locale } from "@/lib/i18n";
import type {
  AccountProfile,
  ResetPasswordResult,
  SendCodeResult,
} from "@account-system/shared/types";
import {
  getAllowedEmailDomainsHint,
  isAllowedRegistrationEmail,
  registerSchema,
  resetPasswordSchema,
  sendCodeSchema,
} from "@account-system/shared/validations";
import {
  signSessionToken,
  verifySessionToken,
} from "@account-system/shared/auth/jwt";
import {
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from "@account-system/shared/auth/password";
import {
  checkOtpIpRateLimit,
  issueOtpChallenge,
  reserveSilentOtpCooldown,
  rollbackOtpChallenge,
  verifyAndConsumeOtp,
  type VerifyOtpResult,
} from "@/server/cache/otp";
import {
  buildPortalRevokedTokenKey,
  cacheClient,
  checkLoginRateLimit,
  checkRegisterRateLimit,
  checkResetPasswordRateLimit,
  getCacheMode,
} from "@account-system/shared/cache";
import {
  db,
  ensureDatabaseReady,
  isUniqueConstraintError,
} from "@account-system/shared/db";
import { DomainServiceError, logger } from "@account-system/shared/http";
import { recordAuthEventMetric } from "@account-system/shared/observability";
import { formatZodFieldErrors } from "@account-system/shared/utils";
import { hasUsablePassword } from "@/server/auth/oauth";
import { sendVerificationEmail } from "@/server/mail/mailer";
import { auditLogRepository } from "@/server/repositories/audit-log.repository";
import { sessionRepository } from "@/server/repositories/session.repository";
import {
  toAccountProfile,
  userRepository,
  type CachedUserProfile,
} from "@/server/repositories/user.repository";
import { emitAccountWebhookEvent } from "@/server/services/event-emitter";

/** 认证业务领域异常（继承统一 DomainServiceError，由路由边界自动映射为 ApiError） */
export class AuthServiceError extends DomainServiceError {
  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number,
    fieldErrors?: Record<string, string>
  ) {
    super(status, code, message, fieldErrors, retryAfterSeconds);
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
  return buildPortalRevokedTokenKey(jti);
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
 * - 入口触库前前置 IP 滑动窗口限流，彻底封堵零限流邮箱查重枚举
 * - register：强制主流邮箱白名单校验 + 查重 409 + 原子冷却/邮箱限流 + 真实 SMTP 投递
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

  // 触库前强制执行 IP 滑动窗口限流，防止已注册邮箱 409 短路绕过限流引发枚举
  const ipQuota = await checkOtpIpRateLimit(params.ip);
  if (!ipQuota.ok) {
    throw buildOtpQuotaError(ipQuota);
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
      skipIpRateLimit: true,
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
        challengeId: issued.challengeId,
      });
      logger.error("auth.service", "注册验证码邮件发送失败", { error });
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
      skipIpRateLimit: true,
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
    skipIpRateLimit: true,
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
      challengeId: issued.challengeId,
    });
    logger.error("auth.service", "找回密码验证码邮件发送失败", { error });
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
 * 2. 前置 IP + 邮箱双维度滑动窗口限流防枚举与撞码
 * 3. 查重防止重复注册（409）并原子一次性消费邮箱 OTP
 * 4. 事务外完成 Argon2id 哈希，单个 db.transaction 原子创建用户与首条活跃会话
 * 5. 记录注册审计日志并返回新会话令牌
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

  const rateLimit = await checkRegisterRateLimit({
    ip: context?.ip ?? "127.0.0.1",
    email,
  });
  if (!rateLimit.allowed) {
    recordAuthEventMetric("register", "failure");
    throw new AuthServiceError(
      429,
      "RATE_LIMITED",
      `注册请求过于频繁，请在 ${rateLimit.retryAfterSeconds} 秒后重试`,
      rateLimit.retryAfterSeconds
    );
  }

  if (!isAllowedRegistrationEmail(email)) {
    recordAuthEventMetric("register", "failure");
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
    recordAuthEventMetric("register", "failure");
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
    recordAuthEventMetric("register", "failure");
    throw buildOtpVerifyError(otpResult);
  }

  const passwordHash = await hashPassword(password);
  await ensureDatabaseReady();

  let created: CachedUserProfile;
  let signed: Awaited<ReturnType<typeof signSessionToken>>;
  try {
    const outcome = await db.transaction(async (tx) => {
      const createdUser = await userRepository.createUser(
        {
          email,
          passwordHash,
          displayName,
        },
        tx
      );

      const tokenResult = await signSessionToken({
        userId: createdUser.id,
        sessionVersion: createdUser.sessionVersion,
      });

      await sessionRepository.createSession(
        {
          id: tokenResult.jti,
          userId: createdUser.id,
          sessionVersion: createdUser.sessionVersion,
          ipAddress: context?.ip,
          userAgent: context?.userAgent,
          expiresInSeconds: tokenResult.expiresInSeconds,
        },
        tx
      );

      return { createdUser, tokenResult };
    });
    created = outcome.createdUser;
    signed = outcome.tokenResult;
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

  await auditLogRepository.recordAuditLog({
    userId: created.id,
    eventType: "register",
    status: "success",
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    detail: "通过主流邮箱验证码完成新账户注册并自动登录",
  });

  await emitAccountWebhookEvent("user.registered", {
    userId: created.id,
    email: created.email,
    displayName: created.displayName,
    method: "email",
  });
  recordAuthEventMetric("register", "success");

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
 * 2. 前置双维度滑动窗口限流防爆破
 * 3. 原子校验并一次性消费 reset_password OTP
 * 4. 事务外 Argon2id 哈希，单事务内原子更新密码并递增 sessionVersion + 批量吊销全端会话
 * 5. 提交后容错写入黑名单与清理资料缓存，并记录审计日志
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
    recordAuthEventMetric("password_reset", "failure");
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
    recordAuthEventMetric("password_reset", "failure");
    throw buildOtpVerifyError(otpResult);
  }

  const user = await userRepository.findByEmailForAuth(email);
  if (!user) {
    recordAuthEventMetric("password_reset", "failure");
    const message = "验证码无效或已过期，请重新获取";
    throw new AuthServiceError(400, "OTP_INVALID", message, undefined, {
      code: message,
    });
  }

  if (user.status !== "active") {
    recordAuthEventMetric("password_reset", "failure");
    throw new AuthServiceError(
      403,
      "ACCOUNT_DISABLED",
      "该账户已被禁用，请联系管理员"
    );
  }

  const newPasswordHash = await hashPassword(newPassword);
  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedUser =
      await userRepository.updatePasswordAndBumpSessionVersion(
        user.id,
        newPasswordHash,
        tx
      );
    if (!updatedUser) {
      throw new AuthServiceError(500, "PASSWORD_RESET_FAILED", "重置密码失败");
    }

    const revoked = await sessionRepository.revokeAllSessionsByUserId(
      user.id,
      tx
    );
    return { updated: updatedUser, revokedSessions: revoked };
  });

  const postCommitResults = await Promise.allSettled([
    userRepository.invalidateProfileCache(user.id),
    ...revokedSessions.map((item) =>
      cacheClient.set(
        getRevokedTokenKey(item.id),
        "1",
        Math.max(1, item.remainingSeconds)
      )
    ),
  ]);
  for (const settled of postCommitResults) {
    if (settled.status === "rejected") {
      logger.warn("auth.service", "重置密码提交后写入黑名单或清缓存失败", {
        error: settled.reason,
        userId: user.id,
      });
    }
  }

  await auditLogRepository.recordAuditLog({
    userId: user.id,
    eventType: "password_reset",
    status: "success",
    ipAddress: ip,
    userAgent,
    detail: `通过邮箱验证码重置密码，会话版本升级至 v${updated.sessionVersion} 并强制下线全部设备`,
  });

  await emitAccountWebhookEvent("user.password_reset", {
    userId: user.id,
    email: user.email,
    sessionVersion: updated.sessionVersion,
    revokedSessionCount: revokedSessions.length,
  });
  recordAuthEventMetric("password_reset", "success");

  return {
    reset: true,
    message: "密码重置成功，所有已登录设备已强制下线，请使用新密码重新登录",
  };
}

/**
 * 邮箱密码登录主流程：
 * 1. 前置 IP + 邮箱双维度滑动窗口限流（触库前拦截爆破）
 * 2. 规范化邮箱唯一索引查库 + 防枚举常量时间密码校验
 * 3. 账户启用状态检查
 * 4. 单事务内原子更新登录计数/时间并登记活跃设备会话
 * 5. 提交后容错失效资料缓存并记录 login_success 审计日志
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
    recordAuthEventMetric("login", "failure");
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
    recordAuthEventMetric("login", "failure");
    throw new AuthServiceError(401, "INVALID_CREDENTIALS", "邮箱或密码错误");
  }

  // 纯 OAuth 账户写入哨兵哈希 "!oauth-only"，严格拒绝明文密码登录并执行虚拟哈希对齐耗时
  if (!hasUsablePassword(user.passwordHash)) {
    await verifyDummyPassword(params.password);
    await auditLogRepository.recordAuditLog({
      userId: user.id,
      eventType: "login_failed",
      status: "failure",
      ipAddress: params.ip,
      userAgent: params.userAgent,
      detail: "纯第三方登录账户未设置本地密码，已拒绝密码登录",
    });
    recordAuthEventMetric("login", "failure");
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
    recordAuthEventMetric("login", "failure");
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
    recordAuthEventMetric("login", "failure");
    throw new AuthServiceError(
      403,
      "ACCOUNT_DISABLED",
      "该账户已被禁用，请联系管理员"
    );
  }

  await ensureDatabaseReady();
  const { updatedProfile, signed } = await db.transaction(async (tx) => {
    const profile = await userRepository.recordSuccessfulLogin(user.id, tx);
    if (!profile) {
      throw new AuthServiceError(
        500,
        "LOGIN_UPDATE_FAILED",
        "更新登录状态失败"
      );
    }

    const tokenResult = await signSessionToken({
      userId: user.id,
      sessionVersion: profile.sessionVersion,
    });

    await sessionRepository.createSession(
      {
        id: tokenResult.jti,
        userId: user.id,
        sessionVersion: profile.sessionVersion,
        ipAddress: params.ip,
        userAgent: params.userAgent,
        expiresInSeconds: tokenResult.expiresInSeconds,
      },
      tx
    );

    return { updatedProfile: profile, signed: tokenResult };
  });

  await Promise.allSettled([userRepository.invalidateProfileCache(user.id)]);

  await auditLogRepository.recordAuditLog({
    userId: user.id,
    eventType: "login_success",
    status: "success",
    ipAddress: params.ip,
    userAgent: params.userAgent,
    detail: "通过邮箱与密码验证登录成功",
  });
  recordAuthEventMetric("login", "success");

  return {
    user: toAccountProfile(updatedProfile),
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
  };
}

/**
 * 登出会话（全面容错绝不抛 500，确保 /api/auth/logout 必然清除浏览器会话 Cookie）：
 * 写入 Redis JTI 黑名单、标记数据库会话已吊销并记录登出审计日志
 */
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

  const revokeResults = await Promise.allSettled([
    cacheClient.set(getRevokedTokenKey(payload.jti), "1", remainingSeconds),
    sessionRepository.revokeSessionByJti(payload.jti),
  ]);

  for (const item of revokeResults) {
    if (item.status === "rejected") {
      logger.warn("auth.service", "登出吊销会话缓存或记录失败（已容错忽略）", {
        error: item.reason,
        userId: payload.sub,
        jti: payload.jti,
      });
    }
  }

  try {
    await auditLogRepository.recordAuditLog({
      userId: payload.sub,
      eventType: "logout",
      status: "success",
      ipAddress: context?.ip,
      userAgent: context?.userAgent,
      detail: "主动退出当前设备会话",
    });
    recordAuthEventMetric("logout", "success");
  } catch (error) {
    logger.warn(
      "auth.service",
      "记录登出审计日志失败（已忽略以确保清除 Cookie）",
      {
        error,
        userId: payload.sub,
        jti: payload.jti,
      }
    );
  }
}

/** 检查指定 jti 是否已被登出或远程下线吊销 */
export async function isTokenRevoked(jti: string): Promise<boolean> {
  return cacheClient.exists(getRevokedTokenKey(jti));
}

/**
 * 服务端完整鉴权校验：
 * 1. 验证 HS256 JWT 签名、有效期与 aud="portal" 受众隔离
 * 2. 检查 Redis jti 登出/远程下线黑名单（Redis 异常时降级直连 DB 校验）
 * 3. 仅在跨进程共享的 Redis 缓存模式下命中/回填资料缓存；memory 模式下直走单次 LEFT JOIN 联查数据库，确保跨端禁用/强踢即时生效
 * 4. 校验账户启用状态与 sessionVersion，异步触发 5 分钟写削峰刷新活跃时间
 */
export async function getAuthenticatedUser(
  token: string | undefined | null
): Promise<AuthenticatedUser | null> {
  const payload = await verifySessionToken(token);
  if (!payload) {
    return null;
  }

  let redisHealthy = true;
  try {
    const revoked = await isTokenRevoked(payload.jti);
    if (revoked) {
      return null;
    }
  } catch (error) {
    redisHealthy = false;
    logger.warn(
      "auth.service",
      "校验会话黑名单缓存异常，已降级回源数据库联查会话状态",
      {
        error,
        userId: payload.sub,
        jti: payload.jti,
      }
    );
  }

  // 进程内 memory 缓存无法在门户与管理后台独立进程间共享，鉴权路径仅在共享 Redis 模式下使用资料缓存
  const useSharedProfileCache = redisHealthy && getCacheMode() === "redis";

  let profile: CachedUserProfile | null = null;
  if (useSharedProfileCache) {
    profile = await userRepository.findCachedProfileById(payload.sub);
  }

  if (!profile) {
    const record = await userRepository.findProfileWithSessionById(
      payload.sub,
      payload.jti,
      { writeCache: useSharedProfileCache }
    );
    if (!record) {
      return null;
    }

    const { session } = record;
    if (
      session &&
      (session.revokedAt !== null || session.expiresAt <= new Date())
    ) {
      if (redisHealthy && session.revokedAt !== null) {
        const remainingSeconds = Math.max(
          1,
          payload.exp - Math.floor(Date.now() / 1000)
        );
        void cacheClient
          .set(getRevokedTokenKey(payload.jti), "1", remainingSeconds)
          .catch(() => {});
      }
      return null;
    }

    profile = record.profile;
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
