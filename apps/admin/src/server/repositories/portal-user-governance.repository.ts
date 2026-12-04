import {
  and,
  asc,
  desc,
  eq,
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
  db,
  ensureDatabaseReady,
  escapeLikePattern,
} from "@account-system/shared/db";
import {
  securityAuditLogs,
  userIdentities,
  users,
  userSessions,
} from "@account-system/shared/db/schema";
import { encodeKeysetCursor } from "@account-system/shared/pagination";
import type {
  AccountStatus,
  ActiveSessionItem,
  AdminUserDetail,
  AdminUserListItem,
  AdminUserListResult,
  AuditLogItem,
  UserIdentityItem,
} from "@account-system/shared/types";
import {
  getAuditEventLabel,
  type AdminUpdateUserProfileInput,
  type AdminUserListQueryInput,
} from "@account-system/shared/validations";
import type { AdminDbExecutor } from "@/server/repositories/admin-user.repository";
import { buildSortableKeysetCondition } from "@/server/repositories/keyset-helper";
import {
  SAFE_PORTAL_USER_COLUMNS,
  toPortalUserWithVersion,
  toUserListItem,
  UUID_PATTERN,
  type PortalUserWithVersion,
  type SafeUserRow,
} from "@/server/repositories/portal-governance.shared";

function buildOrderByClause(query: AdminUserListQueryInput): SQL[] {
  const isAsc = query.sortOrder === "asc";
  const idTieBreaker = isAsc ? asc(users.id) : desc(users.id);
  if (query.sortBy === "loginCount") {
    return [
      isAsc ? asc(users.loginCount) : desc(users.loginCount),
      idTieBreaker,
    ];
  }
  if (query.sortBy === "lastLoginAt") {
    // 无论升序还是降序，未登录过的 NULL 值统一排在末尾，并以 id 构成严格全序
    return [
      isAsc
        ? sql`${users.lastLoginAt} ASC NULLS LAST`
        : sql`${users.lastLoginAt} DESC NULLS LAST`,
      idTieBreaker,
    ];
  }
  return [isAsc ? asc(users.createdAt) : desc(users.createdAt), idTieBreaker];
}

function encodeUserCursor(
  row: SafeUserRow,
  sortBy: AdminUserListQueryInput["sortBy"],
  sortOrder: AdminUserListQueryInput["sortOrder"]
): string {
  const value =
    sortBy === "loginCount"
      ? row.loginCount
      : sortBy === "lastLoginAt"
        ? row.lastLoginAt
        : row.createdAt;
  return encodeKeysetCursor({
    sortBy,
    sortOrder,
    value,
    id: row.id,
  });
}

/** 面向 C 端用户的后台治理仓储（分页检索、详情、创建、资料编辑、单/批量启停与重置密码） */
export const portalUserGovernanceRepository = {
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

    const filterWhereClause =
      conditions.length > 0 ? and(...conditions) : undefined;
    const dataConditions = [...conditions];
    const hasCursor = Boolean(query.cursor);

    if (query.cursor) {
      dataConditions.push(
        buildSortableKeysetCondition({
          rawCursor: query.cursor,
          sortBy: query.sortBy,
          sortOrder: query.sortOrder,
          createdAtColumn: users.createdAt,
          lastLoginAtColumn: users.lastLoginAt,
          loginCountColumn: users.loginCount,
          idColumn: users.id,
        })
      );
    }

    const dataWhereClause =
      dataConditions.length > 0 ? and(...dataConditions) : undefined;

    const baseDataQuery = db
      .select(SAFE_PORTAL_USER_COLUMNS)
      .from(users)
      .where(dataWhereClause)
      .orderBy(...buildOrderByClause(query))
      .limit(query.limit + 1);

    const [countResult, fetchedRows] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(filterWhereClause),
      hasCursor ? baseDataQuery : baseDataQuery.offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const hasMore = fetchedRows.length > query.limit;
    const rows = hasMore ? fetchedRows.slice(0, query.limit) : fetchedRows;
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

    const lastRow = rows[rows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeUserCursor(lastRow, query.sortBy, query.sortOrder)
        : null;

    return {
      users: list,
      total,
      limit: query.limit,
      offset: hasCursor ? 0 : query.offset,
      hasMore,
      nextCursor,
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
      .returning(SAFE_PORTAL_USER_COLUMNS);

    return toUserListItem(created, 0);
  },

  /** 按 ID 查询门户用户安全基础行 */
  async findPortalUserById(userId: string): Promise<PortalUserWithVersion | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select(SAFE_PORTAL_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    return row ? toPortalUserWithVersion(row) : null;
  },

  /** 查询门户用户完整详情（资料 + 活跃会话 + 最近 20 条安全审计日志 + 外部绑定身份） */
  async findPortalUserDetail(userId: string): Promise<AdminUserDetail | null> {
    await ensureDatabaseReady();

    const [userRow] = await db
      .select(SAFE_PORTAL_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!userRow) {
      return null;
    }

    const now = new Date();
    const [sessionRows, auditRows, identityRows] = await Promise.all([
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
      db
        .select()
        .from(userIdentities)
        .where(eq(userIdentities.userId, userId))
        .orderBy(desc(userIdentities.createdAt), desc(userIdentities.id)),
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

    const linkedIdentities: UserIdentityItem[] = identityRows.map((row) => ({
      id: row.id,
      provider: row.provider,
      providerAccountId: row.providerAccountId,
      providerEmail: row.providerEmail,
      emailVerified: row.emailVerified,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));

    return {
      user: toPortalUserWithVersion(userRow),
      activeSessions,
      recentAuditLogs,
      linkedIdentities,
    };
  },

  /** 批量按主键查询门户用户安全基础行（支持事务内执行） */
  async findPortalUsersByIds(
    userIds: readonly string[],
    executor: AdminDbExecutor = db
  ): Promise<PortalUserWithVersion[]> {
    if (userIds.length === 0) {
      return [];
    }
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const rows = await executor
      .select(SAFE_PORTAL_USER_COLUMNS)
      .from(users)
      .where(inArray(users.id, [...userIds]));
    return rows.map(toPortalUserWithVersion);
  },

  /** 批量更新门户用户状态（禁用时原子递增 session_version，支持事务内执行） */
  async batchUpdatePortalUsersStatus(
    userIds: readonly string[],
    status: AccountStatus,
    executor: AdminDbExecutor = db
  ): Promise<PortalUserWithVersion[]> {
    if (userIds.length === 0) {
      return [];
    }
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

    const updatedRows = await executor
      .update(users)
      .set(updateSet)
      .where(inArray(users.id, [...userIds]))
      .returning(SAFE_PORTAL_USER_COLUMNS);

    return updatedRows.map(toPortalUserWithVersion);
  },

  /** 批量原子递增门户用户 session_version（支持事务内执行） */
  async batchBumpPortalUsersSessionVersion(
    userIds: readonly string[],
    executor: AdminDbExecutor = db
  ): Promise<PortalUserWithVersion[]> {
    if (userIds.length === 0) {
      return [];
    }
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();
    const updatedRows = await executor
      .update(users)
      .set({
        sessionVersion: sql`${users.sessionVersion} + 1`,
        updatedAt: now,
      })
      .where(inArray(users.id, [...userIds]))
      .returning(SAFE_PORTAL_USER_COLUMNS);

    return updatedRows.map(toPortalUserWithVersion);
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
      .returning(SAFE_PORTAL_USER_COLUMNS);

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
      .returning(SAFE_PORTAL_USER_COLUMNS);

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
      .returning(SAFE_PORTAL_USER_COLUMNS);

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
      .returning(SAFE_PORTAL_USER_COLUMNS);

    return updated ? toPortalUserWithVersion(updated) : null;
  },
};
