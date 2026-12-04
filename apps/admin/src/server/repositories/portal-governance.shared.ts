import {
  buildPortalProfileCacheKey,
  cacheClient,
} from "@account-system/shared/cache";
import { users } from "@account-system/shared/db/schema";
import type {
  AccountProfile,
  AccountStatus,
  AdminUserListItem,
} from "@account-system/shared/types";
import { calculateProfileCompleteness } from "@account-system/shared/utils";
import type { AdminSecurityLogQueryInput } from "@account-system/shared/validations";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SAFE_PORTAL_USER_COLUMNS = {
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

export type SafeUserRow = {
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

export interface RevokedPortalSessionWithUserMeta
  extends RevokedPortalSessionMeta {
  userId: string;
}

export type GlobalSecurityLogFilter = Pick<
  AdminSecurityLogQueryInput,
  "search" | "userId" | "category" | "eventType" | "status"
>;

export type PortalUserWithVersion = AccountProfile & { sessionVersion: number };

export function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

export function computeRemainingSeconds(expiresAt: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1_000));
}

export function toPortalUserWithVersion(
  row: SafeUserRow
): PortalUserWithVersion {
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

export function toUserListItem(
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

/** 跨端缓存联动核心：后台变更 C 端用户后立即删除门户用户资料缓存 */
export async function invalidatePortalProfileCache(
  userId: string
): Promise<void> {
  await cacheClient.del(buildPortalProfileCacheKey(userId));
}
