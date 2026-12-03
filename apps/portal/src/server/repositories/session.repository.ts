import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";
import { parseUserAgent } from "@account-system/shared/validations";
import {
  buildPortalSessionTouchKey,
  cacheClient,
} from "@account-system/shared/cache";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import {
  userSessions,
  type UserSessionRecord,
} from "@account-system/shared/db/schema";
import { logger } from "@account-system/shared/http";
import type { PortalDbExecutor } from "@/server/repositories/user.repository";

/** 活跃时间写削峰节流窗口：每台设备每 5 分钟至多触发一次数据库写入 */
export const SESSION_TOUCH_THROTTLE_SECONDS = 300;

export interface RevokedSessionMeta {
  id: string;
  remainingSeconds: number;
}

/** 生成会话活跃时间写节流缓存键（默认 acct:sess:touch:{jti}） */
export function getSessionTouchKey(jti: string): string {
  return buildPortalSessionTouchKey(jti);
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function computeRemainingSeconds(expiresAt: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1_000));
}

/**
 * 多端活跃会话数据访问层（PostgreSQL + 5 分钟活跃时间写削峰缓存）
 */
export const sessionRepository = {
  /** 登录/注册/重签令牌时登记活跃设备会话（主键直接复用 JWT jti，支持事务执行器） */
  async createSession(
    params: {
      id: string;
      userId: string;
      sessionVersion: number;
      ipAddress?: string;
      userAgent?: string | null;
      expiresInSeconds: number;
    },
    executor: PortalDbExecutor = db
  ): Promise<UserSessionRecord> {
    if (executor === db) {
      await ensureDatabaseReady();
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + params.expiresInSeconds * 1_000);
    const normalizedIp = truncate(params.ipAddress?.trim() || "127.0.0.1", 64);
    const normalizedUa = truncate(params.userAgent?.trim() || "", 512);
    const { deviceLabel, deviceType } = parseUserAgent(normalizedUa);

    const [created] = await executor
      .insert(userSessions)
      .values({
        id: params.id,
        userId: params.userId,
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

  /** 查询用户当前全部有效活跃会话（未吊销且未过期，按最近活跃时间倒序） */
  async findActiveSessionsByUserId(
    userId: string
  ): Promise<UserSessionRecord[]> {
    await ensureDatabaseReady();
    const now = new Date();

    return db
      .select()
      .from(userSessions)
      .where(
        and(
          eq(userSessions.userId, userId),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now)
        )
      )
      .orderBy(desc(userSessions.lastActiveAt), desc(userSessions.createdAt));
  },

  /** 按会话 ID 与归属用户查询单条会话记录（防止越权操作） */
  async findSessionByIdForUser(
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

  /** 吊销指定用户的单条活跃会话，返回剩余 TTL 供调用方同步写入 Redis 黑名单（支持事务执行器） */
  async revokeSessionById(
    userId: string,
    sessionId: string,
    executor: PortalDbExecutor = db
  ): Promise<RevokedSessionMeta | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const [revoked] = await executor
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

  /** 主动登出时按 jti 标记当前会话已吊销 */
  async revokeSessionByJti(jti: string): Promise<void> {
    try {
      await ensureDatabaseReady();
      await db
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(userSessions.id, jti), isNull(userSessions.revokedAt)));
    } catch (error) {
      logger.warn("session.repository", "登出标记会话吊销失败", { error, jti });
    }
  },

  /** 批量吊销指定用户除 excludeSessionId 外的全部活跃会话（支持事务执行器） */
  async revokeOtherSessionsByUserId(
    userId: string,
    excludeSessionId: string,
    executor: PortalDbExecutor = db
  ): Promise<RevokedSessionMeta[]> {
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
          ne(userSessions.id, excludeSessionId),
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

  /** 批量吊销指定用户的全部活跃会话（用于找回密码踢全端或改密重签，支持事务执行器） */
  async revokeAllSessionsByUserId(
    userId: string,
    executor: PortalDbExecutor = db
  ): Promise<RevokedSessionMeta[]> {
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

  /**
   * 节流更新会话最近活跃时间：
   * 利用 acct:sess:touch:{jti}（TTL 300s）限制每设备每 5 分钟至多写库 1 次，削减 99% 写流量
   */
  async touchSessionLastActive(jti: string): Promise<boolean> {
    try {
      const touchKey = getSessionTouchKey(jti);
      const alreadyTouched = await cacheClient.exists(touchKey);
      if (alreadyTouched) {
        return false;
      }

      await cacheClient.set(touchKey, "1", SESSION_TOUCH_THROTTLE_SECONDS);
      await ensureDatabaseReady();
      await db
        .update(userSessions)
        .set({ lastActiveAt: new Date() })
        .where(and(eq(userSessions.id, jti), isNull(userSessions.revokedAt)));

      return true;
    } catch (error) {
      logger.warn("session.repository", "节流更新活跃时间失败（已忽略）", {
        error,
        jti,
      });
      return false;
    }
  },
};
