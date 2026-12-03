import { getServerEnv } from "../config/env";

/** 获取当前项目的缓存键命名空间前缀（默认 acct，多项目共享 Redis 时按项目隔离） */
export function getCacheKeyPrefix(): string {
  return getServerEnv().CACHE_KEY_PREFIX;
}

/**
 * 构建带项目命名空间前缀的缓存 Key（如 buildCacheKey("profile", userId) -> "acct:profile:{userId}"）
 * 确保多下游项目共用同一 Redis 实例时零 Key 冲突
 */
export function buildCacheKey(...segments: string[]): string {
  const prefix = getCacheKeyPrefix();
  const normalizedSegments = segments
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  return [prefix, ...normalizedSegments].join(":");
}

/** 门户用户资料缓存键（默认 acct:profile:{userId}） */
export function buildPortalProfileCacheKey(userId: string): string {
  return buildCacheKey("profile", userId);
}

/** 门户已吊销会话黑名单键（默认 acct:revoked:{jti}） */
export function buildPortalRevokedTokenKey(jti: string): string {
  return buildCacheKey("revoked", jti);
}

/** 门户会话活跃时间写削峰键（默认 acct:sess:touch:{jti}） */
export function buildPortalSessionTouchKey(jti: string): string {
  return buildCacheKey("sess", "touch", jti);
}

/** 管理后台专属命名空间缓存键（默认 acct:admin:...） */
export function buildAdminCacheKey(...segments: string[]): string {
  return buildCacheKey("admin", ...segments);
}

/** 管理员已吊销会话黑名单键（默认 acct:admin:revoked:{jti}） */
export function buildAdminRevokedTokenKey(jti: string): string {
  return buildAdminCacheKey("revoked", jti);
}

/** 管理员会话活跃时间写削峰键（默认 acct:admin:sess:touch:{jti}） */
export function buildAdminSessionTouchKey(jti: string): string {
  return buildAdminCacheKey("sess", "touch", jti);
}
