import { eq, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { AccountProfile, AccountStatus } from "@/lib/types";
import { calculateProfileCompleteness } from "@/lib/utils";
import type { UpdateProfileInput } from "@/lib/validations/account";
import { buildCacheKey } from "@/server/cache/keys";
import { cacheClient } from "@/server/cache/redis";
import { db, ensureDatabaseReady } from "@/server/db";
import { users, type UserRecord } from "@/server/db/schema";

const PROFILE_CACHE_BASE_TTL_SECONDS = 900;
const PROFILE_CACHE_JITTER_MAX_SECONDS = 120;

/** 缓存层保存的非敏感用户资料结构（严禁包含 passwordHash） */
export interface CachedUserProfile {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  jobTitle: string;
  department: string;
  bio: string;
  timezone: string;
  status: AccountStatus;
  sessionVersion: number;
  loginCount: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 显式列投影：普通资料查询与写回永不查出 password_hash */
const SAFE_USER_COLUMNS = {
  id: users.id,
  email: users.email,
  displayName: users.displayName,
  avatarUrl: users.avatarUrl,
  jobTitle: users.jobTitle,
  department: users.department,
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
  jobTitle: string;
  department: string;
  bio: string;
  timezone: string;
  status: AccountStatus;
  sessionVersion: number;
  loginCount: number;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** 生成用户资料缓存 Key（按项目前缀隔离，默认 acct:profile:{userId}） */
export function getProfileCacheKey(userId: string): string {
  return buildCacheKey("profile", userId);
}

/** 计算带随机抖动的资料缓存 TTL（900s ~ 1020s），预防热点缓存同时过期引发雪崩 */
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
    jobTitle: row.jobTitle,
    department: row.department,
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
    jobTitle: user.jobTitle,
    department: user.department,
    bio: user.bio,
    timezone: user.timezone,
    status: user.status,
    loginCount: user.loginCount,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    profileCompleteness: calculateProfileCompleteness({
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      jobTitle: user.jobTitle,
      department: user.department,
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
    console.warn("[user.repository] 写入资料缓存失败（已降级忽略）:", error);
  }
}

async function invalidateProfileCache(userId: string): Promise<void> {
  try {
    await cacheClient.del(getProfileCacheKey(userId));
  } catch (error) {
    console.warn("[user.repository] 删除资料缓存失败:", error);
  }
}

/** 识别 PostgreSQL / PGlite 唯一约束冲突错误（错误码 23505） */
export function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  return err.code === "23505" || err.cause?.code === "23505";
}

/**
 * 用户数据访问层（PostgreSQL + Redis Cache-Aside）
 * 严格隔离数据库读写与缓存失效策略，严禁将密码哈希写入缓存
 */
export const userRepository = {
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

  /** 安全操作专用：按主键直查完整记录（含 passwordHash 与绑定邮箱，供改密双重校验使用） */
  async findByIdForAuth(userId: string): Promise<UserRecord | null> {
    await ensureDatabaseReady();
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row ?? null;
  },

  /** 自助注册写入新用户（应用层生成 UUIDv7 主键，初始登录次数记 1 次） */
  async createUser(params: {
    email: string;
    passwordHash: string;
    displayName: string;
    timezone?: string;
  }): Promise<CachedUserProfile> {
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
        jobTitle: "",
        department: "",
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

  /** 原子更新密码哈希并递增 sessionVersion，同时主动 DEL 资料缓存使旧会话即刻失效 */
  async updatePasswordAndBumpSessionVersion(
    userId: string,
    newPasswordHash: string
  ): Promise<CachedUserProfile | null> {
    await ensureDatabaseReady();
    const now = new Date();

    const [updated] = await db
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

    await invalidateProfileCache(userId);
    return serializeSafeUser(updated);
  },

  /** 原子递增 sessionVersion 并主动 DEL 资料缓存（用于一键下线其他全部设备） */
  async bumpSessionVersion(userId: string): Promise<CachedUserProfile | null> {
    await ensureDatabaseReady();
    const now = new Date();

    const [updated] = await db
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

    await invalidateProfileCache(userId);
    return serializeSafeUser(updated);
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

  /** 更新基本资料：先持久化写库，成功后立即 DEL 缓存避免脏读 */
  async updateProfile(
    userId: string,
    input: UpdateProfileInput
  ): Promise<CachedUserProfile | null> {
    await ensureDatabaseReady();

    const updateFields: {
      displayName: string;
      jobTitle: string;
      department: string;
      timezone: string;
      bio: string;
      updatedAt: Date;
      avatarUrl?: string | null;
    } = {
      displayName: input.displayName,
      jobTitle: input.jobTitle,
      department: input.department,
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

  /** 登录成功原子递增登录次数、更新最近登录时间并主动失效资料缓存 */
  async recordSuccessfulLogin(
    userId: string
  ): Promise<CachedUserProfile | null> {
    await ensureDatabaseReady();
    const now = new Date();

    const [updated] = await db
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

    await invalidateProfileCache(userId);
    return serializeSafeUser(updated);
  },
};
