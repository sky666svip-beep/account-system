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
  type AppDatabase,
} from "@account-system/shared/db";
import {
  adminSessions,
  adminUsers,
  type AdminUserRecord,
} from "@account-system/shared/db/schema";
import type {
  AdminAccountListItem,
  AdminAccountListResult,
  AdminProfile,
  AdminRole,
  AdminStatus,
} from "@account-system/shared/types";
import type { AdminAccountListQueryInput } from "@account-system/shared/validations";
import {
  buildTimestampDescKeysetCondition,
  decodeTimestampDescCursor,
  encodeTimestampDescCursor,
} from "@/server/repositories/keyset-helper";

/** 数据库或事务执行器最小契约（兼容直连 db 与 db.transaction 的 tx） */
export type AdminDbExecutor = Pick<
  AppDatabase,
  "select" | "insert" | "update" | "delete" | "execute"
>;

/** 单次联查返回的管理员资料与当前会话吊销状态 */
export interface AdminWithSessionState {
  admin: AdminProfile;
  session: {
    id: string;
    revokedAt: Date | null;
    expiresAt: Date;
  } | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 显式安全列投影：常规查询绝不返回 passwordHash */
const SAFE_ADMIN_COLUMNS = {
  id: adminUsers.id,
  email: adminUsers.email,
  displayName: adminUsers.displayName,
  role: adminUsers.role,
  status: adminUsers.status,
  sessionVersion: adminUsers.sessionVersion,
  loginCount: adminUsers.loginCount,
  lastLoginAt: adminUsers.lastLoginAt,
  createdAt: adminUsers.createdAt,
  updatedAt: adminUsers.updatedAt,
};

type SafeAdminRow = {
  id: string;
  email: string;
  displayName: string;
  role: AdminRole;
  status: AdminStatus;
  sessionVersion: number;
  loginCount: number;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** 将管理员安全数据库行序列化为对外共享的 AdminProfile */
export function toAdminProfile(row: SafeAdminRow): AdminProfile {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    status: row.status,
    sessionVersion: row.sessionVersion,
    loginCount: row.loginCount,
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 独立管理员账号数据访问层（直连数据库保障权限与状态实时一致） */
export const adminUserRepository = {
  /** 邮箱查重专用：仅投影主键 id，绝不读取 passwordHash 等敏感列 */
  async existsByEmail(normalizedEmail: string): Promise<boolean> {
    await ensureDatabaseReady();
    const [row] = await db
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(eq(adminUsers.email, normalizedEmail))
      .limit(1);
    return Boolean(row);
  },

  /** 登录认证专用：按规范化邮箱查询完整管理员记录（含 passwordHash） */
  async findByEmailForAuth(
    normalizedEmail: string
  ): Promise<AdminUserRecord | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, normalizedEmail))
      .limit(1);
    return row ?? null;
  },

  /** 安全改密专用：按主键查询完整管理员记录（含 passwordHash） */
  async findByIdForAuth(adminId: string): Promise<AdminUserRecord | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.id, adminId))
      .limit(1);
    return row ?? null;
  },

  /** 按主键查询管理员安全资料（无 passwordHash，支持在事务内调用） */
  async findSafeById(
    adminId: string,
    executor: AdminDbExecutor = db
  ): Promise<AdminProfile | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const [row] = await executor
      .select(SAFE_ADMIN_COLUMNS)
      .from(adminUsers)
      .where(eq(adminUsers.id, adminId))
      .limit(1);
    return row ? toAdminProfile(row) : null;
  },

  /**
   * 鉴权专用单次联查：admin_users LEFT JOIN admin_sessions ON id = jti
   * 零额外 DB 往返即可在 Redis 重启或内存驱逐时识别已吊销/过期单端会话
   */
  async findSafeByIdWithSession(
    adminId: string,
    sessionId: string
  ): Promise<AdminWithSessionState | null> {
    if (!UUID_PATTERN.test(adminId) || !UUID_PATTERN.test(sessionId)) {
      return null;
    }

    await ensureDatabaseReady();
    const [row] = await db
      .select({
        ...SAFE_ADMIN_COLUMNS,
        sessionRowId: adminSessions.id,
        sessionRevokedAt: adminSessions.revokedAt,
        sessionExpiresAt: adminSessions.expiresAt,
      })
      .from(adminUsers)
      .leftJoin(
        adminSessions,
        and(
          eq(adminSessions.id, sessionId),
          eq(adminSessions.adminId, adminUsers.id)
        )
      )
      .where(eq(adminUsers.id, adminId))
      .limit(1);

    if (!row) {
      return null;
    }

    return {
      admin: toAdminProfile(row),
      session:
        row.sessionRowId && row.sessionExpiresAt
          ? {
              id: row.sessionRowId,
              revokedAt: row.sessionRevokedAt,
              expiresAt: row.sessionExpiresAt,
            }
          : null,
    };
  },

  /**
   * 事务内行锁查询所有活跃 super_admin 主键（按 id 升序加锁防并发死锁）
   * 彻底消除双超管并发互禁/互降权导致系统自锁的 TOCTOU 竞态
   */
  async lockActiveSuperAdminIds(executor: AdminDbExecutor): Promise<string[]> {
    const rows = await executor
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(
        and(eq(adminUsers.role, "super_admin"), eq(adminUsers.status, "active"))
      )
      .orderBy(asc(adminUsers.id))
      .for("update");
    return rows.map((row) => row.id);
  },

  /** 创建新管理员账号（应用层生成 UUIDv7 主键） */
  async createAdmin(params: {
    email: string;
    displayName: string;
    passwordHash: string;
    role: AdminRole;
  }): Promise<AdminProfile> {
    await ensureDatabaseReady();
    const now = new Date();
    const [created] = await db
      .insert(adminUsers)
      .values({
        id: uuidv7(),
        email: params.email.trim().toLowerCase(),
        passwordHash: params.passwordHash,
        displayName: params.displayName.trim(),
        role: params.role,
        status: "active",
        sessionVersion: 1,
        loginCount: 0,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning(SAFE_ADMIN_COLUMNS);

    return toAdminProfile(created);
  },

  /** 登录成功原子递增登录次数并更新最近登录时间 */
  async recordSuccessfulLogin(adminId: string): Promise<AdminProfile | null> {
    await ensureDatabaseReady();
    const now = new Date();
    const [updated] = await db
      .update(adminUsers)
      .set({
        loginCount: sql`${adminUsers.loginCount} + 1`,
        lastLoginAt: now,
        updatedAt: now,
      })
      .where(eq(adminUsers.id, adminId))
      .returning(SAFE_ADMIN_COLUMNS);

    return updated ? toAdminProfile(updated) : null;
  },

  /** 原子更新管理员密码哈希并递增 sessionVersion（支持事务内执行） */
  async updatePasswordAndBumpSessionVersion(
    adminId: string,
    newPasswordHash: string,
    executor: AdminDbExecutor = db
  ): Promise<AdminProfile | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();
    const [updated] = await executor
      .update(adminUsers)
      .set({
        passwordHash: newPasswordHash,
        sessionVersion: sql`${adminUsers.sessionVersion} + 1`,
        updatedAt: now,
      })
      .where(eq(adminUsers.id, adminId))
      .returning(SAFE_ADMIN_COLUMNS);

    return updated ? toAdminProfile(updated) : null;
  },

  /** 原子递增管理员 sessionVersion（用于强踢全部后台会话，支持事务内执行） */
  async bumpSessionVersion(
    adminId: string,
    executor: AdminDbExecutor = db
  ): Promise<AdminProfile | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();
    const [updated] = await executor
      .update(adminUsers)
      .set({
        sessionVersion: sql`${adminUsers.sessionVersion} + 1`,
        updatedAt: now,
      })
      .where(eq(adminUsers.id, adminId))
      .returning(SAFE_ADMIN_COLUMNS);

    return updated ? toAdminProfile(updated) : null;
  },

  /** 更新管理员信息（支持选择性递增 sessionVersion 与事务内执行） */
  async updateAdmin(
    adminId: string,
    fields: {
      displayName?: string;
      role?: AdminRole;
      status?: AdminStatus;
      passwordHash?: string;
      bumpSessionVersion?: boolean;
    },
    executor: AdminDbExecutor = db
  ): Promise<AdminProfile | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const updateSet: Record<string, unknown> = { updatedAt: now };
    if (fields.displayName !== undefined) {
      updateSet.displayName = fields.displayName.trim();
    }
    if (fields.role !== undefined) {
      updateSet.role = fields.role;
    }
    if (fields.status !== undefined) {
      updateSet.status = fields.status;
    }
    if (fields.passwordHash !== undefined) {
      updateSet.passwordHash = fields.passwordHash;
    }
    if (fields.bumpSessionVersion) {
      updateSet.sessionVersion = sql`${adminUsers.sessionVersion} + 1`;
    }

    const [updated] = await executor
      .update(adminUsers)
      .set(updateSet)
      .where(eq(adminUsers.id, adminId))
      .returning(SAFE_ADMIN_COLUMNS);

    return updated ? toAdminProfile(updated) : null;
  },

  /** 分页检索管理员列表并批量聚合各管理员当前活跃会话数 */
  async listAdmins(
    query: AdminAccountListQueryInput
  ): Promise<AdminAccountListResult> {
    await ensureDatabaseReady();

    const conditions: SQL[] = [];
    if (query.role !== "all") {
      conditions.push(eq(adminUsers.role, query.role));
    }
    if (query.status !== "all") {
      conditions.push(eq(adminUsers.status, query.status));
    }
    if (query.search) {
      const keyword = query.search.trim();
      if (UUID_PATTERN.test(keyword)) {
        // 命中 UUID 直接走主键精确等值查询，避免退化为 OR ILIKE 扫描
        conditions.push(eq(adminUsers.id, keyword));
      } else {
        const pattern = `%${escapeLikePattern(keyword)}%`;
        conditions.push(
          or(
            ilike(adminUsers.email, pattern),
            ilike(adminUsers.displayName, pattern)
          )!
        );
      }
    }

    const filterWhereClause =
      conditions.length > 0 ? and(...conditions) : undefined;
    const dataConditions = [...conditions];
    const hasCursor = Boolean(query.cursor);

    if (query.cursor) {
      const decodedCursor = decodeTimestampDescCursor(query.cursor);
      dataConditions.push(
        buildTimestampDescKeysetCondition(
          adminUsers.createdAt,
          adminUsers.id,
          decodedCursor
        )
      );
    }

    const dataWhereClause =
      dataConditions.length > 0 ? and(...dataConditions) : undefined;

    const baseDataQuery = db
      .select(SAFE_ADMIN_COLUMNS)
      .from(adminUsers)
      .where(dataWhereClause)
      .orderBy(desc(adminUsers.createdAt), desc(adminUsers.id))
      .limit(query.limit + 1);

    const [countResult, fetchedRows] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(adminUsers)
        .where(filterWhereClause),
      hasCursor ? baseDataQuery : baseDataQuery.offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const hasMore = fetchedRows.length > query.limit;
    const rows = hasMore ? fetchedRows.slice(0, query.limit) : fetchedRows;
    const activeCountMap = new Map<string, number>();

    if (rows.length > 0) {
      const now = new Date();
      const ids = rows.map((row) => row.id);
      const sessionCounts = await db
        .select({
          adminId: adminSessions.adminId,
          count: sql<number>`count(*)::int`,
        })
        .from(adminSessions)
        .where(
          and(
            inArray(adminSessions.adminId, ids),
            isNull(adminSessions.revokedAt),
            gt(adminSessions.expiresAt, now)
          )
        )
        .groupBy(adminSessions.adminId);

      for (const item of sessionCounts) {
        activeCountMap.set(item.adminId, Number(item.count));
      }
    }

    const admins: AdminAccountListItem[] = rows.map((row) => ({
      ...toAdminProfile(row),
      activeSessionCount: activeCountMap.get(row.id) ?? 0,
    }));

    const lastRow = rows[rows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeTimestampDescCursor(lastRow.createdAt, lastRow.id)
        : null;

    return {
      admins,
      total,
      limit: query.limit,
      offset: hasCursor ? 0 : query.offset,
      hasMore,
      nextCursor,
    };
  },
};
