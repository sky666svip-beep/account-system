import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import {
  buildAdminSessionTouchKey,
  cacheClient,
} from "@account-system/shared/cache";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import {
  adminSessions,
  type AdminSessionRecord,
} from "@account-system/shared/db/schema";
import { logger } from "@account-system/shared/http";
import { parseUserAgent } from "@account-system/shared/validations";
import type { AdminDbExecutor } from "@/server/repositories/admin-user.repository";

/** 管理员会话活跃时间写削峰节流窗口（5 分钟至多写库 1 次） */
export const ADMIN_SESSION_TOUCH_THROTTLE_SECONDS = 300;

export interface RevokedAdminSessionMeta {
  id: string;
  remainingSeconds: number;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function computeRemainingSeconds(expiresAt: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1_000));
}

/** 独立管理员活跃会话数据访问层（PostgreSQL + 5 分钟活跃时间写削峰缓存） */
export const adminSessionRepository = {
  /** 登录或改密重签时登记管理员活跃会话（主键直接复用 JWT jti，支持事务内执行） */
  async createSession(
    params: {
      id: string;
      adminId: string;
      sessionVersion: number;
      ipAddress?: string;
      userAgent?: string | null;
      expiresInSeconds: number;
    },
    executor: AdminDbExecutor = db
  ): Promise<AdminSessionRecord> {
    if (executor === db) {
      await ensureDatabaseReady();
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + params.expiresInSeconds * 1_000);
    const normalizedIp = truncate(params.ipAddress?.trim() || "127.0.0.1", 64);
    const normalizedUa = truncate(params.userAgent?.trim() || "", 512);
    const { deviceLabel, deviceType } = parseUserAgent(normalizedUa);

    const [created] = await executor
      .insert(adminSessions)
      .values({
        id: params.id,
        adminId: params.adminId,
        sessionVersion: params.sessionVersion,
        ipAddress: normalizedIp,
        userAgent: normalizedUa,
        deviceLabel: truncate(deviceLabel, 128),
        deviceType,
        createdAt: now,
        lastActiveAt: now,
        expiresAt,
        revokedAt: null,
      })
      .returning();

    return created;
  },

  /** 查询指定管理员当前全部活跃会话（未吊销且未过期） */
  async findActiveSessionsByAdminId(
    adminId: string
  ): Promise<AdminSessionRecord[]> {
    await ensureDatabaseReady();
    const now = new Date();

    return db
      .select()
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.adminId, adminId),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now)
        )
      )
      .orderBy(desc(adminSessions.lastActiveAt), desc(adminSessions.createdAt));
  },

  /** 统计单个管理员当前活跃会话数 */
  async countActiveSessionsByAdminId(adminId: string): Promise<number> {
    await ensureDatabaseReady();
    const now = new Date();
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.adminId, adminId),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now)
        )
      );
    return Number(row?.count ?? 0);
  },

  /** 按会话 ID 与管理员 ID 精确查询，防止越权操作 */
  async findSessionByIdForAdmin(
    adminId: string,
    sessionId: string
  ): Promise<AdminSessionRecord | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select()
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.id, sessionId),
          eq(adminSessions.adminId, adminId)
        )
      )
      .limit(1);
    return row ?? null;
  },

  /** 吊销指定管理员的单条活跃会话 */
  async revokeSessionById(
    adminId: string,
    sessionId: string
  ): Promise<RevokedAdminSessionMeta | null> {
    await ensureDatabaseReady();
    const now = new Date();

    const [revoked] = await db
      .update(adminSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(adminSessions.id, sessionId),
          eq(adminSessions.adminId, adminId),
          isNull(adminSessions.revokedAt)
        )
      )
      .returning({
        id: adminSessions.id,
        expiresAt: adminSessions.expiresAt,
      });

    if (!revoked) {
      return null;
    }

    return {
      id: revoked.id,
      remainingSeconds: computeRemainingSeconds(revoked.expiresAt),
    };
  },

  /** 主动登出时按 jti 标记会话已吊销 */
  async revokeSessionByJti(jti: string): Promise<void> {
    try {
      await ensureDatabaseReady();
      await db
        .update(adminSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(adminSessions.id, jti), isNull(adminSessions.revokedAt)));
    } catch (error) {
      logger.warn("admin-session.repository", "登出标记管理员会话吊销失败", {
        error,
        jti,
      });
    }
  },

  /** 批量吊销指定管理员的全部活跃会话（支持事务内执行） */
  async revokeAllSessionsByAdminId(
    adminId: string,
    executor: AdminDbExecutor = db
  ): Promise<RevokedAdminSessionMeta[]> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const rows = await executor
      .update(adminSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(adminSessions.adminId, adminId),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now)
        )
      )
      .returning({
        id: adminSessions.id,
        expiresAt: adminSessions.expiresAt,
      });

    return rows.map((row) => ({
      id: row.id,
      remainingSeconds: computeRemainingSeconds(row.expiresAt),
    }));
  },

  /** 5 分钟写削峰节流更新管理员会话最近活跃时间 */
  async touchSessionLastActive(jti: string): Promise<boolean> {
    try {
      const touchKey = buildAdminSessionTouchKey(jti);
      const alreadyTouched = await cacheClient.exists(touchKey);
      if (alreadyTouched) {
        return false;
      }

      await cacheClient.set(
        touchKey,
        "1",
        ADMIN_SESSION_TOUCH_THROTTLE_SECONDS
      );
      await ensureDatabaseReady();
      await db
        .update(adminSessions)
        .set({ lastActiveAt: new Date() })
        .where(and(eq(adminSessions.id, jti), isNull(adminSessions.revokedAt)));
      return true;
    } catch (error) {
      logger.warn(
        "admin-session.repository",
        "节流更新管理员会话活跃时间失败（已忽略）",
        { error, jti }
      );
      return false;
    }
  },
};
