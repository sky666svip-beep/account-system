import type { ZodError } from "zod";
import type { Locale } from "@/lib/i18n";
import type {
  AccountProfile,
  ChangePasswordResult,
  SendCodeResult,
} from "@/lib/types";
import { updateProfileSchema } from "@/lib/validations/account";
import { changePasswordSchema } from "@/lib/validations/auth";
import { signSessionToken } from "@/server/auth/jwt";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import {
  issueOtpChallenge,
  rollbackOtpChallenge,
  verifyAndConsumeOtp,
} from "@/server/cache/otp";
import { buildCacheKey } from "@/server/cache/keys";
import { cacheClient } from "@/server/cache/redis";
import { sendVerificationEmail } from "@/server/mail/mailer";
import { auditLogRepository } from "@/server/repositories/audit-log.repository";
import { sessionRepository } from "@/server/repositories/session.repository";
import {
  toAccountProfile,
  userRepository,
} from "@/server/repositories/user.repository";

export interface AccountClientContext {
  ip?: string;
  userAgent?: string | null;
  currentJti?: string;
}

/** 账户业务领域异常 */
export class AccountServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fieldErrors?: Record<string, string>,
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "AccountServiceError";
  }
}

/** 将 Zod 校验错误映射为前端可直接绑定的字段级错误字典 */
export function formatZodFieldErrors(error: ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const fieldName = issue.path.join(".") || "_root";
    if (!fieldErrors[fieldName]) {
      fieldErrors[fieldName] = issue.message;
    }
  }
  return fieldErrors;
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
    if (previous.jobTitle !== updated.jobTitle) changedFields.push("职位头衔");
    if (previous.department !== updated.department)
      changedFields.push("所属部门");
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
    });
    console.error("[account.service] 修改密码验证码邮件发送失败:", error);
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
 * 安全中心修改密码（双重校验：当前密码 + 绑定邮箱 OTP）
 * 修改成功后：
 * 1. 原子更新密码哈希并递增 sessionVersion + DEL 资料缓存
 * 2. 批量吊销其他与旧当前会话并同步写入 Redis 黑名单
 * 3. 为当前设备签发新 JWT 并登记新活跃会话（匹配重签 Cookie）
 * 4. 记录 password_changed 安全审计日志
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
  const parsed = changePasswordSchema.safeParse(rawInput);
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

  const isCurrentValid = await verifyPassword(
    user.passwordHash,
    parsed.data.currentPassword
  );
  if (!isCurrentValid) {
    const message = "当前密码不正确";
    throw new AccountServiceError(400, "INVALID_CURRENT_PASSWORD", message, {
      currentPassword: message,
    });
  }

  const otpResult = await verifyAndConsumeOtp({
    email: user.email,
    purpose: "change_password",
    code: parsed.data.code,
  });

  if (!otpResult.ok) {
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
  const updated = await userRepository.updatePasswordAndBumpSessionVersion(
    user.id,
    newPasswordHash
  );
  if (!updated) {
    throw new AccountServiceError(
      500,
      "PASSWORD_CHANGE_FAILED",
      "修改密码失败，请稍后重试"
    );
  }

  // 批量吊销全部旧活跃会话（含其他设备与当前设备旧 jti）并写入黑名单
  const revokedList = await sessionRepository.revokeAllSessionsByUserId(user.id);
  const blacklistOps = revokedList.map((item) =>
    cacheClient.set(
      buildCacheKey("revoked", item.id),
      "1",
      Math.max(1, item.remainingSeconds)
    )
  );
  if (
    context?.currentJti &&
    !revokedList.some((item) => item.id === context.currentJti)
  ) {
    blacklistOps.push(
      cacheClient.set(buildCacheKey("revoked", context.currentJti), "1", 86_400)
    );
  }
  if (blacklistOps.length > 0) {
    await Promise.all(blacklistOps);
  }

  // 为当前设备签发新版本 JWT 并登记新的活跃设备会话
  const signed = await signSessionToken({
    userId: user.id,
    sessionVersion: updated.sessionVersion,
  });

  await sessionRepository.createSession({
    id: signed.jti,
    userId: user.id,
    sessionVersion: updated.sessionVersion,
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    expiresInSeconds: signed.expiresInSeconds,
  });

  await auditLogRepository.recordAuditLog({
    userId: user.id,
    eventType: "password_changed",
    status: "success",
    ipAddress: context?.ip,
    userAgent: context?.userAgent,
    detail: `安全中心修改登录密码，会话版本升级至 v${updated.sessionVersion}，当前设备保持登录且其他设备已下线`,
  });

  return {
    result: {
      changed: true,
      message: "密码修改成功，当前设备已保持登录，其他设备已安全下线",
    },
    sessionVersion: updated.sessionVersion,
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
  };
}
