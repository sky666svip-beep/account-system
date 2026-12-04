import {
  acquireLock,
  buildAdminCacheKey,
  cacheClient,
  releaseLock,
} from "@account-system/shared/cache";
import {
  getServerEnv,
  runProductionPreflight,
} from "@account-system/shared/config";
import {
  cleanupExpiredRecords,
  type CleanupResult,
} from "@account-system/shared/db/cleanup";
import {
  logger,
  probeSystemHealth,
} from "@account-system/shared/http";
import type {
  AdminAuditLogListResult,
  AdminDashboardOverview,
  AdminGlobalSecurityLogListResult,
  AdminSystemStatus,
  AdminTableStats,
} from "@account-system/shared/types";
import type {
  AdminAuditLogQueryInput,
  AdminCleanupTriggerInput,
  AdminSecurityLogQueryInput,
} from "@account-system/shared/validations";
import { adminAuditRepository } from "@/server/repositories/admin-audit.repository";
import { portalAuditQueryRepository } from "@/server/repositories/portal-audit-query.repository";
import { portalOverviewQueryRepository } from "@/server/repositories/portal-overview-query.repository";
import type {
  AdminClientContext,
  AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";
import { AdminServiceError } from "@/server/services/admin-error";

/** 概览与表统计短缓存 TTL（秒），防止 50 万级规模高频刷新打满数据库 */
export const ADMIN_STATS_CACHE_TTL_SECONDS = 20;
/** HTTP 手动清理默认单表最大批次数上限（20 批 × 1000 条 = 2 万条/表），防范 HTTP 504 超时 */
export const DEFAULT_HTTP_CLEANUP_MAX_BATCHES = 20;
/** 清理互斥锁有效期（秒） */
const CLEANUP_LOCK_TTL_SECONDS = 120;

export function getOverviewCacheKey(): string {
  return buildAdminCacheKey("overview");
}

export function getTableStatsCacheKey(): string {
  return buildAdminCacheKey("table_stats");
}

export function getCleanupLockCacheKey(): string {
  return buildAdminCacheKey("lock", "cleanup");
}

/** 管理员写操作完成后按需清理概览与表统计短缓存（容错非阻断） */
export async function invalidateAdminStatsCache(): Promise<void> {
  const results = await Promise.allSettled([
    cacheClient.del(getOverviewCacheKey()),
    cacheClient.del(getTableStatsCacheKey()),
  ]);

  for (const item of results) {
    if (item.status === "rejected") {
      logger.warn(
        "overview-system.service",
        "清理后台统计短缓存失败（已降级忽略）",
        { error: item.reason }
      );
    }
  }
}

async function readJsonShortCache<T>(key: string): Promise<T | null> {
  try {
    const raw = await cacheClient.get(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch (error) {
    logger.warn(
      "overview-system.service",
      "读取后台统计短缓存失败（已降级回源数据库）",
      { error, key }
    );
    return null;
  }
}

async function writeJsonShortCache(
  key: string,
  value: unknown,
  ttlSeconds: number
): Promise<void> {
  try {
    await cacheClient.set(key, JSON.stringify(value), ttlSeconds);
  } catch (error) {
    logger.warn(
      "overview-system.service",
      "写入后台统计短缓存失败（已降级忽略）",
      { error, key }
    );
  }
}

/** 聚合后台运营概览指标、近 14 日注册趋势、近期告警与近期管理员操作（含 20s Redis 短缓存） */
export async function getAdminDashboardOverview(): Promise<AdminDashboardOverview> {
  const cacheKey = getOverviewCacheKey();
  const cached = await readJsonShortCache<AdminDashboardOverview>(cacheKey);
  if (cached) {
    return cached;
  }

  const [metrics, recentAdminActions] = await Promise.all([
    portalOverviewQueryRepository.getOverviewMetrics(),
    adminAuditRepository.listRecentAdminAuditLogs(10),
  ]);

  const overview: AdminDashboardOverview = {
    ...metrics,
    recentAdminActions,
  };

  await writeJsonShortCache(cacheKey, overview, ADMIN_STATS_CACHE_TTL_SECONDS);
  return overview;
}

/** 分页查询全站用户安全审计日志 */
export async function listGlobalSecurityAuditLogs(
  query: AdminSecurityLogQueryInput
): Promise<AdminGlobalSecurityLogListResult> {
  return portalAuditQueryRepository.listGlobalSecurityAuditLogs(query);
}

/** 分页查询管理员操作审计日志 */
export async function listAdminAuditLogs(
  query: AdminAuditLogQueryInput
): Promise<AdminAuditLogListResult> {
  return adminAuditRepository.listAuditLogs(query);
}

async function getCachedTableStats(): Promise<AdminTableStats> {
  const cacheKey = getTableStatsCacheKey();
  const cached = await readJsonShortCache<AdminTableStats>(cacheKey);
  if (cached) {
    return cached;
  }

  const stats = await portalOverviewQueryRepository.getTableStats();
  await writeJsonShortCache(cacheKey, stats, ADMIN_STATS_CACHE_TTL_SECONDS);
  return stats;
}

/** 获取后台系统监控总览（实时健康探针 + 20s 短缓存 6 表统计 + 生产安全基线预检 + 脱敏运行参数） */
export async function getAdminSystemStatus(): Promise<AdminSystemStatus> {
  const [healthResult, tables] = await Promise.all([
    probeSystemHealth(),
    getCachedTableStats(),
  ]);

  const preflightReport = runProductionPreflight(process.env, {
    requireAdminSecret: true,
    requireUserSecret: false,
  });
  const env = getServerEnv();

  return {
    health: healthResult.payload,
    tables,
    preflight: {
      ok: preflightReport.ok,
      isProduction: preflightReport.isProduction,
      errorCount: preflightReport.errors.length,
      warningCount: preflightReport.warnings.length,
      errors: preflightReport.errors,
      warnings: preflightReport.warnings,
      checkedAt: preflightReport.checkedAt,
    },
    runtime: {
      nodeVersion: process.version,
      nodeEnv: process.env.NODE_ENV ?? "development",
      uptimeSeconds: Math.floor(process.uptime()),
      cacheKeyPrefix: env.CACHE_KEY_PREFIX,
      sessionRetentionDays: env.SESSION_RETENTION_DAYS,
      auditLogRetentionDays: env.AUDIT_LOG_RETENTION_DAYS,
      adminAuditLogRetentionDays: env.ADMIN_AUDIT_LOG_RETENTION_DAYS,
      webhookDeliveryRetentionDays: env.WEBHOOK_DELIVERY_RETENTION_DAYS,
      metricsEnabled: Boolean(env.METRICS_BEARER_TOKEN),
    },
  };
}

/**
 * 手动触发过期会话与超期审计日志分批清理（仅 super_admin）：
 * - 默认限制单表 maxBatches = 20 防范 HTTP 超时
 * - 通过轻量缓存互斥锁（buildAdminCacheKey("lock", "cleanup")）防止并发重入，冲突返回 409 CLEANUP_IN_PROGRESS
 */
export async function triggerAdminSystemCleanup(params: {
  operator: AuthenticatedAdmin;
  input: AdminCleanupTriggerInput;
  context?: AdminClientContext;
}): Promise<{ result: CleanupResult; message: string }> {
  const lockKey = getCleanupLockCacheKey();
  let lockToken: string | null = null;
  let lockDegraded = false;
  try {
    lockToken = await acquireLock(lockKey, CLEANUP_LOCK_TTL_SECONDS);
  } catch (error) {
    lockDegraded = true;
    logger.warn(
      "overview-system.service",
      "获取清理互斥锁异常，已降级允许本次清理执行",
      { error, lockKey }
    );
  }

  if (!lockDegraded && !lockToken) {
    throw new AdminServiceError(
      409,
      "CLEANUP_IN_PROGRESS",
      "已有历史数据清理任务正在执行，请稍后再试"
    );
  }

  const maxBatches =
    params.input.maxBatches ?? DEFAULT_HTTP_CLEANUP_MAX_BATCHES;

  let result: CleanupResult;
  try {
    result = await cleanupExpiredRecords({
      ...params.input,
      maxBatches,
    });
  } finally {
    if (lockToken) {
      await releaseLock(lockKey, lockToken).catch((error) => {
        logger.warn("overview-system.service", "释放清理互斥锁失败（已忽略）", {
          error,
          lockKey,
        });
      });
    }
  }

  await invalidateAdminStatsCache();

  const totalDeleted =
    result.deletedSessions +
    result.deletedAuditLogs +
    result.deletedAdminSessions +
    result.deletedAdminAuditLogs +
    result.deletedWebhookDeliveries;

  const truncatedHint = result.truncated
    ? `（已达单次批次上限 ${maxBatches} 批，仍有待清理残留可再次触发）`
    : "";

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "system_cleanup_triggered",
    targetType: "system",
    targetId: "maintenance",
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `手动触发分批清理完成：用户会话 ${result.deletedSessions} 条，安全日志 ${result.deletedAuditLogs} 条，管理员会话 ${result.deletedAdminSessions} 条，管理日志 ${result.deletedAdminAuditLogs} 条，Webhook 投递 ${result.deletedWebhookDeliveries} 条${truncatedHint}`,
  });

  return {
    result,
    message:
      totalDeleted > 0
        ? `历史数据分批清理完成，共清理 ${totalDeleted} 条过期记录${truncatedHint}`
        : "扫描完成，当前暂无超期需要清理的历史记录",
  };
}
