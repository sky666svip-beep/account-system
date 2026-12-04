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
  AdminBatchOperationFailure,
  AdminBatchRevokeSessionsResult,
  AdminBatchUserStatusResult,
  AdminUserDetail,
  AdminUserListItem,
  AdminUserListResult,
  WebhookEventType,
} from "@account-system/shared/types";
import type {
  AdminBatchRevokeSessionsInput,
  AdminBatchUserStatusInput,
  AdminCreateUserInput,
  AdminResetUserPasswordInput,
  AdminUpdateUserProfileInput,
  AdminUpdateUserStatusInput,
  AdminUserListQueryInput,
} from "@account-system/shared/validations";
import { dispatchAccountEvent } from "@account-system/shared/webhooks";
import { adminAuditRepository } from "@/server/repositories/admin-audit.repository";
import { portalAuditQueryRepository } from "@/server/repositories/portal-audit-query.repository";
import {
  invalidatePortalProfileCache,
  type PortalUserWithVersion,
  type RevokedPortalSessionMeta,
} from "@/server/repositories/portal-governance.shared";
import { portalSessionGovernanceRepository } from "@/server/repositories/portal-session-governance.repository";
import { portalUserGovernanceRepository } from "@/server/repositories/portal-user-governance.repository";
import type {
  AdminClientContext,
  AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";
import { AdminServiceError } from "@/server/services/admin-error";
import { invalidateAdminStatsCache } from "@/server/services/overview-system.service";

/** 事务提交后统一执行跨端缓存失效与门户黑名单写入（容错非阻断，单点异常记结构化告警） */
async function flushPortalGovernanceCacheEffects(params: {
  userId?: string;
  userIds?: readonly string[];
  revokedSessions?: readonly RevokedPortalSessionMeta[];
  invalidateStats?: boolean;
}): Promise<void> {
  const tasks: Array<{ label: string; promise: Promise<unknown> }> = [];
  const targetUserIds = new Set<string>();

  if (params.userId) {
    targetUserIds.add(params.userId);
  }
  for (const id of params.userIds ?? []) {
    targetUserIds.add(id);
  }

  for (const id of targetUserIds) {
    tasks.push({
      label: `portal-profile-cache:${id}`,
      promise: invalidatePortalProfileCache(id),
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

/** 容错非阻断分发账户生命周期 Webhook 事件（异常绝不阻断主管理流程） */
async function dispatchAccountEventSafe(
  eventType: WebhookEventType,
  data: Record<string, unknown>
): Promise<void> {
  try {
    await dispatchAccountEvent(eventType, data);
  } catch (error) {
    logger.warn(
      "user-management.service",
      "分发 Webhook 账户事件失败（已降级忽略）",
      {
        eventType,
        error,
      }
    );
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
  return portalUserGovernanceRepository.listPortalUsers(query);
}

/** 后台代建 C 端门户用户（支持企业/自定义域名，唯一邮箱冲突返回 409） */
export async function createPortalUserByAdmin(params: {
  operator: AuthenticatedAdmin;
  input: AdminCreateUserInput;
  context?: AdminClientContext;
}): Promise<AdminUserListItem> {
  const normalizedEmail = params.input.email.trim().toLowerCase();
  const exists = await portalUserGovernanceRepository.existsByEmail(normalizedEmail);
  if (exists) {
    const message = "该邮箱已被注册，请更换其他邮箱地址";
    throw new AdminServiceError(409, "EMAIL_ALREADY_EXISTS", message, {
      fieldErrors: { email: message },
    });
  }

  const passwordHash = await hashPassword(params.input.password);

  let created: AdminUserListItem;
  try {
    created = await portalUserGovernanceRepository.createPortalUser({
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

  await dispatchAccountEventSafe("user.created", {
    userId: created.id,
    email: created.email,
    displayName: created.displayName,
    status: created.status,
    operatorAdminId: params.operator.id,
    operatorAdminEmail: params.operator.email,
  });

  return created;
}

/** 获取单个门户用户完整详情（资料 + 活跃会话 + 最近安全审计） */
export async function getPortalUserDetail(
  userId: string
): Promise<AdminUserDetail> {
  const detail = await portalUserGovernanceRepository.findPortalUserDetail(userId);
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
  const updated = await portalUserGovernanceRepository.updatePortalUserProfile(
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

  await dispatchAccountEventSafe("user.profile_updated", {
    userId: updated.id,
    email: updated.email,
    displayName: updated.displayName,
    timezone: updated.timezone,
    operatorAdminId: params.operator.id,
    operatorAdminEmail: params.operator.email,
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
  const existing = await portalUserGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!existing) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedUser = await portalUserGovernanceRepository.updatePortalUserStatus(
      params.userId,
      params.input.status,
      tx
    );
    if (!updatedUser) {
      throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
    }

    const revokedList =
      params.input.status === "disabled"
        ? await portalSessionGovernanceRepository.revokeAllPortalUserSessions(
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
      portalAuditQueryRepository.recordPortalSecurityAuditLog({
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
      portalAuditQueryRepository.recordPortalSecurityAuditLog({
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

  await dispatchAccountEventSafe(
    params.input.status === "disabled" ? "user.disabled" : "user.enabled",
    {
      userId: updated.id,
      email: updated.email,
      displayName: updated.displayName,
      status: updated.status,
      sessionVersion: updated.sessionVersion,
      revokedSessionsCount,
      operatorAdminId: params.operator.id,
      operatorAdminEmail: params.operator.email,
    }
  );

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
  const existing = await portalUserGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!existing) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  const newPasswordHash = await hashPassword(params.input.newPassword);
  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedUser =
      await portalUserGovernanceRepository.resetPortalUserPassword(
        params.userId,
        newPasswordHash,
        tx
      );
    if (!updatedUser) {
      throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
    }

    const revokedList =
      await portalSessionGovernanceRepository.revokeAllPortalUserSessions(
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
    portalAuditQueryRepository.recordPortalSecurityAuditLog({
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

  await dispatchAccountEventSafe("user.password_reset", {
    userId: updated.id,
    email: updated.email,
    sessionVersion: updated.sessionVersion,
    revokedSessionsCount: revokedSessions.length,
    operatorAdminId: params.operator.id,
    operatorAdminEmail: params.operator.email,
  });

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
  const user = await portalUserGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!user) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  const targetSession =
    await portalSessionGovernanceRepository.findPortalUserSessionById(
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

  const revoked = await portalSessionGovernanceRepository.revokePortalUserSessionById(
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
    portalAuditQueryRepository.recordPortalSecurityAuditLog({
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
  const existing = await portalUserGovernanceRepository.findPortalUserById(
    params.userId
  );
  if (!existing) {
    throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
  }

  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedUser =
      await portalUserGovernanceRepository.bumpPortalUserSessionVersion(
        params.userId,
        tx
      );
    if (!updatedUser) {
      throw new AdminServiceError(404, "USER_NOT_FOUND", "未找到该门户用户");
    }

    const revokedList =
      await portalSessionGovernanceRepository.revokeAllPortalUserSessions(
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
    portalAuditQueryRepository.recordPortalSecurityAuditLog({
      userId: params.userId,
      eventType: "other_sessions_revoked",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `管理员 ${params.operator.email} 强制下线全端会话，会话版本升级至 v${updated.sessionVersion}`,
    }),
  ]);

  await dispatchAccountEventSafe("user.sessions_revoked", {
    userId: updated.id,
    email: updated.email,
    sessionVersion: updated.sessionVersion,
    revokedCount: revokedSessions.length,
    operatorAdminId: params.operator.id,
    operatorAdminEmail: params.operator.email,
  });

  return {
    revokedCount: revokedSessions.length,
    sessionVersion: updated.sessionVersion,
    message: `已强制下线全部 ${revokedSessions.length} 条活跃会话，并升级会话版本至 v${updated.sessionVersion}`,
  };
}

/**
 * 后台批量启用/禁用门户用户（单事务收口主表与会话吊销 + 提交后并发清缓存/写黑名单 + 双侧审计 + 非阻断 Webhook）
 */
export async function batchUpdatePortalUsersStatusByAdmin(params: {
  operator: AuthenticatedAdmin;
  input: AdminBatchUserStatusInput;
  context?: AdminClientContext;
}): Promise<AdminBatchUserStatusResult> {
  await ensureDatabaseReady();

  const targetIds = params.input.userIds;
  const targetStatus = params.input.status;

  const { updatedUsers, skippedCount, failures, revokedSessions } =
    await db.transaction(async (tx) => {
      const existingUsers =
        await portalUserGovernanceRepository.findPortalUsersByIds(targetIds, tx);
      const existingMap = new Map(existingUsers.map((user) => [user.id, user]));

      const missingFailures: AdminBatchOperationFailure[] = [];
      const toUpdateIds: string[] = [];
      let skipped = 0;

      for (const userId of targetIds) {
        const user = existingMap.get(userId);
        if (!user) {
          missingFailures.push({
            userId,
            code: "USER_NOT_FOUND",
            message: "未找到该门户用户",
          });
          continue;
        }
        if (user.status === targetStatus) {
          skipped += 1;
          continue;
        }
        toUpdateIds.push(userId);
      }

      if (toUpdateIds.length === 0) {
        return {
          updatedUsers: [] as PortalUserWithVersion[],
          skippedCount: skipped,
          failures: missingFailures,
          revokedSessions: [] as Array<
            RevokedPortalSessionMeta & { userId: string }
          >,
        };
      }

      const updated =
        await portalUserGovernanceRepository.batchUpdatePortalUsersStatus(
          toUpdateIds,
          targetStatus,
          tx
        );

      const revoked =
        targetStatus === "disabled"
          ? await portalSessionGovernanceRepository.batchRevokeAllPortalUsersSessions(
              toUpdateIds,
              tx
            )
          : [];

      return {
        updatedUsers: updated,
        skippedCount: skipped,
        failures: missingFailures,
        revokedSessions: revoked,
      };
    });

  if (updatedUsers.length > 0) {
    await flushPortalGovernanceCacheEffects({
      userIds: updatedUsers.map((user) => user.id),
      revokedSessions,
      invalidateStats: true,
    });
  }

  const revokedCountByUser = new Map<string, number>();
  for (const session of revokedSessions) {
    revokedCountByUser.set(
      session.userId,
      (revokedCountByUser.get(session.userId) ?? 0) + 1
    );
  }

  const actionVerb = targetStatus === "disabled" ? "批量禁用" : "批量启用";
  await Promise.all([
    adminAuditRepository.recordAuditLog({
      adminId: params.operator.id,
      action: "users_batch_status_updated",
      targetType: "user",
      targetId: updatedUsers.length === 1 ? updatedUsers[0].id : "batch",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: appendReason(
        `${actionVerb}门户用户：请求 ${targetIds.length} 人，更新 ${updatedUsers.length} 人，跳过 ${skippedCount} 人，失败 ${failures.length} 人，吊销会话 ${revokedSessions.length} 条`,
        params.input.reason
      ),
    }),
    portalAuditQueryRepository.recordPortalSecurityAuditLogsBatch(
      updatedUsers.map((user) => {
        const userRevoked = revokedCountByUser.get(user.id) ?? 0;
        return {
          userId: user.id,
          eventType:
            targetStatus === "disabled"
              ? "other_sessions_revoked"
              : "profile_updated",
          status: "success" as const,
          ipAddress: params.context?.ip,
          userAgent: params.context?.userAgent,
          detail:
            targetStatus === "disabled"
              ? appendReason(
                  `管理员 ${params.operator.email} 批量停用账户，会话版本升级至 v${user.sessionVersion} 并强制下线 ${userRevoked} 条活跃会话`,
                  params.input.reason
                )
              : appendReason(
                  `管理员 ${params.operator.email} 批量恢复启用该账户`,
                  params.input.reason
                ),
        };
      })
    ),
  ]);

  if (updatedUsers.length > 0) {
    const webhookEvent: WebhookEventType =
      targetStatus === "disabled" ? "user.disabled" : "user.enabled";
    await Promise.allSettled(
      updatedUsers.map((user) =>
        dispatchAccountEventSafe(webhookEvent, {
          userId: user.id,
          email: user.email,
          displayName: user.displayName,
          status: user.status,
          sessionVersion: user.sessionVersion,
          revokedSessionsCount: revokedCountByUser.get(user.id) ?? 0,
          operatorAdminId: params.operator.id,
          operatorAdminEmail: params.operator.email,
          batch: true,
        })
      )
    );
  }

  return {
    requestedCount: targetIds.length,
    updatedCount: updatedUsers.length,
    skippedCount,
    status: targetStatus,
    failures,
    message: `${actionVerb}完成：成功更新 ${updatedUsers.length} 人，跳过 ${skippedCount} 人，失败 ${failures.length} 人`,
  };
}

/**
 * 后台批量强制下线门户用户全端会话（单事务批量升版并吊销会话 + 提交后并发清缓存/写黑名单 + 双侧审计 + 非阻断 Webhook）
 */
export async function batchRevokePortalUsersSessionsByAdmin(params: {
  operator: AuthenticatedAdmin;
  input: AdminBatchRevokeSessionsInput;
  context?: AdminClientContext;
}): Promise<AdminBatchRevokeSessionsResult> {
  await ensureDatabaseReady();

  const targetIds = params.input.userIds;

  const { updatedUsers, failures, revokedSessions } = await db.transaction(
    async (tx) => {
      const existingUsers =
        await portalUserGovernanceRepository.findPortalUsersByIds(targetIds, tx);
      const existingSet = new Set(existingUsers.map((user) => user.id));

      const missingFailures: AdminBatchOperationFailure[] = [];
      const affectedIds: string[] = [];

      for (const userId of targetIds) {
        if (!existingSet.has(userId)) {
          missingFailures.push({
            userId,
            code: "USER_NOT_FOUND",
            message: "未找到该门户用户",
          });
          continue;
        }
        affectedIds.push(userId);
      }

      if (affectedIds.length === 0) {
        return {
          updatedUsers: [] as PortalUserWithVersion[],
          failures: missingFailures,
          revokedSessions: [] as Array<
            RevokedPortalSessionMeta & { userId: string }
          >,
        };
      }

      const updated =
        await portalUserGovernanceRepository.batchBumpPortalUsersSessionVersion(
          affectedIds,
          tx
        );
      const revoked =
        await portalSessionGovernanceRepository.batchRevokeAllPortalUsersSessions(
          affectedIds,
          tx
        );

      return {
        updatedUsers: updated,
        failures: missingFailures,
        revokedSessions: revoked,
      };
    }
  );

  if (updatedUsers.length > 0) {
    await flushPortalGovernanceCacheEffects({
      userIds: updatedUsers.map((user) => user.id),
      revokedSessions,
      invalidateStats: true,
    });
  }

  const revokedCountByUser = new Map<string, number>();
  for (const session of revokedSessions) {
    revokedCountByUser.set(
      session.userId,
      (revokedCountByUser.get(session.userId) ?? 0) + 1
    );
  }

  await Promise.all([
    adminAuditRepository.recordAuditLog({
      adminId: params.operator.id,
      action: "users_batch_sessions_revoked",
      targetType: "user",
      targetId: updatedUsers.length === 1 ? updatedUsers[0].id : "batch",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: appendReason(
        `批量强制下线用户全端会话：请求 ${targetIds.length} 人，影响 ${updatedUsers.length} 人，吊销活跃会话 ${revokedSessions.length} 条，失败 ${failures.length} 人`,
        params.input.reason
      ),
    }),
    portalAuditQueryRepository.recordPortalSecurityAuditLogsBatch(
      updatedUsers.map((user) => {
        const userRevoked = revokedCountByUser.get(user.id) ?? 0;
        return {
          userId: user.id,
          eventType: "other_sessions_revoked" as const,
          status: "success" as const,
          ipAddress: params.context?.ip,
          userAgent: params.context?.userAgent,
          detail: appendReason(
            `管理员 ${params.operator.email} 批量强制下线全端会话（吊销 ${userRevoked} 条），会话版本升级至 v${user.sessionVersion}`,
            params.input.reason
          ),
        };
      })
    ),
  ]);

  if (updatedUsers.length > 0) {
    await Promise.allSettled(
      updatedUsers.map((user) =>
        dispatchAccountEventSafe("user.sessions_revoked", {
          userId: user.id,
          email: user.email,
          sessionVersion: user.sessionVersion,
          revokedCount: revokedCountByUser.get(user.id) ?? 0,
          operatorAdminId: params.operator.id,
          operatorAdminEmail: params.operator.email,
          batch: true,
        })
      )
    );
  }

  return {
    requestedCount: targetIds.length,
    affectedUserCount: updatedUsers.length,
    revokedSessionCount: revokedSessions.length,
    failures,
    message: `批量强制下线完成：已影响 ${updatedUsers.length} 名用户，共吊销 ${revokedSessions.length} 条活跃会话`,
  };
}
