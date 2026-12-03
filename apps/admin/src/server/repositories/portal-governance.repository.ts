import {
  and,
  asc,
  desc,
  eq,
  gte,
  gt,
  ilike,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import {
  buildPortalProfileCacheKey,
  cacheClient,
} from "@account-system/shared/cache";
import {
  db,
  ensureDatabaseReady,
  escapeLikePattern,
  getDbMode,
} from "@account-system/shared/db";
import {
  adminAuditLogs,
  adminSessions,
  adminUsers,
  securityAuditLogs,
  users,
  userSessions,
  type UserSessionRecord,
} from "@account-system/shared/db/schema";
import { logger } from "@account-system/shared/http";
import type {
  AccountProfile,
  AccountStatus,
  ActiveSessionItem,
  AdminGlobalSecurityLogItem,
  AdminGlobalSecurityLogListResult,
  AdminRegistrationTrendPoint,
  AdminTableStats,
  AdminUserDetail,
  AdminUserListItem,
  AdminUserListResult,
  AuditEventStatus,
  AuditEventType,
  AuditLogItem,
} from "@account-system/shared/types";
import { calculateProfileCompleteness } from "@account-system/shared/utils";
import {
  AUDIT_CATEGORY_EVENTS,
  getAuditEventLabel,
  parseUserAgent,
  type AdminSecurityLogQueryInput,
  type AdminUpdateUserProfileInput,
  type AdminUserListQueryInput,
} from "@account-system/shared/validations";
import type { AdminDbExecutor } from "@/server/repositories/admin-user.repository";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CORE_TABLE_NAMES = [
  "users",
  "user_sessions",
  "security_audit_logs",
  "admin_users",
  "admin_sessions",
  "admin_audit_logs",
] as const;

const SAFE_USER_COLUMNS = {
  id: users.id,
  email: users.email,
  displayName: users.displayName,
  avatarUrl: users.avatarUrl,
  bio: users.bio,
  timezone: users.timezone,
  status: users.status,
  sessionVersion: users.sessionVersion,
  loginCount: users.loginCount,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
};

const GLOBAL_SECURITY_LOG_SELECT = {
  id: securityAuditLogs.id,
  userId: securityAuditLogs.userId,
  userEmail: users.email,
  userDisplayName: users.displayName,
  eventType: securityAuditLogs.eventType,
  status: securityAuditLogs.status,
  ipAddress: securityAuditLogs.ipAddress,
  deviceLabel: securityAuditLogs.deviceLabel,
  detail: securityAuditLogs.detail,
  createdAt: securityAuditLogs.createdAt,
};

type SafeUserRow = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string;
  timezone: string;
  status: AccountStatus;
  sessionVersion: number;
  loginCount: number;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export interface RevokedPortalSessionMeta {
  id: string;
  remainingSeconds: number;
}

export type PortalUserWithVersion = AccountProfile & { sessionVersion: number };

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function computeRemainingSeconds(expiresAt: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1_000));
}

function toPortalUserWithVersion(row: SafeUserRow): PortalUserWithVersion {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    bio: row.bio,
    timezone: row.timezone,
    status: row.status,
    sessionVersion: row.sessionVersion,
    loginCount: row.loginCount,
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    profileCompleteness: calculateProfileCompleteness({
      email: row.email,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
      bio: row.bio,
      timezone: row.timezone,
    }),
  };
}

function toUserListItem(
  row: SafeUserRow,
  activeSessionCount: number
): AdminUserListItem {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    timezone: row.timezone,
    status: row.status,
    sessionVersion: row.sessionVersion,
    loginCount: row.loginCount,
    activeSessionCount,
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapGlobalSecurityLogRow(row: {
  id: string;
  userId: string;
  userEmail: string | null;
  userDisplayName: string | null;
  eventType: AuditEventType;
  status: AuditEventStatus;
  ipAddress: string;
  deviceLabel: string;
  detail: string;
  createdAt: Date;
}): AdminGlobalSecurityLogItem {
  return {
    id: row.id,
    userId: row.userId,
    userEmail: row.userEmail ?? "",
    // 关联用户为空时返回空串，由前端按当前语言渲染双语兜底文案
    userDisplayName: row.userDisplayName ?? "",
    eventType: row.eventType,
    eventLabel: getAuditEventLabel(row.eventType),
    status: row.status,
    ipAddress: row.ipAddress,
    deviceLabel: row.deviceLabel,
    detail: row.detail,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * 在 PostgreSQL 模式下从系统目录 pg_class.reltuples 读取近似行数（O(1) 避免 50 万级大表全扫）
 * - 仅返回 reltuples > 0 的有效估值；PGlite 模式或尚未 ANALYZE（<=0）时由调用方回退精确 COUNT(*)
 */
async function estimatePostgresTableRows(
  tableNames: readonly string[]
): Promise<Map<string, number>> {
  const estimates = new Map<string, number>();
  if (getDbMode() !== "postgres" || tableNames.length === 0) {
    return estimates;
  }

  try {
    const rawResult = await db.execute<{
      relname: string;
      estimate: string | number;
    }>(sql`
      SELECT c.relname, c.reltuples::bigint AS estimate
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema()
        AND c.relkind = 'r'
        AND c.relname IN (${sql.join(
          tableNames.map((name) => sql`${name}`),
          sql`, `
        )})
    `);

    const rows = Array.isArray(rawResult)
      ? rawResult
      : ((rawResult as { rows?: Array<{ relname: string; estimate: string | number }> })
          .rows ?? []);

    for (const row of rows) {
      const value = Number(row.estimate);
      if (Number.isFinite(value) && value > 0) {
        estimates.set(row.relname, Math.round(value));
      }
    }
  } catch (error) {
    logger.warn(
      "portal-governance.repository",
      "读取 pg_class.reltuples 估算表行数失败，将回退精确计数",
      { error }
    );
  }

  return estimates;
}

/** 跨端缓存联动核心：后台变更 C 端用户后立即删除门户用户资料缓存 */
export async function invalidatePortalProfileCache(
  userId: string
): Promise<void> {
  await cacheClient.del(buildPortalProfileCacheKey(userId));
}

function buildOrderByClause(query: AdminUserListQueryInput): SQL[] {
  const isAsc = query.sortOrder === "asc";
  if (query.sortBy === "loginCount") {
    return [
      isAsc ? asc(users.loginCount) : desc(users.loginCount),
      desc(users.createdAt),
    ];
  }
  if (query.sortBy === "lastLoginAt") {
    // 无论升序还是降序，未登录过的 NULL 值统一排在末尾
    return [
      isAsc
        ? sql`${users.lastLoginAt} ASC NULLS LAST`
        : sql`${users.lastLoginAt} DESC NULLS LAST`,
      desc(users.createdAt),
    ];
  }
  return [isAsc ? asc(users.createdAt) : desc(users.createdAt)];
}

function formatUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** 面向 C 端账户/会话/审计日志的后台跨端治理与全站统计仓储 */
export const portalGovernanceRepository = {
  /** 分页、筛选、排序查询门户用户列表（命中 UUID 短路精确查主键，避免 OR ILIKE 全表扫描） */
  async listPortalUsers(
    query: AdminUserListQueryInput
  ): Promise<AdminUserListResult> {
    await ensureDatabaseReady();

    const conditions: SQL[] = [];
    if (query.status !== "all") {
      conditions.push(eq(users.status, query.status));
    }
    if (query.search) {
      const keyword = query.search.trim();
      if (UUID_PATTERN.test(keyword)) {
        conditions.push(eq(users.id, keyword));
      } else {
        const pattern = `%${escapeLikePattern(keyword)}%`;
        conditions.push(
          or(ilike(users.email, pattern), ilike(users.displayName, pattern))!
        );
      }
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [countResult, rows] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(whereClause),
      db
        .select(SAFE_USER_COLUMNS)
        .from(users)
        .where(whereClause)
        .orderBy(...buildOrderByClause(query))
        .limit(query.limit)
        .offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const activeCountMap = new Map<string, number>();

    if (rows.length > 0) {
      const now = new Date();
      const userIds = rows.map((row) => row.id);
      const sessionCounts = await db
        .select({
          userId: userSessions.userId,
          count: sql<number>`count(*)::int`,
        })
        .from(userSessions)
        .where(
          and(
            inArray(userSessions.userId, userIds),
            isNull(userSessions.revokedAt),
            gt(userSessions.expiresAt, now)
          )
        )
        .groupBy(userSessions.userId);

      for (const item of sessionCounts) {
        activeCountMap.set(item.userId, Number(item.count));
      }
    }

    const list: AdminUserListItem[] = rows.map((row) =>
      toUserListItem(row, activeCountMap.get(row.id) ?? 0)
    );

    return {
      users: list,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + list.length < total,
    };
  },

  /** 检查门户邮箱是否已存在 */
  async existsByEmail(normalizedEmail: string): Promise<boolean> {
    await ensureDatabaseReady();
    const [row] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);
    return Boolean(row);
  },

  /** 后台代建 C 端用户（允许企业/自定义域名邮箱） */
  async createPortalUser(params: {
    email: string;
    displayName: string;
    passwordHash: string;
    timezone: string;
    bio: string;
    status: AccountStatus;
  }): Promise<AdminUserListItem> {
    await ensureDatabaseReady();
    const now = new Date();

    const [created] = await db
      .insert(users)
      .values({
        id: uuidv7(),
        email: params.email.trim().toLowerCase(),
        passwordHash: params.passwordHash,
        displayName: params.displayName.trim(),
        avatarUrl: null,
        bio: params.bio.trim(),
        timezone: params.timezone.trim(),
        status: params.status,
        sessionVersion: 1,
        loginCount: 0,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning(SAFE_USER_COLUMNS);

    return toUserListItem(created, 0);
  },

  /** 按 ID 查询门户用户安全基础行 */
  async findPortalUserById(userId: string): Promise<PortalUserWithVersion | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select(SAFE_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    return row ? toPortalUserWithVersion(row) : null;
  },

  /** 查询门户用户完整详情（资料 + 活跃会话 + 最近 20 条安全审计日志） */
  async findPortalUserDetail(userId: string): Promise<AdminUserDetail | null> {
    await ensureDatabaseReady();

    const [userRow] = await db
      .select(SAFE_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!userRow) {
      return null;
    }

    const now = new Date();
    const [sessionRows, auditRows] = await Promise.all([
      db
        .select()
        .from(userSessions)
        .where(
          and(
            eq(userSessions.userId, userId),
            isNull(userSessions.revokedAt),
            gt(userSessions.expiresAt, now)
          )
        )
        .orderBy(desc(userSessions.lastActiveAt), desc(userSessions.createdAt)),
      db
        .select()
        .from(securityAuditLogs)
        .where(eq(securityAuditLogs.userId, userId))
        .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
        .limit(20),
    ]);

    const activeSessions: ActiveSessionItem[] = sessionRows.map((row) => ({
      id: row.id,
      deviceLabel: row.deviceLabel,
      deviceType: row.deviceType,
      ipAddress: row.ipAddress,
      createdAt: row.createdAt.toISOString(),
      lastActiveAt: row.lastActiveAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: false,
    }));

    const recentAuditLogs: AuditLogItem[] = auditRows.map((row) => ({
      id: row.id,
      eventType: row.eventType,
      eventLabel: getAuditEventLabel(row.eventType),
      status: row.status,
      ipAddress: row.ipAddress,
      deviceLabel: row.deviceLabel,
      detail: row.detail,
      createdAt: row.createdAt.toISOString(),
    }));

    return {
      user: toPortalUserWithVersion(userRow),
      activeSessions,
      recentAuditLogs,
    };
  },

  /** 后台编辑门户用户资料（支持事务内执行；缓存失效由调用方事务提交后统一执行） */
  async updatePortalUserProfile(
    userId: string,
    input: AdminUpdateUserProfileInput,
    executor: AdminDbExecutor = db
  ): Promise<PortalUserWithVersion | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }

    const updateSet: {
      displayName: string;
      timezone: string;
      bio: string;
      updatedAt: Date;
      avatarUrl?: string | null;
    } = {
      displayName: input.displayName,
      timezone: input.timezone,
      bio: input.bio,
      updatedAt: new Date(),
    };

    if (input.avatarUrl !== undefined) {
      updateSet.avatarUrl =
        input.avatarUrl === null || input.avatarUrl === ""
          ? null
          : input.avatarUrl;
    }

    const [updated] = await executor
      .update(users)
      .set(updateSet)
      .where(eq(users.id, userId))
      .returning(SAFE_USER_COLUMNS);

    return updated ? toPortalUserWithVersion(updated) : null;
  },

  /** 更新门户用户状态（禁用时原子递增 session_version，支持事务内执行） */
  async updatePortalUserStatus(
    userId: string,
    status: AccountStatus,
    executor: AdminDbExecutor = db
  ): Promise<PortalUserWithVersion | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const updateSet =
      status === "disabled"
        ? {
            status,
            sessionVersion: sql`${users.sessionVersion} + 1`,
            updatedAt: now,
          }
        : {
            status,
            updatedAt: now,
          };

    const [updated] = await executor
      .update(users)
      .set(updateSet)
      .where(eq(users.id, userId))
      .returning(SAFE_USER_COLUMNS);

    return updated ? toPortalUserWithVersion(updated) : null;
  },

  /** 后台重置门户用户密码（原子更新哈希 + 递增 session_version，支持事务内执行） */
  async resetPortalUserPassword(
    userId: string,
    newPasswordHash: string,
    executor: AdminDbExecutor = db
  ): Promise<PortalUserWithVersion | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const [updated] = await executor
      .update(users)
      .set({
        passwordHash: newPasswordHash,
        sessionVersion: sql`${users.sessionVersion} + 1`,
        updatedAt: now,
      })
      .where(eq(users.id, userId))
      .returning(SAFE_USER_COLUMNS);

    return updated ? toPortalUserWithVersion(updated) : null;
  },

  /** 原子递增门户用户 session_version（支持事务内执行） */
  async bumpPortalUserSessionVersion(
    userId: string,
    executor: AdminDbExecutor = db
  ): Promise<PortalUserWithVersion | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const [updated] = await executor
      .update(users)
      .set({
        sessionVersion: sql`${users.sessionVersion} + 1`,
        updatedAt: now,
      })
      .where(eq(users.id, userId))
      .returning(SAFE_USER_COLUMNS);

    return updated ? toPortalUserWithVersion(updated) : null;
  },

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

  /** 向 C 端安全审计表写入双侧留痕记录 */
  async recordPortalSecurityAuditLog(params: {
    userId: string;
    eventType: AuditEventType;
    status: AuditEventStatus;
    ipAddress?: string;
    userAgent?: string | null;
    detail: string;
  }): Promise<void> {
    await ensureDatabaseReady();
    const { deviceLabel } = parseUserAgent(params.userAgent);

    await db.insert(securityAuditLogs).values({
      id: uuidv7(),
      userId: params.userId,
      eventType: params.eventType,
      status: params.status,
      ipAddress: truncate(params.ipAddress?.trim() || "127.0.0.1", 64),
      deviceLabel: truncate(deviceLabel, 128),
      detail: truncate(params.detail.trim(), 256),
      createdAt: new Date(),
    });
  },

  /** 获取最近 N 条全站安全失败告警（无 COUNT(*)，直接命中 (status, created_at) 复合索引） */
  async listRecentSecurityAlerts(
    limit = 10
  ): Promise<AdminGlobalSecurityLogItem[]> {
    await ensureDatabaseReady();

    const rows = await db
      .select(GLOBAL_SECURITY_LOG_SELECT)
      .from(securityAuditLogs)
      .leftJoin(users, eq(securityAuditLogs.userId, users.id))
      .where(eq(securityAuditLogs.status, "failure"))
      .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
      .limit(limit);

    return rows.map(mapGlobalSecurityLogRow);
  },

  /** 全站用户安全审计日志分页检索（UUID 精确短路 + 无搜索时 COUNT 去除无用 LEFT JOIN） */
  async listGlobalSecurityAuditLogs(
    query: AdminSecurityLogQueryInput
  ): Promise<AdminGlobalSecurityLogListResult> {
    await ensureDatabaseReady();

    const conditions: SQL[] = [];
    let needsUserJoinForCount = false;

    if (query.userId) {
      conditions.push(eq(securityAuditLogs.userId, query.userId));
    }
    if (query.eventType) {
      conditions.push(eq(securityAuditLogs.eventType, query.eventType));
    } else if (query.category !== "all") {
      conditions.push(
        inArray(
          securityAuditLogs.eventType,
          AUDIT_CATEGORY_EVENTS[query.category]
        )
      );
    }
    if (query.status !== "all") {
      conditions.push(eq(securityAuditLogs.status, query.status));
    }
    if (query.search) {
      const keyword = query.search.trim();
      if (UUID_PATTERN.test(keyword)) {
        // 命中 UUID 直接走精确等值查询，命中 user_id 或主键索引且无需联查 users
        conditions.push(
          or(
            eq(securityAuditLogs.userId, keyword),
            eq(securityAuditLogs.id, keyword)
          )!
        );
      } else {
        needsUserJoinForCount = true;
        const pattern = `%${escapeLikePattern(keyword)}%`;
        conditions.push(
          or(
            ilike(users.email, pattern),
            ilike(users.displayName, pattern),
            ilike(securityAuditLogs.ipAddress, pattern),
            ilike(securityAuditLogs.detail, pattern)
          )!
        );
      }
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const countQuery = needsUserJoinForCount
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(securityAuditLogs)
          .leftJoin(users, eq(securityAuditLogs.userId, users.id))
          .where(whereClause)
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(securityAuditLogs)
          .where(whereClause);

    const [countResult, rows] = await Promise.all([
      countQuery,
      db
        .select(GLOBAL_SECURITY_LOG_SELECT)
        .from(securityAuditLogs)
        .leftJoin(users, eq(securityAuditLogs.userId, users.id))
        .where(whereClause)
        .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
        .limit(query.limit)
        .offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const logs: AdminGlobalSecurityLogItem[] = rows.map(
      mapGlobalSecurityLogRow
    );

    return {
      logs,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + logs.length < total,
    };
  },

  /**
   * 仪表盘核心统计与近 14 日注册趋势（50 万级性能优化，PG 19 与 PGlite 100% 兼容）：
   * - PostgreSQL 模式下优先用 pg_class.reltuples 估算总用户数，配合索引条件统计禁用/近7日/今日，彻底消除无条件全表扫
   * - 最近告警走无 COUNT(*) 专用索引查询 listRecentSecurityAlerts(10)
   */
  async getOverviewMetrics(): Promise<{
    totalUsers: number;
    activeUsers: number;
    disabledUsers: number;
    newUsersToday: number;
    newUsersLast7Days: number;
    activeSessionsCount: number;
    failedLogins24h: number;
    totalAdmins: number;
    registrationTrend: AdminRegistrationTrendPoint[];
    recentSecurityAlerts: AdminGlobalSecurityLogItem[];
  }> {
    await ensureDatabaseReady();

    const now = new Date();
    const startOfTodayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );
    const last7DaysCutoff = new Date(now.getTime() - 7 * 86_400_000);
    const last24hCutoff = new Date(now.getTime() - 86_400_000);
    const trendStartUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 13)
    );

    const startOfTodayIso = startOfTodayUtc.toISOString();
    const last7DaysIso = last7DaysCutoff.toISOString();

    const estimates = await estimatePostgresTableRows(["users"]);
    const estimatedTotalUsers = estimates.get("users");

    const userStatsPromise =
      estimatedTotalUsers !== undefined && estimatedTotalUsers > 0
        ? Promise.all([
            // 仅命中 users_status_created_idx 统计禁用用户数，避免扫描全量活跃用户
            db
              .select({ count: sql<number>`count(*)::int` })
              .from(users)
              .where(eq(users.status, "disabled")),
            // 仅命中 users_created_at_idx 扫描近 7 日增量区间
            db
              .select({
                newUsersLast7Days: sql<number>`count(*)::int`,
                newUsersToday: sql<number>`count(*) filter (where ${users.createdAt} >= ${startOfTodayIso}::timestamptz)::int`,
              })
              .from(users)
              .where(gte(users.createdAt, last7DaysCutoff)),
          ]).then(([disabledRows, recentRows]) => {
            const disabledUsers = Number(disabledRows[0]?.count ?? 0);
            const newUsersLast7Days = Number(
              recentRows[0]?.newUsersLast7Days ?? 0
            );
            const newUsersToday = Number(recentRows[0]?.newUsersToday ?? 0);
            const totalUsers = Math.max(
              estimatedTotalUsers,
              disabledUsers,
              newUsersLast7Days
            );
            return {
              totalUsers,
              activeUsers: Math.max(0, totalUsers - disabledUsers),
              disabledUsers,
              newUsersToday,
              newUsersLast7Days,
            };
          })
        : db
            .select({
              totalUsers: sql<number>`count(*)::int`,
              activeUsers: sql<number>`count(*) filter (where ${users.status} = 'active')::int`,
              disabledUsers: sql<number>`count(*) filter (where ${users.status} = 'disabled')::int`,
              newUsersToday: sql<number>`count(*) filter (where ${users.createdAt} >= ${startOfTodayIso}::timestamptz)::int`,
              newUsersLast7Days: sql<number>`count(*) filter (where ${users.createdAt} >= ${last7DaysIso}::timestamptz)::int`,
            })
            .from(users)
            .then((rows) => ({
              totalUsers: Number(rows[0]?.totalUsers ?? 0),
              activeUsers: Number(rows[0]?.activeUsers ?? 0),
              disabledUsers: Number(rows[0]?.disabledUsers ?? 0),
              newUsersToday: Number(rows[0]?.newUsersToday ?? 0),
              newUsersLast7Days: Number(rows[0]?.newUsersLast7Days ?? 0),
            }));

    const [
      userStats,
      activeSessionsRow,
      failedLoginsRow,
      totalAdminsRow,
      trendRows,
      recentSecurityAlerts,
    ] = await Promise.all([
      userStatsPromise,
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(userSessions)
        .where(
          and(
            isNull(userSessions.revokedAt),
            gt(userSessions.expiresAt, now)
          )
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(securityAuditLogs)
        .where(
          and(
            eq(securityAuditLogs.eventType, "login_failed"),
            gte(securityAuditLogs.createdAt, last24hCutoff)
          )
        ),
      db.select({ count: sql<number>`count(*)::int` }).from(adminUsers),
      db
        .select({
          day: sql<string>`to_char(${users.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
          count: sql<number>`count(*)::int`,
        })
        .from(users)
        .where(gte(users.createdAt, trendStartUtc))
        .groupBy(
          sql`to_char(${users.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
        ),
      this.listRecentSecurityAlerts(10),
    ]);

    const trendMap = new Map<string, number>();
    for (const row of trendRows) {
      trendMap.set(row.day, Number(row.count));
    }

    const registrationTrend: AdminRegistrationTrendPoint[] = [];
    for (let offsetDay = 0; offsetDay < 14; offsetDay += 1) {
      const dateObj = new Date(
        trendStartUtc.getTime() + offsetDay * 86_400_000
      );
      const dayKey = formatUtcDateKey(dateObj);
      registrationTrend.push({
        date: dayKey,
        count: trendMap.get(dayKey) ?? 0,
      });
    }

    return {
      ...userStats,
      activeSessionsCount: Number(activeSessionsRow[0]?.count ?? 0),
      failedLogins24h: Number(failedLoginsRow[0]?.count ?? 0),
      totalAdmins: Number(totalAdminsRow[0]?.count ?? 0),
      registrationTrend,
      recentSecurityAlerts,
    };
  },

  /**
   * 统计 6 张核心数据表体量与活跃会话数：
   * - PostgreSQL 模式下全表体量优先读 pg_class.reltuples（<=0 或 PGlite 模式自动回退精确 COUNT(*)）
   * - 活跃会话数走 (revoked_at, expires_at) 全局复合索引实时统计
   */
  async getTableStats(): Promise<AdminTableStats> {
    await ensureDatabaseReady();
    const now = new Date();
    const estimates = await estimatePostgresTableRows(CORE_TABLE_NAMES);

    const resolveTableTotal = async (
      tableName: (typeof CORE_TABLE_NAMES)[number],
      countFallback: () => Promise<Array<{ count: number }>>
    ): Promise<number> => {
      const est = estimates.get(tableName);
      if (est !== undefined && est > 0) {
        return est;
      }
      const rows = await countFallback();
      return Number(rows[0]?.count ?? 0);
    };

    const [
      usersCount,
      userSessionsCount,
      activeUserSessionsRow,
      securityAuditLogsCount,
      adminUsersCount,
      adminSessionsCount,
      activeAdminSessionsRow,
      adminAuditLogsCount,
    ] = await Promise.all([
      resolveTableTotal("users", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(users)
      ),
      resolveTableTotal("user_sessions", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(userSessions)
      ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(userSessions)
        .where(
          and(
            isNull(userSessions.revokedAt),
            gt(userSessions.expiresAt, now)
          )
        ),
      resolveTableTotal("security_audit_logs", () =>
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(securityAuditLogs)
      ),
      resolveTableTotal("admin_users", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(adminUsers)
      ),
      resolveTableTotal("admin_sessions", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(adminSessions)
      ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(adminSessions)
        .where(
          and(
            isNull(adminSessions.revokedAt),
            gt(adminSessions.expiresAt, now)
          )
        ),
      resolveTableTotal("admin_audit_logs", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(adminAuditLogs)
      ),
    ]);

    return {
      users: usersCount,
      userSessions: userSessionsCount,
      activeUserSessions: Number(activeUserSessionsRow[0]?.count ?? 0),
      securityAuditLogs: securityAuditLogsCount,
      adminUsers: adminUsersCount,
      adminSessions: adminSessionsCount,
      activeAdminSessions: Number(activeAdminSessionsRow[0]?.count ?? 0),
      adminAuditLogs: adminAuditLogsCount,
    };
  },
};
