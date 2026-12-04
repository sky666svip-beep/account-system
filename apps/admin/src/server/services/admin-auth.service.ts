import { parseExpiresInSeconds } from "@account-system/shared/auth/jwt";
import {
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from "@account-system/shared/auth/password";
import {
  buildAdminRevokedTokenKey,
  cacheClient,
  checkAdminLoginRateLimit,
  checkChangePasswordRateLimit,
} from "@account-system/shared/cache";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import { logger } from "@account-system/shared/http";
import { recordAuthEventMetric } from "@account-system/shared/observability";
import type {
  AdminProfile,
  AdminSessionItem,
  AdminSessionsResult,
} from "@account-system/shared/types";
import {
  uuidParamSchema,
  type AdminChangePasswordInput,
} from "@account-system/shared/validations";
import {
  ADMIN_JWT_DEFAULT_EXPIRES_IN,
  ADMIN_JWT_EXPIRES_IN_ENV_KEY,
  signAdminSessionToken,
  verifyAdminSessionToken,
} from "@/server/auth/admin-jwt";
import { adminAuditRepository } from "@/server/repositories/admin-audit.repository";
import {
  adminSessionRepository,
  type RevokedAdminSessionMeta,
} from "@/server/repositories/admin-session.repository";
import { adminUserRepository } from "@/server/repositories/admin-user.repository";
import { AdminServiceError } from "@/server/services/admin-error";
import { invalidateAdminStatsCache } from "@/server/services/overview-system.service";

export interface AdminClientContext {
  ip?: string;
  userAgent?: string | null;
}

/** 服务端鉴权通过后的已认证管理员上下文 */
export interface AuthenticatedAdmin extends AdminProfile {
  sessionId: string;
}

export interface AdminLoginOutput {
  admin: AdminProfile;
  token: string;
  jti: string;
  expiresInSeconds: number;
}

export interface AdminChangePasswordOutput {
  changed: true;
  message: string;
  token: string;
  jti: string;
  expiresInSeconds: number;
}

/** 批量将已吊销的管理员会话 jti 写入后台黑名单（容错非阻断，单键异常记结构化告警） */
export async function blacklistAdminSessions(
  revokedList: readonly RevokedAdminSessionMeta[]
): Promise<void> {
  if (revokedList.length === 0) {
    return;
  }

  const results = await Promise.allSettled(
    revokedList.map((item) =>
      cacheClient.set(
        buildAdminRevokedTokenKey(item.id),
        "1",
        Math.max(1, item.remainingSeconds)
      )
    )
  );

  for (let i = 0; i < results.length; i += 1) {
    const item = results[i];
    if (item.status === "rejected") {
      logger.warn("admin-auth.service", "写入管理员会话吊销黑名单失败", {
        error: item.reason,
        jti: revokedList[i]?.id,
      });
    }
  }
}

/** 检查指定管理员 jti 是否已被吊销 */
export async function isAdminTokenRevoked(jti: string): Promise<boolean> {
  return cacheClient.exists(buildAdminRevokedTokenKey(jti));
}

/**
 * 管理员密码登录主流程：
 * 1. 前置 IP + 邮箱双维度限流
 * 2. 查库与防枚举常量时间密码校验
 * 3. 检查管理员启用状态
 * 4. 更新登录计数、签发 aud="admin" JWT、登记 admin_sessions 并落盘审计
 */
export async function loginAdmin(params: {
  email: string;
  password: string;
  ip: string;
  userAgent?: string | null;
}): Promise<AdminLoginOutput> {
  const normalizedEmail = params.email.trim().toLowerCase();

  const rateLimit = await checkAdminLoginRateLimit({
    ip: params.ip,
    email: normalizedEmail,
  });
  if (!rateLimit.allowed) {
    throw new AdminServiceError(
      429,
      "RATE_LIMITED",
      `登录尝试过于频繁，请在 ${rateLimit.retryAfterSeconds} 秒后重试`,
      { retryAfterSeconds: rateLimit.retryAfterSeconds }
    );
  }

  const admin = await adminUserRepository.findByEmailForAuth(normalizedEmail);
  if (!admin) {
    await verifyDummyPassword(params.password);
    recordAuthEventMetric("admin_login", "failure");
    throw new AdminServiceError(401, "INVALID_CREDENTIALS", "邮箱或密码错误");
  }

  const isPasswordValid = await verifyPassword(
    admin.passwordHash,
    params.password
  );
  if (!isPasswordValid) {
    recordAuthEventMetric("admin_login", "failure");
    await adminAuditRepository.recordAuditLog({
      adminId: admin.id,
      action: "admin_login_failed",
      targetType: "admin",
      targetId: admin.id,
      status: "failure",
      ipAddress: params.ip,
      userAgent: params.userAgent,
      detail: "管理员密码校验未通过",
    });
    throw new AdminServiceError(401, "INVALID_CREDENTIALS", "邮箱或密码错误");
  }

  if (admin.status !== "active") {
    recordAuthEventMetric("admin_login", "failure");
    await adminAuditRepository.recordAuditLog({
      adminId: admin.id,
      action: "admin_login_failed",
      targetType: "admin",
      targetId: admin.id,
      status: "failure",
      ipAddress: params.ip,
      userAgent: params.userAgent,
      detail: "管理员账号已停用，登录请求已拦截",
    });
    throw new AdminServiceError(
      403,
      "ADMIN_DISABLED",
      "该管理员账号已被停用，请联系超级管理员"
    );
  }

  const updatedProfile = await adminUserRepository.recordSuccessfulLogin(
    admin.id
  );
  if (!updatedProfile) {
    throw new AdminServiceError(
      500,
      "LOGIN_UPDATE_FAILED",
      "更新管理员登录状态失败"
    );
  }

  const signed = await signAdminSessionToken({
    adminId: admin.id,
    role: updatedProfile.role,
    sessionVersion: updatedProfile.sessionVersion,
  });

  await adminSessionRepository.createSession({
    id: signed.jti,
    adminId: admin.id,
    sessionVersion: updatedProfile.sessionVersion,
    ipAddress: params.ip,
    userAgent: params.userAgent,
    expiresInSeconds: signed.expiresInSeconds,
  });

  await adminAuditRepository.recordAuditLog({
    adminId: admin.id,
    action: "admin_login_success",
    targetType: "admin",
    targetId: admin.id,
    status: "success",
    ipAddress: params.ip,
    userAgent: params.userAgent,
    detail: `以角色 ${updatedProfile.role} 登录管理后台`,
  });

  recordAuthEventMetric("admin_login", "success");

  return {
    admin: updatedProfile,
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
  };
}

/** 管理员退出登录：写入后台黑名单、标记会话吊销并容错落盘审计（确保路由层必清 Cookie） */
export async function logoutAdmin(
  token: string | undefined | null,
  context?: AdminClientContext
): Promise<void> {
  if (!token) {
    return;
  }

  const payload = await verifyAdminSessionToken(token);
  if (!payload) {
    return;
  }

  const remainingSeconds = Math.max(
    1,
    payload.exp - Math.floor(Date.now() / 1_000)
  );

  const revokeResults = await Promise.allSettled([
    cacheClient.set(
      buildAdminRevokedTokenKey(payload.jti),
      "1",
      remainingSeconds
    ),
    adminSessionRepository.revokeSessionByJti(payload.jti),
  ]);

  for (const item of revokeResults) {
    if (item.status === "rejected") {
      logger.warn("admin-auth.service", "管理员登出吊销会话缓存或记录失败", {
        error: item.reason,
        adminId: payload.sub,
        jti: payload.jti,
      });
    }
  }

  try {
    await adminAuditRepository.recordAuditLog({
      adminId: payload.sub,
      action: "admin_logout",
      targetType: "admin_session",
      targetId: payload.jti,
      status: "success",
      ipAddress: context?.ip,
      userAgent: context?.userAgent,
      detail: "管理员主动退出当前设备会话",
    });
  } catch (error) {
    logger.warn(
      "admin-auth.service",
      "记录管理员登出审计日志失败（已忽略以确保清除 Cookie）",
      {
        error,
        adminId: payload.sub,
        jti: payload.jti,
      }
    );
  }
}

/**
 * 管理后台服务端完整鉴权校验：
 * 1. 验证 ADMIN_JWT_SECRET 签名、aud="admin" 与合法 role 声明
 * 2. 检查 Redis admin:revoked:{jti} 黑名单（Redis 异常时降级直连 DB 校验）
 * 3. 单次 LEFT JOIN 联查确认管理员活跃/版本/角色一致，且对应 admin_sessions 记录存在、未吊销、未过期（杜绝游离令牌与 Redis 丢键复活）
 * 4. 异步 5 分钟写削峰更新 admin_sessions.last_active_at
 */
export async function getAuthenticatedAdmin(
  token: string | undefined | null
): Promise<AuthenticatedAdmin | null> {
  const payload = await verifyAdminSessionToken(token);
  if (!payload) {
    return null;
  }

  let redisHealthy = true;
  try {
    const revoked = await isAdminTokenRevoked(payload.jti);
    if (revoked) {
      return null;
    }
  } catch (error) {
    redisHealthy = false;
    logger.warn(
      "admin-auth.service",
      "校验管理员会话黑名单缓存异常，已降级回源数据库联查会话状态",
      {
        error,
        adminId: payload.sub,
        jti: payload.jti,
      }
    );
  }

  const record = await adminUserRepository.findSafeByIdWithSession(
    payload.sub,
    payload.jti
  );
  if (!record) {
    return null;
  }

  const { admin, session } = record;
  if (
    admin.status !== "active" ||
    admin.sessionVersion !== payload.ver ||
    admin.role !== payload.role
  ) {
    return null;
  }

  if (
    !session ||
    session.revokedAt !== null ||
    session.expiresAt <= new Date()
  ) {
    if (redisHealthy && session?.revokedAt !== null && session) {
      const remainingSeconds = Math.max(
        1,
        payload.exp - Math.floor(Date.now() / 1000)
      );
      void cacheClient
        .set(buildAdminRevokedTokenKey(payload.jti), "1", remainingSeconds)
        .catch(() => {});
    }
    return null;
  }

  void adminSessionRepository.touchSessionLastActive(payload.jti);

  return {
    ...admin,
    sessionId: payload.jti,
  };
}

/**
 * 管理员自主修改密码：
 * 1. 前置 IP + 管理员主体双维度滑动窗口限流（防当前密码爆破与 Argon2id 资源放大）
 * 2. 校验当前密码正确性并在事务外完成 Argon2id 哈希
 * 3. 单个 db.transaction 内原子更新密码并递增 sessionVersion、批量吊销历史会话并登记当前端新会话
 * 4. 事务提交后统一写黑名单与清理短缓存，记录审计日志（严禁记录任何明文密码）
 */
export async function changeOwnAdminPassword(params: {
  admin: AuthenticatedAdmin;
  input: AdminChangePasswordInput;
  context?: AdminClientContext;
}): Promise<AdminChangePasswordOutput> {
  const rateLimit = await checkChangePasswordRateLimit({
    ip: params.context?.ip?.trim() || "127.0.0.1",
    subjectId: params.admin.id,
    namespace: "admin",
  });
  if (!rateLimit.allowed) {
    throw new AdminServiceError(
      429,
      "RATE_LIMITED",
      `修改密码尝试过于频繁，请在 ${rateLimit.retryAfterSeconds} 秒后重试`,
      { retryAfterSeconds: rateLimit.retryAfterSeconds }
    );
  }

  const fullAdmin = await adminUserRepository.findByIdForAuth(params.admin.id);
  if (!fullAdmin || fullAdmin.status !== "active") {
    throw new AdminServiceError(404, "ADMIN_NOT_FOUND", "管理员账号不存在或已停用");
  }

  const currentValid = await verifyPassword(
    fullAdmin.passwordHash,
    params.input.currentPassword
  );
  if (!currentValid) {
    const message = "当前密码不正确";
    throw new AdminServiceError(400, "INVALID_CURRENT_PASSWORD", message, {
      fieldErrors: { currentPassword: message },
    });
  }

  const newHash = await hashPassword(params.input.newPassword);
  await ensureDatabaseReady();

  const { updated, revokedSessions, signed } = await db.transaction(
    async (tx) => {
      const updatedAdmin =
        await adminUserRepository.updatePasswordAndBumpSessionVersion(
          params.admin.id,
          newHash,
          tx
        );
      if (!updatedAdmin) {
        throw new AdminServiceError(
          500,
          "PASSWORD_CHANGE_FAILED",
          "更新管理员密码失败"
        );
      }

      const revokedList =
        await adminSessionRepository.revokeAllSessionsByAdminId(
          params.admin.id,
          tx
        );

      const newSigned = await signAdminSessionToken({
        adminId: updatedAdmin.id,
        role: updatedAdmin.role,
        sessionVersion: updatedAdmin.sessionVersion,
      });

      await adminSessionRepository.createSession(
        {
          id: newSigned.jti,
          adminId: updatedAdmin.id,
          sessionVersion: updatedAdmin.sessionVersion,
          ipAddress: params.context?.ip,
          userAgent: params.context?.userAgent,
          expiresInSeconds: newSigned.expiresInSeconds,
        },
        tx
      );

      return {
        updated: updatedAdmin,
        revokedSessions: revokedList,
        signed: newSigned,
      };
    }
  );

  const fallbackBlacklistTtl = parseExpiresInSeconds(
    process.env[ADMIN_JWT_EXPIRES_IN_ENV_KEY],
    ADMIN_JWT_DEFAULT_EXPIRES_IN
  );
  const toBlacklist: RevokedAdminSessionMeta[] = [...revokedSessions];
  if (!toBlacklist.some((item) => item.id === params.admin.sessionId)) {
    toBlacklist.push({
      id: params.admin.sessionId,
      remainingSeconds: fallbackBlacklistTtl,
    });
  }

  await Promise.allSettled([
    blacklistAdminSessions(toBlacklist),
    invalidateAdminStatsCache(),
  ]);

  await adminAuditRepository.recordAuditLog({
    adminId: updated.id,
    action: "admin_password_changed",
    targetType: "admin",
    targetId: updated.id,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `自主修改登录密码，会话版本升级至 v${updated.sessionVersion} 并强制下线其他后台设备`,
  });

  recordAuthEventMetric("admin_password_change", "success");

  return {
    changed: true,
    message: "密码修改成功，当前会话已刷新，其他后台设备已强制下线",
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
  };
}

/** 查询当前管理员自身的全部活跃后台会话（当前端置顶） */
export async function getOwnAdminSessions(
  admin: AuthenticatedAdmin
): Promise<AdminSessionsResult> {
  const rows = await adminSessionRepository.findActiveSessionsByAdminId(
    admin.id
  );

  const sessions: AdminSessionItem[] = rows
    .map((row) => ({
      id: row.id,
      adminId: row.adminId,
      deviceLabel: row.deviceLabel,
      deviceType: row.deviceType,
      ipAddress: row.ipAddress,
      createdAt: row.createdAt.toISOString(),
      lastActiveAt: row.lastActiveAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: row.id === admin.sessionId,
    }))
    .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));

  return {
    sessions,
    totalActive: sessions.length,
    sessionVersion: admin.sessionVersion,
  };
}

/** 下线当前管理员自身的单条非当前后台会话 */
export async function revokeOwnAdminSession(params: {
  admin: AuthenticatedAdmin;
  targetSessionId: string;
  context?: AdminClientContext;
}): Promise<{ revokedId: string; message: string }> {
  const parsed = uuidParamSchema.safeParse(params.targetSessionId);
  if (!parsed.success) {
    throw new AdminServiceError(
      400,
      "INVALID_ID",
      parsed.error.issues[0]?.message ?? "无效的会话标识格式"
    );
  }

  const sessionId = parsed.data;
  if (sessionId === params.admin.sessionId) {
    throw new AdminServiceError(
      400,
      "CANNOT_REVOKE_CURRENT_SESSION",
      "不能下线当前正在使用的后台会话，如需退出请点击退出登录"
    );
  }

  const target = await adminSessionRepository.findSessionByIdForAdmin(
    params.admin.id,
    sessionId
  );
  if (!target || target.revokedAt !== null || target.expiresAt <= new Date()) {
    throw new AdminServiceError(
      404,
      "SESSION_NOT_FOUND",
      "未找到该活跃后台会话或该设备已下线"
    );
  }

  const revoked = await adminSessionRepository.revokeSessionById(
    params.admin.id,
    sessionId
  );
  if (!revoked) {
    throw new AdminServiceError(
      404,
      "SESSION_NOT_FOUND",
      "未找到该活跃后台会话或该设备已下线"
    );
  }

  await Promise.allSettled([
    blacklistAdminSessions([revoked]),
    invalidateAdminStatsCache(),
  ]);

  await adminAuditRepository.recordAuditLog({
    adminId: params.admin.id,
    action: "admin_session_revoked",
    targetType: "admin_session",
    targetId: sessionId,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `下线自身其他后台设备：${target.deviceLabel} (${target.ipAddress})`,
  });

  return {
    revokedId: sessionId,
    message: "已将该后台设备会话下线",
  };
}
