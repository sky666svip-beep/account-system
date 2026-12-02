import { config as loadEnv } from "dotenv";
import { and, inArray, isNotNull, lt, or } from "drizzle-orm";
import { getServerEnv } from "@/server/config/env";
import { logger } from "@/server/http/logger";
import { closeDatabase, db, ensureDatabaseReady, getDbMode } from "./index";
import { securityAuditLogs, userSessions } from "./schema";

// 独立命令行运行时优先加载 .env.local，其次回退 .env
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

/** 单批最大删除行数上限，避免 50 万级大表长事务锁表与 WAL 抖动 */
export const MAX_CLEANUP_BATCH_SIZE = 1_000;

export interface CleanupOptions {
  /** 过期或已吊销会话保留天数（默认取环境变量 SESSION_RETENTION_DAYS=30） */
  sessionRetentionDays?: number;
  /** 安全审计日志保留天数（默认取环境变量 AUDIT_LOG_RETENTION_DAYS=180） */
  auditLogRetentionDays?: number;
  /** 单批删除最大条数（1~1000，默认 1000） */
  batchSize?: number;
  /** 可选基准时间（主要用于确定性单元测试） */
  now?: Date;
}

export interface CleanupResult {
  mode: "postgres" | "pglite";
  deletedSessions: number;
  deletedAuditLogs: number;
  sessionBatches: number;
  auditLogBatches: number;
  sessionCutoff: string;
  auditCutoff: string;
}

/**
 * 分批无锁清理过期/已吊销旧会话与超期安全审计日志
 * 每次仅按主键删除最多 batchSize（上限 1000）行，避免大表全表扫描长锁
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
  const batchSize = Math.min(
    MAX_CLEANUP_BATCH_SIZE,
    Math.max(1, Math.floor(options.batchSize ?? MAX_CLEANUP_BATCH_SIZE))
  );

  const now = options.now ?? new Date();
  const sessionCutoff = new Date(
    now.getTime() - sessionRetentionDays * 86_400_000
  );
  const auditCutoff = new Date(
    now.getTime() - auditLogRetentionDays * 86_400_000
  );

  let deletedSessions = 0;
  let sessionBatches = 0;

  while (true) {
    const candidates = await db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(
        or(
          lt(userSessions.expiresAt, sessionCutoff),
          and(
            isNotNull(userSessions.revokedAt),
            lt(userSessions.revokedAt, sessionCutoff)
          )
        )
      )
      .limit(batchSize);

    if (candidates.length === 0) {
      break;
    }

    const ids = candidates.map((row) => row.id);
    const deleted = await db
      .delete(userSessions)
      .where(inArray(userSessions.id, ids))
      .returning({ id: userSessions.id });

    deletedSessions += deleted.length;
    sessionBatches += 1;

    if (candidates.length < batchSize) {
      break;
    }
  }

  let deletedAuditLogs = 0;
  let auditLogBatches = 0;

  while (true) {
    const candidates = await db
      .select({ id: securityAuditLogs.id })
      .from(securityAuditLogs)
      .where(lt(securityAuditLogs.createdAt, auditCutoff))
      .limit(batchSize);

    if (candidates.length === 0) {
      break;
    }

    const ids = candidates.map((row) => row.id);
    const deleted = await db
      .delete(securityAuditLogs)
      .where(inArray(securityAuditLogs.id, ids))
      .returning({ id: securityAuditLogs.id });

    deletedAuditLogs += deleted.length;
    auditLogBatches += 1;

    if (candidates.length < batchSize) {
      break;
    }
  }

  return {
    mode: getDbMode(),
    deletedSessions,
    deletedAuditLogs,
    sessionBatches,
    auditLogBatches,
    sessionCutoff: sessionCutoff.toISOString(),
    auditCutoff: auditCutoff.toISOString(),
  };
}

async function main(): Promise<void> {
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
  process.argv[1].replace(/\\/g, "/").endsWith("src/server/db/cleanup.ts");

if (isDirectExecution) {
  main().catch((error) => {
    logger.error("db/cleanup", "分批清理任务执行失败", { error });
    process.exit(1);
  });
}
