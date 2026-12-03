import { hashPassword } from "@account-system/shared/auth/password";
import {
  buildPortalRevokedTokenKey,
  cacheClient,
} from "@account-system/shared/cache";
import {
  db,
  ensureDatabaseReady,
  isUniqueConstraintError,
} from "@account-system/shared/db";
import { logger } from "@account-system/shared/http";
import type {
  AdminUserDetail,
  AdminUserListItem,
  AdminUserListResult,
} from "@account-system/shared/types";
import type {
  AdminCreateUserInput,
  AdminResetUserPasswordInput,
  AdminUpdateUserProfileInput,
  AdminUpdateUserStatusInput,
  AdminUserListQueryInput,
} from "@account-system/shared/validations";
import { adminAuditRepository } from "@/server/repositories/admin-audit.repository";
import {
  invalidatePortalProfileCache,
  portalGovernanceRepository,
  type PortalUserWithVersion,
  type RevokedPortalSessionMeta,
} from "@/server/repositories/portal-governance.repository";
import type {
  AdminClientContext,
  AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";
import { AdminServiceError } from "@/server/services/admin-error";
import { invalidateAdminStatsCache } from "@/server/services/overview-system.service";

/** 事务提交后统一执行跨端缓存失效与门户黑名单写入（容错非阻断，单点异常记结构化告警） */
async function flushPortalGovernanceCacheEffects(params: {
  userId?: string;
  revokedSessions?: readonly RevokedPortalSessionMeta[];
  invalidateStats?: boolean;
}): Promise<void> {
  const tasks: Array<{ label: string; promise: Promise<unknown> }> = [];

  if (params.userId) {
    tasks.push({
      label: `portal-profile-cache:${params.userId}`,
      promise: invalidatePortalProfileCache(params.userId),
    });
  }

  for (const session of params.revokedSessions ?? []) {
    tasks.push({
      label: `portal-blacklist:${session.id}`,
      promise: cacheClient.set(
        buildPortalRevokedTokenKey(session.id),
        "1",
        Math.max(1, session.remainingSeconds)
      ),
    });
  }

  if (params.invalidateStats) {
    tasks.push({
      label: "admin-stats-cache",
      promise: invalidateAdminStatsCache(),
    });
  }

  if (tasks.length === 0) {
    return;
  }

  const settled = await Promise.allSettled(tasks.map((task) => task.promise));
  for (let i = 0; i < settled.length; i += 1) {
    const outcome = settled[i];
    if (outcome.status === "rejected") {
      logger.warn(
        "user-management.service",
        "事务提交后同步清理缓存或写入门户黑名单失败",
        {
          effect: tasks[i]?.label,
          error: outcome.reason,
        }
      );
    }
  }
}

function appendReason(baseDetail: string, reason?: string): string {
  const trimmed = reason?.trim();
  return trimmed ? `${baseDetail}（备注：${trimmed}）` : baseDetail;
}

/** 分页检索门户用户列表 */
export async function listPortalUsers(
  query: AdminUserListQueryInput
): Promise<AdminUserListResult> {
  return portalGovernanceRepository.listPortalUsers(query);
}

/** 后台代建 C 端门户用户（支持企业/自定义域名，唯一邮箱冲突返回 409） */
export async function createPortalUserByAdmin(params: {
  operator: AuthenticatedAdmin;
  input: AdminCreateUserInput;
  context?: AdminClientContext;
}): Promise<AdminUserListItem> {
  const normalizedEmail = params.input.email.trim().toLowerCase();
  const exists = await portalGovernanceRepository.existsByEmail(normalizedEmail);
  if (exists) {
    const message = "该邮箱已被注册，请更换其他邮箱地址";
    throw new AdminServiceError(409, "EMAIL_ALREADY_EXISTS", message, {
      fieldErrors: { email: message },
    });
  }

  const passwordHash = await hashPassword(params.input.password);

  let created: AdminUserListItem;
  try {
    created = await portalGovernanceRepository.createPortalUser({
      email: normalizedEmail,
      displayName: params.input.displayName,
      passwordHash,
      timezone: params.input.timezone,
      bio: params.input.bio,
      status: params.input.status,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const message = "该邮箱已被注册，请更换其他邮箱地址";
      throw new AdminServiceError(409, "EMAIL_ALREADY_EXISTS", message, {
        fieldErrors: { email: message },
      });
    }
    throw error;
  }

  await flushPortalGovernanceCacheEffects({ invalidateStats: true });

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "user_created",
    targetType: "user",
    targetId: created.id,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `后台代建用户 ${created.email}（初始状态：${created.status}）`,
  });

  return created;
}

/** 获取单个门户用户完整详情（资料 + 活跃会话 + 最近安全审计） */
export async function getPortalUserDetail(
  userId: string
): Promise<AdminUserDetail> {
  const detail = await portalGovernanceRepository.findPortalUserDetail(userId);
  if (!detail) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }
  return detail;
}

/**
 * 后台编辑门户用户资料：
 * 更新 users + 事务外安全 DEL 门户资料缓存 + 写 admin_audit_logs
 */
export async function updatePortalUserProfileByAdmin(params: {
  operator: AuthenticatedAdmin;
  userId: string;
  input: AdminUpdateUserProfileInput;
  context?: AdminClientContext;
}): Promise<{ user: PortalUserWithVersion }> {
  const updated = await portalGovernanceRepository.updatePortalUserProfile(
    params.userId,
    params.input
  );
  if (!updated) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  await flushPortalGovernanceCacheEffects({ userId: params.userId });

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "user_profile_updated",
    targetType: "user",
    targetId: params.userId,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: appendReason(
      `更新用户 ${updated.email} 基本资料（显示名：${updated.displayName}，时区：${updated.timezone}）`,
      params.input.reason
    ),
  });

  return { user: updated };
}

/**
 * 后台启用/禁用门户用户（单事务收口主表与会话吊销 + 提交后统一清缓存/写黑名单）：
 * - 禁用时：单事务内 status="disabled" + 递增 session_version + 吊销全端 user_sessions；提交后 DEL 门户缓存 + 写黑名单 + 双侧审计
 * - 启用时：status="active"；提交后 DEL 门户缓存 + 双侧审计
 */
export async function updatePortalUserStatusByAdmin(params: {
  operator: AuthenticatedAdmin;
  userId: string;
  input: AdminUpdateUserStatusInput;
  context?: AdminClientContext;
}): Promise<{ user: PortalUserWithVersion; revokedSessionsCount: number }> {
  const existing = await portalGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!existing) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedUser = await portalGovernanceRepository.updatePortalUserStatus(
      params.userId,
      params.input.status,
      tx
    );
    if (!updatedUser) {
      throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
    }

    const revokedList =
      params.input.status === "disabled"
        ? await portalGovernanceRepository.revokeAllPortalUserSessions(
            params.userId,
            tx
          )
        : [];

    return { updated: updatedUser, revokedSessions: revokedList };
  });

  await flushPortalGovernanceCacheEffects({
    userId: params.userId,
    revokedSessions,
    invalidateStats: true,
  });

  const revokedSessionsCount = revokedSessions.length;

  if (params.input.status === "disabled") {
    const detail = appendReason(
      `管理员 ${params.operator.email} 停用账户，会话版本升级至 v${updated.sessionVersion} 并强制下线 ${revokedSessionsCount} 条活跃会话`,
      params.input.reason
    );

    await Promise.all([
      adminAuditRepository.recordAuditLog({
        adminId: params.operator.id,
        action: "user_status_updated",
        targetType: "user",
        targetId: params.userId,
        status: "success",
        ipAddress: params.context?.ip,
        userAgent: params.context?.userAgent,
        detail: appendReason(
          `禁用门户用户 ${updated.email}，同步吊销 ${revokedSessionsCount} 条活跃会话`,
          params.input.reason
        ),
      }),
      portalGovernanceRepository.recordPortalSecurityAuditLog({
        userId: params.userId,
        eventType: "other_sessions_revoked",
        status: "success",
        ipAddress: params.context?.ip,
        userAgent: params.context?.userAgent,
        detail,
      }),
    ]);
  } else {
    await Promise.all([
      adminAuditRepository.recordAuditLog({
        adminId: params.operator.id,
        action: "user_status_updated",
        targetType: "user",
        targetId: params.userId,
        status: "success",
        ipAddress: params.context?.ip,
        userAgent: params.context?.userAgent,
        detail: appendReason(
          `恢复启用门户用户 ${updated.email}`,
          params.input.reason
        ),
      }),
      portalGovernanceRepository.recordPortalSecurityAuditLog({
        userId: params.userId,
        eventType: "profile_updated",
        status: "success",
        ipAddress: params.context?.ip,
        userAgent: params.context?.userAgent,
        detail: appendReason(
          `管理员 ${params.operator.email} 已重新启用该账户`,
          params.input.reason
        ),
      }),
    ]);
  }

  return {
    user: updated,
    revokedSessionsCount,
  };
}

/**
 * 后台重置门户用户密码（事务外哈希 + 单事务更新密码并吊销全端会话 + 提交后清缓存写黑名单 + 双侧审计）
 */
export async function resetPortalUserPasswordByAdmin(params: {
  operator: AuthenticatedAdmin;
  userId: string;
  input: AdminResetUserPasswordInput;
  context?: AdminClientContext;
}): Promise<{ reset: true; revokedSessionsCount: number; message: string }> {
  const existing = await portalGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!existing) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  const newPasswordHash = await hashPassword(params.input.newPassword);
  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedUser =
      await portalGovernanceRepository.resetPortalUserPassword(
        params.userId,
        newPasswordHash,
        tx
      );
    if (!updatedUser) {
      throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
    }

    const revokedList =
      await portalGovernanceRepository.revokeAllPortalUserSessions(
        params.userId,
        tx
      );

    return { updated: updatedUser, revokedSessions: revokedList };
  });

  await flushPortalGovernanceCacheEffects({
    userId: params.userId,
    revokedSessions,
    invalidateStats: true,
  });

  await Promise.all([
    adminAuditRepository.recordAuditLog({
      adminId: params.operator.id,
      action: "user_password_reset",
      targetType: "user",
      targetId: params.userId,
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: appendReason(
        `重置门户用户 ${updated.email} 登录密码，会话版本升级至 v${updated.sessionVersion} 并吊销 ${revokedSessions.length} 条会话`,
        params.input.reason
      ),
    }),
    portalGovernanceRepository.recordPortalSecurityAuditLog({
      userId: params.userId,
      eventType: "password_reset",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: appendReason(
        `管理员 ${params.operator.email} 重置登录密码，会话版本升级至 v${updated.sessionVersion} 并强制下线全部设备`,
        params.input.reason
      ),
    }),
  ]);

  return {
    reset: true,
    revokedSessionsCount: revokedSessions.length,
    message: `已重置用户密码，并强制下线 ${revokedSessions.length} 条活跃会话`,
  };
}

/** 后台强踢门户用户单条活跃会话（吊销 + 门户黑名单 + 双侧审计） */
export async function revokePortalUserSingleSessionByAdmin(params: {
  operator: AuthenticatedAdmin;
  userId: string;
  sessionId: string;
  context?: AdminClientContext;
}): Promise<{ revokedId: string; message: string }> {
  const user = await portalGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!user) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  const targetSession =
    await portalGovernanceRepository.findPortalUserSessionById(
      params.userId,
      params.sessionId
    );
  if (
    !targetSession ||
    targetSession.revokedAt !== null ||
    targetSession.expiresAt <= new Date()
  ) {
    throw new AdminServiceError(
      404,
      "SESSION_NOT_FOUND",
      "未找到该用户的活跃会话或会话已失效"
    );
  }

  const revoked = await portalGovernanceRepository.revokePortalUserSessionById(
    params.userId,
    params.sessionId
  );
  if (!revoked) {
    throw new AdminServiceError(
      404,
      "SESSION_NOT_FOUND",
      "未找到该用户的活跃会话或会话已失效"
    );
  }

  await flushPortalGovernanceCacheEffects({
    revokedSessions: [revoked],
    invalidateStats: true,
  });

  await Promise.all([
    adminAuditRepository.recordAuditLog({
      adminId: params.operator.id,
      action: "user_session_revoked",
      targetType: "user_session",
      targetId: params.sessionId,
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `强制下线用户 ${user.email} 的单台设备：${targetSession.deviceLabel} (${targetSession.ipAddress})`,
    }),
    portalGovernanceRepository.recordPortalSecurityAuditLog({
      userId: params.userId,
      eventType: "session_revoked",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `管理员 ${params.operator.email} 强制下线设备：${targetSession.deviceLabel} (${targetSession.ipAddress})`,
    }),
  ]);

  return {
    revokedId: params.sessionId,
    message: "已强制下线该用户设备会话",
  };
}

/** 后台强踢门户用户全部活跃会话（单事务递增 session_version 并吊销会话 + 提交后清缓存写黑名单 + 双侧审计） */
export async function revokeAllPortalUserSessionsByAdmin(params: {
  operator: AuthenticatedAdmin;
  userId: string;
  context?: AdminClientContext;
}): Promise<{ revokedCount: number; sessionVersion: number; message: string }> {
  const existing = await portalGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!existing) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedUser =
      await portalGovernanceRepository.bumpPortalUserSessionVersion(
        params.userId,
        tx
      );
    if (!updatedUser) {
      throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
    }

    const revokedList =
      await portalGovernanceRepository.revokeAllPortalUserSessions(
        params.userId,
        tx
      );

    return { updated: updatedUser, revokedSessions: revokedList };
  });

  await flushPortalGovernanceCacheEffects({
    userId: params.userId,
    revokedSessions,
    invalidateStats: true,
  });

  await Promise.all([
    adminAuditRepository.recordAuditLog({
      adminId: params.operator.id,
      action: "user_sessions_revoked",
      targetType: "user",
      targetId: params.userId,
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `强制下线用户 ${updated.email} 全部活跃会话（共 ${revokedSessions.length} 条），会话版本升级至 v${updated.sessionVersion}`,
    }),
    portalGovernanceRepository.recordPortalSecurityAuditLog({
      userId: params.userId,
      eventType: "other_sessions_revoked",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `管理员 ${params.operator.email} 强制下线全端会话，会话版本升级至 v${updated.sessionVersion}`,
    }),
  ]);

  return {
    revokedCount: revokedSessions.length,
    sessionVersion: updated.sessionVersion,
    message: `已强制下线全部 ${revokedSessions.length} 条活跃会话，并升级会话版本至 v${updated.sessionVersion}`,
  };
}
