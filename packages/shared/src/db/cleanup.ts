import path from "node:path";
import { config as loadEnv } from "dotenv";
import { and, inArray, isNotNull, lt } from "drizzle-orm";
import { getServerEnv } from "../config/env";
import { findWorkspaceRoot } from "../config/workspace";
import { logger } from "../http/logger";
import { closeDatabase, db, ensureDatabaseReady, getDbMode } from "./index";
import {
  adminAuditLogs,
  adminSessions,
  securityAuditLogs,
  userSessions,
  webhookDeliveries,
} from "./schema";

/** 单批最大删除行数上限，避免 50 万级大表长事务锁表与 WAL 抖动 */
export const MAX_CLEANUP_BATCH_SIZE = 1_000;

export interface CleanupOptions {
  /** 过期或已吊销会话保留天数（门户与管理员会话共用，默认取环境变量 SESSION_RETENTION_DAYS=30） */
  sessionRetentionDays?: number;
  /** 用户安全审计日志保留天数（默认取环境变量 AUDIT_LOG_RETENTION_DAYS=180） */
  auditLogRetentionDays?: number;
  /** 管理员操作审计日志保留天数（默认取环境变量 ADMIN_AUDIT_LOG_RETENTION_DAYS=365） */
  adminAuditLogRetentionDays?: number;
  /** 终态 Webhook 投递记录保留天数（默认取环境变量 WEBHOOK_DELIVERY_RETENTION_DAYS=30） */
  webhookDeliveryRetentionDays?: number;
  /** 单批删除最大条数（1~1000，默认 1000） */
  batchSize?: number;
  /** 单张表最大清理批次数上限（未传则不限制；HTTP 手动触发建议显式指定上限以防超时） */
  maxBatches?: number;
  /** 可选基准时间（主要用于确定性单元测试） */
  now?: Date;
}

export interface CleanupResult {
  mode: "postgres" | "pglite";
  deletedSessions: number;
  deletedAuditLogs: number;
  deletedAdminSessions: number;
  deletedAdminAuditLogs: number;
  deletedWebhookDeliveries: number;
  sessionBatches: number;
  auditLogBatches: number;
  adminSessionBatches: number;
  adminAuditLogBatches: number;
  webhookDeliveryBatches: number;
  /** 本次执行是否命中 maxBatches 上限且仍有待清理残留 */
  truncated: boolean;
  sessionCutoff: string;
  auditCutoff: string;
  adminAuditCutoff: string;
  webhookDeliveryCutoff: string;
}

interface BatchDeleteStats {
  deleted: number;
  batches: number;
  reachedLimit: boolean;
}

async function deleteIdsInBatches(
  selectIds: (limit: number) => Promise<string[]>,
  deleteByIds: (ids: string[]) => Promise<number>,
  batchSize: number,
  maxBatches?: number
): Promise<BatchDeleteStats> {
  let deleted = 0;
  let batches = 0;

  while (maxBatches === undefined || batches < maxBatches) {
    const ids = await selectIds(batchSize);
    if (ids.length === 0) {
      return { deleted, batches, reachedLimit: false };
    }

    deleted += await deleteByIds(ids);
    batches += 1;

    if (ids.length < batchSize) {
      return { deleted, batches, reachedLimit: false };
    }
  }

  // 已达到单次批次上限时探测 1 条确认是否存在残留
  const remaining = await selectIds(1);
  return { deleted, batches, reachedLimit: remaining.length > 0 };
}

/** 顺序执行两个索引友好的分批删除阶段（拆解 OR 以稳定命中 expires_at 与 revoked_at 独立索引） */
async function deleteSessionPhasesInBatches(
  selectExpiredIds: (limit: number) => Promise<string[]>,
  selectRevokedIds: (limit: number) => Promise<string[]>,
  deleteByIds: (ids: string[]) => Promise<number>,
  batchSize: number,
  maxBatches?: number
): Promise<BatchDeleteStats> {
  const expiredStats = await deleteIdsInBatches(
    selectExpiredIds,
    deleteByIds,
    batchSize,
    maxBatches
  );

  const remainingBatches =
    maxBatches === undefined
      ? undefined
      : Math.max(0, maxBatches - expiredStats.batches);

  if (remainingBatches === 0) {
    const hasRevokedRemaining =
      expiredStats.reachedLimit || (await selectRevokedIds(1)).length > 0;
    return {
      deleted: expiredStats.deleted,
      batches: expiredStats.batches,
      reachedLimit: hasRevokedRemaining,
    };
  }

  const revokedStats = await deleteIdsInBatches(
    selectRevokedIds,
    deleteByIds,
    batchSize,
    remainingBatches
  );

  return {
    deleted: expiredStats.deleted + revokedStats.deleted,
    batches: expiredStats.batches + revokedStats.batches,
    reachedLimit: expiredStats.reachedLimit || revokedStats.reachedLimit,
  };
}

/**
 * 分批无锁清理过期/已吊销旧会话（用户 + 管理员）与超期审计日志（安全审计 + 管理员操作审计）
 * - 每次仅按主键删除最多 batchSize（上限 1000）行，避免大表全表扫描长锁
 * - 会话清理拆解为先按 expires_at、再按 revoked_at 两阶段顺序删除，确保 50 万级数据稳定命中 B-Tree 索引
 */
export async function cleanupExpiredRecords(
  options: CleanupOptions = {}
): Promise<CleanupResult> {
  await ensureDatabaseReady();

  const env = getServerEnv();
  const sessionRetentionDays = Math.max(
    1,
    Math.floor(options.sessionRetentionDays ?? env.SESSION_RETENTION_DAYS)
  );
  const auditLogRetentionDays = Math.max(
    1,
    Math.floor(options.auditLogRetentionDays ?? env.AUDIT_LOG_RETENTION_DAYS)
  );
  const adminAuditLogRetentionDays = Math.max(
    1,
    Math.floor(
      options.adminAuditLogRetentionDays ?? env.ADMIN_AUDIT_LOG_RETENTION_DAYS
    )
  );
  const webhookDeliveryRetentionDays = Math.max(
    1,
    Math.floor(
      options.webhookDeliveryRetentionDays ??
        env.WEBHOOK_DELIVERY_RETENTION_DAYS
    )
  );
  const batchSize = Math.min(
    MAX_CLEANUP_BATCH_SIZE,
    Math.max(1, Math.floor(options.batchSize ?? MAX_CLEANUP_BATCH_SIZE))
  );
  const maxBatches =
    options.maxBatches !== undefined
      ? Math.max(1, Math.floor(options.maxBatches))
      : undefined;

  const now = options.now ?? new Date();
  const sessionCutoff = new Date(
    now.getTime() - sessionRetentionDays * 86_400_000
  );
  const auditCutoff = new Date(
    now.getTime() - auditLogRetentionDays * 86_400_000
  );
  const adminAuditCutoff = new Date(
    now.getTime() - adminAuditLogRetentionDays * 86_400_000
  );
  const webhookDeliveryCutoff = new Date(
    now.getTime() - webhookDeliveryRetentionDays * 86_400_000
  );

  // 1. 清理门户过期/已吊销旧会话（先命中 user_sessions_expires_at_idx，再命中 user_sessions_active_global_idx）
  const userSessionStats = await deleteSessionPhasesInBatches(
    async (limit) => {
      const rows = await db
        .select({ id: userSessions.id })
        .from(userSessions)
        .where(lt(userSessions.expiresAt, sessionCutoff))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async (limit) => {
      const rows = await db
        .select({ id: userSessions.id })
        .from(userSessions)
        .where(
          and(
            isNotNull(userSessions.revokedAt),
            lt(userSessions.revokedAt, sessionCutoff)
          )
        )
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async (ids) => {
      const deleted = await db
        .delete(userSessions)
        .where(inArray(userSessions.id, ids))
        .returning({ id: userSessions.id });
      return deleted.length;
    },
    batchSize,
    maxBatches
  );

  // 2. 清理超期用户安全审计日志
  const userAuditStats = await deleteIdsInBatches(
    async (limit) => {
      const rows = await db
        .select({ id: securityAuditLogs.id })
        .from(securityAuditLogs)
        .where(lt(securityAuditLogs.createdAt, auditCutoff))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async (ids) => {
      const deleted = await db
        .delete(securityAuditLogs)
        .where(inArray(securityAuditLogs.id, ids))
        .returning({ id: securityAuditLogs.id });
      return deleted.length;
    },
    batchSize,
    maxBatches
  );

  // 3. 清理过期/已吊销管理员会话（先命中 admin_sessions_expires_at_idx，再命中 admin_sessions_active_global_idx）
  const adminSessionStats = await deleteSessionPhasesInBatches(
    async (limit) => {
      const rows = await db
        .select({ id: adminSessions.id })
        .from(adminSessions)
        .where(lt(adminSessions.expiresAt, sessionCutoff))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async (limit) => {
      const rows = await db
        .select({ id: adminSessions.id })
        .from(adminSessions)
        .where(
          and(
            isNotNull(adminSessions.revokedAt),
            lt(adminSessions.revokedAt, sessionCutoff)
          )
        )
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async (ids) => {
      const deleted = await db
        .delete(adminSessions)
        .where(inArray(adminSessions.id, ids))
        .returning({ id: adminSessions.id });
      return deleted.length;
    },
    batchSize,
    maxBatches
  );

  // 4. 清理超期管理员操作审计日志
  const adminAuditStats = await deleteIdsInBatches(
    async (limit) => {
      const rows = await db
        .select({ id: adminAuditLogs.id })
        .from(adminAuditLogs)
        .where(lt(adminAuditLogs.createdAt, adminAuditCutoff))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async (ids) => {
      const deleted = await db
        .delete(adminAuditLogs)
        .where(inArray(adminAuditLogs.id, ids))
        .returning({ id: adminAuditLogs.id });
      return deleted.length;
    },
    batchSize,
    maxBatches
  );

  // 5. 清理超期终态 Webhook 投递日志（仅清理 delivered / dead_letter，保留 pending / retrying 待重试队列）
  const webhookDeliveryStats = await deleteIdsInBatches(
    async (limit) => {
      const rows = await db
        .select({ id: webhookDeliveries.id })
        .from(webhookDeliveries)
        .where(
          and(
            inArray(webhookDeliveries.status, ["delivered", "dead_letter"]),
            lt(webhookDeliveries.createdAt, webhookDeliveryCutoff)
          )
        )
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async (ids) => {
      const deleted = await db
        .delete(webhookDeliveries)
        .where(inArray(webhookDeliveries.id, ids))
        .returning({ id: webhookDeliveries.id });
      return deleted.length;
    },
    batchSize,
    maxBatches
  );

  return {
    mode: getDbMode(),
    deletedSessions: userSessionStats.deleted,
    deletedAuditLogs: userAuditStats.deleted,
    deletedAdminSessions: adminSessionStats.deleted,
    deletedAdminAuditLogs: adminAuditStats.deleted,
    deletedWebhookDeliveries: webhookDeliveryStats.deleted,
    sessionBatches: userSessionStats.batches,
    auditLogBatches: userAuditStats.batches,
    adminSessionBatches: adminSessionStats.batches,
    adminAuditLogBatches: adminAuditStats.batches,
    webhookDeliveryBatches: webhookDeliveryStats.batches,
    truncated:
      userSessionStats.reachedLimit ||
      userAuditStats.reachedLimit ||
      adminSessionStats.reachedLimit ||
      adminAuditStats.reachedLimit ||
      webhookDeliveryStats.reachedLimit,
    sessionCutoff: sessionCutoff.toISOString(),
    auditCutoff: auditCutoff.toISOString(),
    adminAuditCutoff: adminAuditCutoff.toISOString(),
    webhookDeliveryCutoff: webhookDeliveryCutoff.toISOString(),
  };
}

async function main(): Promise<void> {
  // 独立命令行运行时按需加载工作区根目录 .env.local，其次回退 .env（避免 import 副作用）
  const workspaceRoot = findWorkspaceRoot();
  loadEnv({ path: path.join(workspaceRoot, ".env.local") });
  loadEnv({ path: path.join(workspaceRoot, ".env") });

  try {
    const result = await cleanupExpiredRecords();
    logger.info("db/cleanup", "过期会话与历史审计日志分批清理完成", {
      ...result,
    });
  } finally {
    await closeDatabase();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  /((?:db\/cleanup\.ts)|(?:db-cleanup\.m?js))$/.test(
    process.argv[1].replace(/\\/g, "/")
  );

if (isDirectExecution) {
  main().catch((error) => {
    logger.error("db/cleanup", "分批清理任务执行失败", { error });
    process.exit(1);
  });
}
