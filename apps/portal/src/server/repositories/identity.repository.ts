import { and, asc, count, eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import {
  userIdentities,
  type UserIdentityRecord,
} from "@account-system/shared/db/schema";
import type {
  OAuthProvider,
  UserIdentityItem,
} from "@account-system/shared/types";
import type { PortalDbExecutor } from "@/server/repositories/user.repository";

export interface CreateUserIdentityInput {
  userId: string;
  provider: OAuthProvider;
  providerAccountId: string;
  providerEmail: string | null;
  emailVerified: boolean;
  displayName: string;
  avatarUrl: string | null;
}

export interface UpdateUserIdentityProfileInput {
  providerEmail: string | null;
  emailVerified: boolean;
  displayName: string;
  avatarUrl: string | null;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/** 将数据库记录转换为对外安全的外部身份契约 */
export function toUserIdentityItem(
  record: UserIdentityRecord
): UserIdentityItem {
  return {
    id: record.id,
    provider: record.provider,
    providerAccountId: record.providerAccountId,
    providerEmail: record.providerEmail,
    emailVerified: record.emailVerified,
    displayName: record.displayName,
    avatarUrl: record.avatarUrl,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * 第三方 OAuth 2.0 / OIDC 外部身份数据访问层
 * 依赖唯一索引 (provider, provider_account_id) 与索引 (user_id)
 */
export const identityRepository = {
  /** 按提供商与外部账号唯一标识精准定位关联记录 */
  async findByProviderAccount(
    provider: OAuthProvider,
    providerAccountId: string,
    executor: PortalDbExecutor = db
  ): Promise<UserIdentityRecord | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const [row] = await executor
      .select()
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.provider, provider),
          eq(userIdentities.providerAccountId, providerAccountId)
        )
      )
      .limit(1);
    return row ?? null;
  },

  /** 查询指定本地用户已绑定的全部外部身份（按绑定时间升序） */
  async listByUserId(
    userId: string,
    executor: PortalDbExecutor = db
  ): Promise<UserIdentityRecord[]> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    return executor
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.userId, userId))
      .orderBy(asc(userIdentities.createdAt), asc(userIdentities.id));
  },

  /** 统计指定用户当前已绑定的外部身份数量 */
  async countByUserId(
    userId: string,
    executor: PortalDbExecutor = db
  ): Promise<number> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const [row] = await executor
      .select({ total: count() })
      .from(userIdentities)
      .where(eq(userIdentities.userId, userId));
    return Number(row?.total ?? 0);
  },

  /** 创建外部身份关联记录（支持事务执行器） */
  async createIdentity(
    input: CreateUserIdentityInput,
    executor: PortalDbExecutor = db
  ): Promise<UserIdentityRecord> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const now = new Date();
    const [created] = await executor
      .insert(userIdentities)
      .values({
        id: uuidv7(),
        userId: input.userId,
        provider: truncate(input.provider.trim().toLowerCase(), 32),
        providerAccountId: truncate(input.providerAccountId.trim(), 255),
        providerEmail: input.providerEmail
          ? truncate(input.providerEmail.trim().toLowerCase(), 255)
          : null,
        emailVerified: input.emailVerified,
        displayName: truncate(input.displayName.trim(), 128),
        avatarUrl: input.avatarUrl
          ? truncate(input.avatarUrl.trim(), 512)
          : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return created;
  },

  /** 同步刷新已有外部身份的最新邮箱与展示信息 */
  async updateIdentityProfile(
    identityId: string,
    input: UpdateUserIdentityProfileInput,
    executor: PortalDbExecutor = db
  ): Promise<UserIdentityRecord | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const [updated] = await executor
      .update(userIdentities)
      .set({
        providerEmail: input.providerEmail
          ? truncate(input.providerEmail.trim().toLowerCase(), 255)
          : null,
        emailVerified: input.emailVerified,
        displayName: truncate(input.displayName.trim(), 128),
        avatarUrl: input.avatarUrl
          ? truncate(input.avatarUrl.trim(), 512)
          : null,
        updatedAt: new Date(),
      })
      .where(eq(userIdentities.id, identityId))
      .returning();
    return updated ?? null;
  },

  /** 按归属用户原子删除单条外部身份绑定（防止越权删除） */
  async deleteByIdForUser(
    userId: string,
    identityId: string,
    executor: PortalDbExecutor = db
  ): Promise<UserIdentityRecord | null> {
    if (executor === db) {
      await ensureDatabaseReady();
    }
    const [deleted] = await executor
      .delete(userIdentities)
      .where(
        and(
          eq(userIdentities.id, identityId),
          eq(userIdentities.userId, userId)
        )
      )
      .returning();
    return deleted ?? null;
  },
};
