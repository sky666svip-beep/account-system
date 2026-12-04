import { z } from "zod";
import type { Locale } from "@/lib/i18n";
import type {
  AccountProfile,
  ChangePasswordResult,
  SendCodeResult,
} from "@account-system/shared/types";
import {
  changePasswordSchema,
  otpCodeSchema,
  strongPasswordSchema,
  updateProfileSchema,
} from "@account-system/shared/validations";
import {
  parseExpiresInSeconds,
  signSessionToken,
} from "@account-system/shared/auth/jwt";
import {
  hashPassword,
  verifyPassword,
} from "@account-system/shared/auth/password";
import {
  buildPortalRevokedTokenKey,
  cacheClient,
  checkChangePasswordRateLimit,
} from "@account-system/shared/cache";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import { DomainServiceError, logger } from "@account-system/shared/http";
import { recordAuthEventMetric } from "@account-system/shared/observability";
import { formatZodFieldErrors } from "@account-system/shared/utils";
import { hasUsablePassword } from "@/server/auth/oauth";
import {
  issueOtpChallenge,
  rollbackOtpChallenge,
  verifyAndConsumeOtp,
} from "@/server/cache/otp";
import { sendVerificationEmail } from "@/server/mail/mailer";
import { auditLogRepository } from "@/server/repositories/audit-log.repository";
import { sessionRepository } from "@/server/repositories/session.repository";
import {
  toAccountProfile,
  userRepository,
} from "@/server/repositories/user.repository";
import { emitAccountWebhookEvent } from "@/server/services/event-emitter";

/** 纯 OAuth 无密码账户在安全中心首次设置本地密码时的校验规则（允许省略 currentPassword） */
const setInitialPasswordSchema = z
  .object({
    currentPassword: z.string().max(128).optional().default(""),
    code: otpCodeSchema,
    newPassword: strongPasswordSchema,
    confirmPassword: z
      .string({ required_error: "请再次输入新密码" })
      .min(1, "请再次输入新密码"),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "两次输入的密码不一致",
      });
    }
  });

export interface AccountClientContext {
  ip?: string;
  userAgent?: string | null;
  currentJti?: string;
}

/** 账户业务领域异常（继承统一 DomainServiceError） */
export class AccountServiceError extends DomainServiceError {
  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors?: Record<string, string>,
    retryAfterSeconds?: number
  ) {
    super(status, code, message, fieldErrors, retryAfterSeconds);
    this.name = "AccountServiceError";
  }
}

/** 脱敏展示绑定邮箱（如 1234567890@qq.com -> 12***90@qq.com） */
export function maskEmailAddress(email: string): string {
  const normalized = email.trim().toLowerCase();
  const [localPart, domain] = normalized.split("@");
  if (!localPart || !domain) {
    return "***";
  }
  if (localPart.length <= 2) {
    return `${localPart[0]}***@${domain}`;
  }
  if (localPart.length <= 4) {
    return `${localPart.slice(0, 2)}***@${domain}`;
  }
  return `${localPart.slice(0, 2)}***${localPart.slice(-2)}@${domain}`;
}

/** 获取当前登录用户的完整账户资料（包含实时计算的资料完整度） */
export async function getCurrentAccount(
  userId: string
): Promise<AccountProfile> {
  const profile = await userRepository.findProfileById(userId);
  if (!profile) {
    throw new AccountServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
  }

  if (profile.status !== "active") {
    throw new AccountServiceError(
      403,
      "ACCOUNT_DISABLED",
      "该账户已被禁用，请联系管理员"
    );
  }

  return toAccountProfile(profile);
}

/** 校验并更新当前用户基本资料（写库成功后主动删除缓存并写入审计日志） */
export async function updateCurrentAccount(
  userId: string,
  rawInput: unknown,
  context?: AccountClientContext
): Promise<AccountProfile> {
  const parsed = updateProfileSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage =
      parsed.error.issues[0]?.message ?? "提交的资料信息格式有误";
    throw new AccountServiceError(
      400,
      "VALIDATION_ERROR",
      firstMessage,
      fieldErrors
    );
  }

  const previous = await userRepository.findProfileById(userId);
  const updated = await userRepository.updateProfile(userId, parsed.data);
  if (!updated) {
    throw new AccountServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
  }

  const changedFields: string[] = [];
  if (previous) {
    if (previous.displayName !== updated.displayName)
      changedFields.push("显示名称");
    if (previous.timezone !== updated.timezone) changedFields.push("时区设置");
    if (previous.bio !== updated.bio) changedFields.push("个人简介");
    if (previous.avatarUrl !== updated.avatarUrl) changedFields.push("头像地址");
  }

  await auditLogRepository.recordAuditLog({
    userId,
    eventType: "profile_updated",
    status: "success",
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    detail:
      changedFields.length > 0
        ? `更新字段：${changedFields.join("、")}`
        : "保存账户基本资料",
  });

  await emitAccountWebhookEvent("user.profile_updated", {
    userId,
    email: updated.email,
    displayName: updated.displayName,
    timezone: updated.timezone,
    changedFields,
  });

  return toAccountProfile(updated);
}

/**
 * 安全中心发送修改密码验证码：
 * 严格从数据库读取当前登录用户的绑定邮箱（绝不信任前端传入的邮箱地址）
 */
export async function sendChangePasswordCode(
  userId: string,
  ip: string,
  locale?: Locale
): Promise<SendCodeResult> {
  const user = await userRepository.findByIdForAuth(userId);
  if (!user) {
    throw new AccountServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
  }

  if (user.status !== "active") {
    throw new AccountServiceError(
      403,
      "ACCOUNT_DISABLED",
      "该账户已被禁用，请联系管理员"
    );
  }

  const issued = await issueOtpChallenge({
    email: user.email,
    purpose: "change_password",
    ip,
  });

  if (!issued.ok) {
    if (issued.reason === "COOLDOWN") {
      throw new AccountServiceError(
        429,
        "OTP_COOLDOWN",
        `验证码发送过于频繁，请在 ${issued.retryAfterSeconds} 秒后再试`,
        undefined,
        issued.retryAfterSeconds
      );
    }
    if (issued.reason === "EMAIL_RATE_LIMITED") {
      throw new AccountServiceError(
        429,
        "OTP_EMAIL_RATE_LIMITED",
        "该邮箱发送验证码次数已达上限，请稍后再试",
        undefined,
        issued.retryAfterSeconds
      );
    }
    throw new AccountServiceError(
      429,
      "OTP_IP_RATE_LIMITED",
      "当前网络请求验证码过于频繁，请稍后再试",
      undefined,
      issued.retryAfterSeconds
    );
  }

  try {
    await sendVerificationEmail({
      to: user.email,
      code: issued.code,
      purpose: "change_password",
      locale,
    });
  } catch (error) {
    await rollbackOtpChallenge({
      email: user.email,
      purpose: "change_password",
      challengeId: issued.challengeId,
    });
    logger.error("account.service", "修改密码验证码邮件发送失败", {
      error,
      userId,
    });
    throw new AccountServiceError(
      502,
      "MAIL_DELIVERY_FAILED",
      "验证码邮件发送失败，请稍后重试"
    );
  }

  return {
    cooldownSeconds: issued.cooldownSeconds,
    expiresInSeconds: issued.expiresInSeconds,
    message: "验证码已发送至您的绑定邮箱，5 分钟内有效",
    maskedEmail: maskEmailAddress(user.email),
  };
}

/**
 * 安全中心修改密码（前置双维度限流 + 当前密码与绑定邮箱 OTP 双重校验）：
 * 1. 前置 IP + userId 滑动窗口限流防爆破与 Argon2id 资源放大
 * 2. 事务外完成当前密码校验、OTP 原子消费与新密码 Argon2id 哈希
 * 3. 单事务原子更新密码/递增 sessionVersion + 吊销旧会话 + 创建当前端新会话
 * 4. 提交后容错写入旧会话黑名单并清理资料缓存，记录 password_changed 审计日志
 */
export async function changePassword(
  userId: string,
  rawInput: unknown,
  context?: AccountClientContext
): Promise<{
  result: ChangePasswordResult;
  sessionVersion: number;
  token: string;
  jti: string;
  expiresInSeconds: number;
}> {
  const rateLimit = await checkChangePasswordRateLimit({
    ip: context?.ip ?? "127.0.0.1",
    subjectId: userId,
  });
  if (!rateLimit.allowed) {
    recordAuthEventMetric("password_changed", "failure");
    throw new AccountServiceError(
      429,
      "RATE_LIMITED",
      `修改密码尝试过于频繁，请在 ${rateLimit.retryAfterSeconds} 秒后重试`,
      undefined,
      rateLimit.retryAfterSeconds
    );
  }

  const user = await userRepository.findByIdForAuth(userId);
  if (!user) {
    throw new AccountServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
  }

  if (user.status !== "active") {
    recordAuthEventMetric("password_changed", "failure");
    throw new AccountServiceError(
      403,
      "ACCOUNT_DISABLED",
      "该账户已被禁用，请联系管理员"
    );
  }

  const userHasPassword = hasUsablePassword(user.passwordHash);
  const parsed = userHasPassword
    ? changePasswordSchema.safeParse(rawInput)
    : setInitialPasswordSchema.safeParse(rawInput);

  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage =
      parsed.error.issues[0]?.message ?? "请检查输入的密码与验证码信息";
    throw new AccountServiceError(
      400,
      "VALIDATION_ERROR",
      firstMessage,
      fieldErrors
    );
  }

  if (userHasPassword) {
    const isCurrentValid = await verifyPassword(
      user.passwordHash,
      parsed.data.currentPassword
    );
    if (!isCurrentValid) {
      recordAuthEventMetric("password_changed", "failure");
      const message = "当前密码不正确";
      throw new AccountServiceError(400, "INVALID_CURRENT_PASSWORD", message, {
        currentPassword: message,
      });
    }
  }

  const otpResult = await verifyAndConsumeOtp({
    email: user.email,
    purpose: "change_password",
    code: parsed.data.code,
  });

  if (!otpResult.ok) {
    recordAuthEventMetric("password_changed", "failure");
    if (otpResult.reason === "MAX_ATTEMPTS_EXCEEDED") {
      const message = "验证码错误次数过多已自动作废，请重新获取";
      throw new AccountServiceError(400, "OTP_MAX_ATTEMPTS", message, {
        code: message,
      });
    }
    if (otpResult.reason === "INVALID_CODE") {
      const remaining = otpResult.remainingAttempts ?? 0;
      const message = `验证码不正确，还可尝试 ${remaining} 次`;
      throw new AccountServiceError(400, "OTP_INVALID", message, {
        code: message,
      });
    }
    const message = "验证码无效或已过期，请重新获取";
    throw new AccountServiceError(400, "OTP_EXPIRED", message, {
      code: message,
    });
  }

  const newPasswordHash = await hashPassword(parsed.data.newPassword);
  await ensureDatabaseReady();

  const { updated, revokedList, signed } = await db.transaction(async (tx) => {
    const updatedUser =
      await userRepository.updatePasswordAndBumpSessionVersion(
        user.id,
        newPasswordHash,
        tx
      );
    if (!updatedUser) {
      throw new AccountServiceError(
        500,
        "PASSWORD_CHANGE_FAILED",
        "修改密码失败，请稍后重试"
      );
    }

    const revokedSessions = await sessionRepository.revokeAllSessionsByUserId(
      user.id,
      tx
    );

    const newSigned = await signSessionToken({
      userId: user.id,
      sessionVersion: updatedUser.sessionVersion,
    });

    await sessionRepository.createSession(
      {
        id: newSigned.jti,
        userId: user.id,
        sessionVersion: updatedUser.sessionVersion,
        ipAddress: context?.ip,
        userAgent: context?.userAgent,
        expiresInSeconds: newSigned.expiresInSeconds,
      },
      tx
    );

    return {
      updated: updatedUser,
      revokedList: revokedSessions,
      signed: newSigned,
    };
  });

  // 事务提交后容错执行资料缓存失效与全部旧会话黑名单写入
  const blacklistOps: Array<Promise<unknown>> = [
    userRepository.invalidateProfileCache(user.id),
    ...revokedList.map((item) =>
      cacheClient.set(
        buildPortalRevokedTokenKey(item.id),
        "1",
        Math.max(1, item.remainingSeconds)
      )
    ),
  ];
  if (
    context?.currentJti &&
    !revokedList.some((item) => item.id === context.currentJti)
  ) {
    blacklistOps.push(
      cacheClient.set(
        buildPortalRevokedTokenKey(context.currentJti),
        "1",
        parseExpiresInSeconds(process.env.JWT_EXPIRES_IN)
      )
    );
  }

  const postCommitResults = await Promise.allSettled(blacklistOps);
  for (const settled of postCommitResults) {
    if (settled.status === "rejected") {
      logger.warn("account.service", "改密提交后写入黑名单或清缓存失败", {
        error: settled.reason,
        userId: user.id,
      });
    }
  }

  await auditLogRepository.recordAuditLog({
    userId: user.id,
    eventType: "password_changed",
    status: "success",
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    detail: userHasPassword
      ? `安全中心修改登录密码，会话版本升级至 v${updated.sessionVersion}，当前设备保持登录且其他设备已下线`
      : `纯第三方账户在安全中心首次设置本地密码，会话版本升级至 v${updated.sessionVersion}`,
  });

  await emitAccountWebhookEvent("user.password_changed", {
    userId: user.id,
    email: user.email,
    sessionVersion: updated.sessionVersion,
    revokedSessionCount: revokedList.length,
    initialPasswordSetup: !userHasPassword,
  });
  recordAuthEventMetric("password_changed", "success");

  return {
    result: {
      changed: true,
      message: userHasPassword
        ? "密码修改成功，当前设备已保持登录，其他设备已安全下线"
        : "本地登录密码设置成功，当前设备已保持登录",
    },
    sessionVersion: updated.sessionVersion,
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
  };
}
