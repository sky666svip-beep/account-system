import type {
  ActiveSessionItem,
  ActiveSessionsResult,
  AuditLogListResult,
  RevokeOtherSessionsResult,
  RevokeSessionResult,
} from "@account-system/shared/types";
import {
  auditLogQuerySchema,
  sessionIdParamSchema,
} from "@account-system/shared/validations";
import {
  parseExpiresInSeconds,
  signSessionToken,
} from "@account-system/shared/auth/jwt";
import { cacheClient } from "@account-system/shared/cache";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import { DomainServiceError, logger } from "@account-system/shared/http";
import { recordAuthEventMetric } from "@account-system/shared/observability";
import { formatZodFieldErrors } from "@account-system/shared/utils";
import { auditLogRepository } from "@/server/repositories/audit-log.repository";
import {
  sessionRepository,
  type RevokedSessionMeta,
} from "@/server/repositories/session.repository";
import { userRepository } from "@/server/repositories/user.repository";
import { getRevokedTokenKey } from "@/server/services/auth.service";
import { emitAccountWebhookEvent } from "@/server/services/event-emitter";

export interface SecurityClientContext {
  ip?: string;
  userAgent?: string | null;
}

/** 安全中心领域异常（继承统一 DomainServiceError） */
export class SecurityServiceError extends DomainServiceError {
  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors?: Record<string, string>
  ) {
    super(status, code, message, fieldErrors);
    this.name = "SecurityServiceError";
  }
}

async function blacklistSessions(
  revokedList: readonly RevokedSessionMeta[]
): Promise<void> {
  if (revokedList.length === 0) {
    return;
  }
  const results = await Promise.allSettled(
    revokedList.map((item) =>
      cacheClient.set(
        getRevokedTokenKey(item.id),
        "1",
        Math.max(1, item.remainingSeconds)
      )
    )
  );
  for (const settled of results) {
    if (settled.status === "rejected") {
      logger.warn("security.service", "写入会话吊销黑名单失败（已容错忽略）", {
        error: settled.reason,
      });
    }
  }
}

/** 查询当前用户的全部有效活跃设备会话（当前设备置顶，其余按最近活跃时间倒序） */
export async function getActiveSessions(
  userId: string,
  currentJti: string,
  sessionVersion: number
): Promise<ActiveSessionsResult> {
  const rows = await sessionRepository.findActiveSessionsByUserId(userId);

  const sessions: ActiveSessionItem[] = rows
    .map((row) => ({
      id: row.id,
      deviceLabel: row.deviceLabel,
      deviceType: row.deviceType,
      ipAddress: row.ipAddress,
      createdAt: row.createdAt.toISOString(),
      lastActiveAt: row.lastActiveAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: row.id === currentJti,
    }))
    .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));

  return {
    sessions,
    totalActive: sessions.length,
    sessionVersion,
  };
}

/**
 * 远程下线单台非当前设备：
 * 1. 校验 UUID 参数并禁止踢出当前设备（400）
 * 2. 校验会话归属权（非本人或已失效返回 404）
 * 3. PG 标记 revoked_at + 容错写入 Redis 黑名单
 * 4. 记录 session_revoked 安全审计日志
 */
export async function revokeSingleSession(params: {
  userId: string;
  targetSessionId: string;
  currentJti: string;
  context?: SecurityClientContext;
}): Promise<RevokeSessionResult> {
  const parsed = sessionIdParamSchema.safeParse(params.targetSessionId);
  if (!parsed.success) {
    throw new SecurityServiceError(
      400,
      "INVALID_SESSION_ID",
      parsed.error.issues[0]?.message ?? "无效的会话标识格式"
    );
  }

  const sessionId = parsed.data;
  if (sessionId === params.currentJti) {
    throw new SecurityServiceError(
      400,
      "CANNOT_REVOKE_CURRENT_SESSION",
      "不能通过远程下线移除当前正在使用的设备，如需退出请点击退出登录"
    );
  }

  const target = await sessionRepository.findSessionByIdForUser(
    params.userId,
    sessionId
  );
  if (!target || target.revokedAt !== null || target.expiresAt <= new Date()) {
    throw new SecurityServiceError(
      404,
      "SESSION_NOT_FOUND",
      "未找到该活跃设备会话或该设备已下线"
    );
  }

  const revoked = await sessionRepository.revokeSessionById(
    params.userId,
    sessionId
  );
  if (!revoked) {
    throw new SecurityServiceError(
      404,
      "SESSION_NOT_FOUND",
      "未找到该活跃设备会话或该设备已下线"
    );
  }

  await blacklistSessions([revoked]);

  await auditLogRepository.recordAuditLog({
    userId: params.userId,
    eventType: "session_revoked",
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `已远程下线设备：${target.deviceLabel} (${target.ipAddress})`,
  });

  await emitAccountWebhookEvent("user.sessions_revoked", {
    userId: params.userId,
    scope: "single",
    revokedSessionIds: [sessionId],
    revokedCount: 1,
  });
  recordAuthEventMetric("session_revoked", "success");

  return {
    revokedId: sessionId,
    message: "已将该设备远程下线",
  };
}

/**
 * 一键下线其他所有设备（原子事务保障，绝不出现先拉黑当前端再升版失败导致用户自锁）：
 * 1. 单事务内原子递增 users.session_version、吊销其他与当前旧会话、为当前设备重签 JWT 并登记新活跃会话
 * 2. 事务提交后容错写入旧会话黑名单并清理资料缓存
 * 3. 记录 other_sessions_revoked 安全审计日志
 */
export async function revokeOtherSessions(params: {
  userId: string;
  currentJti: string;
  context?: SecurityClientContext;
}): Promise<{
  result: RevokeOtherSessionsResult;
  token: string;
  jti: string;
  expiresInSeconds: number;
  sessionVersion: number;
}> {
  await ensureDatabaseReady();

  const { updatedUser, revokedOthers, revokedCurrent, signed } =
    await db.transaction(async (tx) => {
      const bumped = await userRepository.bumpSessionVersion(params.userId, tx);
      if (!bumped) {
        throw new SecurityServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
      }

      const others = await sessionRepository.revokeOtherSessionsByUserId(
        params.userId,
        params.currentJti,
        tx
      );
      const current = await sessionRepository.revokeSessionById(
        params.userId,
        params.currentJti,
        tx
      );

      const newSigned = await signSessionToken({
        userId: params.userId,
        sessionVersion: bumped.sessionVersion,
      });

      await sessionRepository.createSession(
        {
          id: newSigned.jti,
          userId: params.userId,
          sessionVersion: bumped.sessionVersion,
          ipAddress: params.context?.ip,
          userAgent: params.context?.userAgent,
          expiresInSeconds: newSigned.expiresInSeconds,
        },
        tx
      );

      return {
        updatedUser: bumped,
        revokedOthers: others,
        revokedCurrent: current,
        signed: newSigned,
      };
    });

  const toBlacklist: RevokedSessionMeta[] = [...revokedOthers];
  if (revokedCurrent) {
    toBlacklist.push(revokedCurrent);
  } else {
    toBlacklist.push({
      id: params.currentJti,
      remainingSeconds: parseExpiresInSeconds(process.env.JWT_EXPIRES_IN),
    });
  }

  await Promise.allSettled([
    userRepository.invalidateProfileCache(params.userId),
    blacklistSessions(toBlacklist),
  ]);

  const revokedCount = revokedOthers.length;
  await auditLogRepository.recordAuditLog({
    userId: params.userId,
    eventType: "other_sessions_revoked",
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail:
      revokedCount > 0
        ? `已一键下线其他 ${revokedCount} 台设备，会话版本升级至 v${updatedUser.sessionVersion}`
        : `已刷新当前设备会话版本至 v${updatedUser.sessionVersion}，其余历史令牌全部失效`,
  });

  await emitAccountWebhookEvent("user.sessions_revoked", {
    userId: params.userId,
    scope: "others",
    revokedSessionIds: revokedOthers.map((item) => item.id),
    revokedCount,
    sessionVersion: updatedUser.sessionVersion,
  });
  recordAuthEventMetric("sessions_revoked", "success");

  return {
    result: {
      revokedCount,
      message:
        revokedCount > 0
          ? `已成功下线其他 ${revokedCount} 台设备，当前设备会话已安全刷新`
          : "已刷新当前设备会话版本，所有历史设备均已安全下线",
    },
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
    sessionVersion: updatedUser.sessionVersion,
  };
}

/** 分页与按分类查询当前用户的安全审计日志 */
export async function getAuditLogs(
  userId: string,
  rawQuery: unknown
): Promise<AuditLogListResult> {
  const parsed = auditLogQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage =
      parsed.error.issues[0]?.message ?? "安全审计日志查询参数无效";
    throw new SecurityServiceError(
      400,
      "VALIDATION_ERROR",
      firstMessage,
      fieldErrors
    );
  }

  return auditLogRepository.listAuditLogsByUserId(userId, parsed.data);
}
