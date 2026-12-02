import { getServerEnv } from "@/server/config/env";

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
