import { and, eq, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type {
  AccountProfile,
  AccountStatus,
} from "@account-system/shared/types";
import { calculateProfileCompleteness } from "@account-system/shared/utils";
import type { UpdateProfileInput } from "@account-system/shared/validations";
import {
  buildPortalProfileCacheKey,
  cacheClient,
} from "@account-system/shared/cache";
import {
  db,
  ensureDatabaseReady,
  isUniqueConstraintError,
  type AppDatabase,
} from "@account-system/shared/db";
import {
  userSessions,
  users,
  type UserRecord,
} from "@account-system/shared/db/schema";
import { logger } from "@account-system/shared/http";

const PROFILE_CACHE_BASE_TTL_SECONDS = 120;
const PROFILE_CACHE_JITTER_MAX_SECONDS = 60;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 数据库或事务执行器最小契约（兼容直连 db 与 db.transaction 的 tx） */
export type PortalDbExecutor = Pick<
  AppDatabase,
  "select" | "insert" | "update" | "delete" | "execute"
>;

/** 缓存层保存的非敏感用户资料结构（严禁包含 passwordHash） */
export interface CachedUserProfile {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string;
  timezone: string;
  status: AccountStatus;
  sessionVersion: number;
  loginCount: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 鉴权单次联查返回的当前会话吊销与过期状态 */
export interface UserSessionAuthState {
  id: string;
  revokedAt: Date | null;
  expiresAt: Date;
}

/** 单次 LEFT JOIN 联查返回的用户资料与会话状态 */
export interface UserProfileWithSession {
  profile: CachedUserProfile;
  session: UserSessionAuthState | null;
}

/** 显式列投影：普通资料查询与写回永不查出 password_hash */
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

export { isUniqueConstraintError };

/** 生成用户资料缓存 Key（按项目前缀隔离，默认 acct:profile:{userId}） */
export function getProfileCacheKey(userId: string): string {
  return buildPortalProfileCacheKey(userId);
}

/** 计算带随机抖动的资料缓存 TTL（120s ~ 180s），缩小慢读脏回填窗口并防雪崩 */
export function computeProfileCacheTtl(): number {
  return (
    PROFILE_CACHE_BASE_TTL_SECONDS +
    Math.floor(Math.random() * (PROFILE_CACHE_JITTER_MAX_SECONDS + 1))
  );
}

function serializeSafeUser(row: SafeUserRow): CachedUserProfile {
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
  };
}

/** 将内部非敏感资料记录转换为对外共享的 AccountProfile 契约 */
export function toAccountProfile(user: CachedUserProfile): AccountProfile {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    timezone: user.timezone,
    status: user.status,
    loginCount: user.loginCount,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    profileCompleteness: calculateProfileCompleteness({
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      timezone: user.timezone,
    }),
  };
}

async function readProfileFromCache(
  userId: string
): Promise<CachedUserProfile | null> {
  try {
    const raw = await cacheClient.get(getProfileCacheKey(userId));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<CachedUserProfile>;
    if (!parsed || typeof parsed.id !== "string" || !parsed.email) {
      return null;
    }
    return parsed as CachedUserProfile;
  } catch {
    return null;
  }
}

async function writeProfileToCache(profile: CachedUserProfile): Promise<void> {
  try {
    await cacheClient.set(
      getProfileCacheKey(profile.id),
      JSON.stringify(profile),
      computeProfileCacheTtl()
    );
  } catch (error) {
    logger.warn("user.repository", "写入资料缓存失败（已降级忽略）", {
      error,
      userId: profile.id,
    });
  }
}

async function invalidateProfileCache(userId: string): Promise<void> {
  try {
    await cacheClient.del(getProfileCacheKey(userId));
  } catch (error) {
    logger.warn("user.repository", "删除资料缓存失败", { error, userId });
  }
}

/**
 * 用户数据访问层（PostgreSQL + Redis Cache-Aside）
 * 严格隔离数据库读写与缓存失效策略，严禁将密码哈希写入缓存
 */
export const userRepository = {
  /** 主动删除用户资料缓存（供事务提交后调用，避免事务未提交前提前失效引发脏回填） */
  invalidateProfileCache,

  /** 登录认证专用：按规范化邮箱走唯一索引直查数据库（含 passwordHash，不缓存） */
  async findByEmailForAuth(
    normalizedEmail: string
  ): Promise<UserRecord | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);
    return row ?? null;
  },

  /** 安全操作专用：按主键直查完整记录（含 passwordHash 与绑定邮箱，供改密双重校验与防自锁使用） */
  async findByIdForAuth(
    userId: string,
    executor: PortalDbExecutor = db
  ): Promise<UserRecord | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const [row] = await executor
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row ?? null;
  },

  /** 自助注册写入新用户（支持事务执行器，应用层生成 UUIDv7 主键，初始登录次数记 1 次） */
  async createUser(
    params: {
      email: string;
      passwordHash: string;
      displayName: string;
      avatarUrl?: string | null;
      timezone?: string;
    },
    executor: PortalDbExecutor = db
  ): Promise<CachedUserProfile> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const [created] = await executor
      .insert(users)
      .values({
        id: uuidv7(),
        email: params.email.trim().toLowerCase(),
        passwordHash: params.passwordHash,
        displayName: params.displayName.trim(),
        avatarUrl: params.avatarUrl?.trim() ? params.avatarUrl.trim() : null,
        bio: "",
        timezone: params.timezone ?? "Asia/Shanghai",
        status: "active",
        sessionVersion: 1,
        loginCount: 1,
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning(SAFE_USER_COLUMNS);

    return serializeSafeUser(created);
  },

  /** 原子更新密码哈希并递增 sessionVersion（事务外直调时自动 DEL 资料缓存，事务内由调用方提交后失效） */
  async updatePasswordAndBumpSessionVersion(
    userId: string,
    newPasswordHash: string,
    executor: PortalDbExecutor = db
  ): Promise<CachedUserProfile | null> {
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

    if (!updated) {
      return null;
    }

    if (executor === db) {
      await invalidateProfileCache(userId);
    }
    return serializeSafeUser(updated);
  },

  /** 原子递增 sessionVersion（用于一键下线其他全部设备，事务内由调用方提交后失效缓存） */
  async bumpSessionVersion(
    userId: string,
    executor: PortalDbExecutor = db
  ): Promise<CachedUserProfile | null> {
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

    if (!updated) {
      return null;
    }

    if (executor === db) {
      await invalidateProfileCache(userId);
    }
    return serializeSafeUser(updated);
  },

  /** 仅尝试从资料缓存读取（未命中或异常返回 null，不触发查库） */
  async findCachedProfileById(
    userId: string
  ): Promise<CachedUserProfile | null> {
    return readProfileFromCache(userId);
  },

  /** Cache-Aside 查询用户非敏感资料：先查缓存，未命中再按主键点查数据库并回填缓存 */
  async findProfileById(userId: string): Promise<CachedUserProfile | null> {
    const cached = await readProfileFromCache(userId);
    if (cached) {
      return cached;
    }

    await ensureDatabaseReady();
    const [row] = await db
      .select(SAFE_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      return null;
    }

    const profile = serializeSafeUser(row);
    await writeProfileToCache(profile);
    return profile;
  },

  /**
   * 鉴权专用单次联查：users LEFT JOIN user_sessions ON id = jti
   * 在资料缓存未命中或 Redis 异常降级时单次查询即可核验用户状态、版本号及单端会话吊销状态
   */
  async findProfileWithSessionById(
    userId: string,
    sessionId: string,
    options?: { writeCache?: boolean }
  ): Promise<UserProfileWithSession | null> {
    if (!UUID_PATTERN.test(userId) || !UUID_PATTERN.test(sessionId)) {
      return null;
    }

    await ensureDatabaseReady();
    const [row] = await db
      .select({
        ...SAFE_USER_COLUMNS,
        sessionRowId: userSessions.id,
        sessionRevokedAt: userSessions.revokedAt,
        sessionExpiresAt: userSessions.expiresAt,
      })
      .from(users)
      .leftJoin(
        userSessions,
        and(eq(userSessions.id, sessionId), eq(userSessions.userId, users.id))
      )
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      return null;
    }

    const profile = serializeSafeUser(row);
    if (options?.writeCache !== false) {
      await writeProfileToCache(profile);
    }

    return {
      profile,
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

  /** 更新基本资料：先持久化写库，成功后立即 DEL 缓存避免脏读 */
  async updateProfile(
    userId: string,
    input: UpdateProfileInput
  ): Promise<CachedUserProfile | null> {
    await ensureDatabaseReady();

    const updateFields: {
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
      updateFields.avatarUrl =
        input.avatarUrl === null || input.avatarUrl === ""
          ? null
          : input.avatarUrl;
    }

    const [updated] = await db
      .update(users)
      .set(updateFields)
      .where(eq(users.id, userId))
      .returning(SAFE_USER_COLUMNS);

    if (!updated) {
      return null;
    }

    await invalidateProfileCache(userId);
    return serializeSafeUser(updated);
  },

  /** 登录成功原子递增登录次数与最近登录时间（支持事务执行器，事务内由调用方提交后失效缓存） */
  async recordSuccessfulLogin(
    userId: string,
    executor: PortalDbExecutor = db
  ): Promise<CachedUserProfile | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();

    const [updated] = await executor
      .update(users)
      .set({
        loginCount: sql`${users.loginCount} + 1`,
        lastLoginAt: now,
        updatedAt: now,
      })
      .where(eq(users.id, userId))
      .returning(SAFE_USER_COLUMNS);

    if (!updated) {
      return null;
    }

    if (executor === db) {
      await invalidateProfileCache(userId);
    }
    return serializeSafeUser(updated);
  },
};
