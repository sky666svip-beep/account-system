import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import {
  userSessions,
  type UserSessionRecord,
} from "@account-system/shared/db/schema";
import type { AdminDbExecutor } from "@/server/repositories/admin-user.repository";
import {
  computeRemainingSeconds,
  type RevokedPortalSessionMeta,
  type RevokedPortalSessionWithUserMeta,
} from "@/server/repositories/portal-governance.shared";

/** 面向 C 端活跃会话的后台吊销管控仓储 */
export const portalSessionGovernanceRepository = {
  /** 查询门户用户单条会话记录 */
  async findPortalUserSessionById(
    userId: string,
    sessionId: string
  ): Promise<UserSessionRecord | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select()
      .from(userSessions)
      .where(
        and(eq(userSessions.id, sessionId), eq(userSessions.userId, userId))
      )
      .limit(1);
    return row ?? null;
  },

  /** 吊销门户用户单条活跃会话 */
  async revokePortalUserSessionById(
    userId: string,
    sessionId: string
  ): Promise<RevokedPortalSessionMeta | null> {
    await ensureDatabaseReady();
    const now = new Date();

    const [revoked] = await db
      .update(userSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(userSessions.id, sessionId),
          eq(userSessions.userId, userId),
          isNull(userSessions.revokedAt)
        )
      )
      .returning({
        id: userSessions.id,
        expiresAt: userSessions.expiresAt,
      });

    if (!revoked) {
      return null;
    }

    return {
      id: revoked.id,
      remainingSeconds: computeRemainingSeconds(revoked.expiresAt),
    };
  },

  /** 批量吊销门户用户全部活跃会话（支持事务内执行） */
  async revokeAllPortalUserSessions(
    userId: string,
    executor: AdminDbExecutor = db
  ): Promise<RevokedPortalSessionMeta[]> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const rows = await executor
      .update(userSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(userSessions.userId, userId),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now)
        )
      )
      .returning({
        id: userSessions.id,
        expiresAt: userSessions.expiresAt,
      });

    return rows.map((row) => ({
      id: row.id,
      remainingSeconds: computeRemainingSeconds(row.expiresAt),
    }));
  },

  /** 批量吊销多名门户用户的全部活跃会话（支持事务内执行） */
  async batchRevokeAllPortalUsersSessions(
    userIds: readonly string[],
    executor: AdminDbExecutor = db
  ): Promise<RevokedPortalSessionWithUserMeta[]> {
    if (userIds.length === 0) {
      return [];
    }
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();
    const rows = await executor
      .update(userSessions)
      .set({ revokedAt: now })
      .where(
        and(
          inArray(userSessions.userId, [...userIds]),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now)
        )
      )
      .returning({
        id: userSessions.id,
        userId: userSessions.userId,
        expiresAt: userSessions.expiresAt,
      });

    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      remainingSeconds: computeRemainingSeconds(row.expiresAt),
    }));
  },
};
