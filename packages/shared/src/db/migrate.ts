import path from "node:path";
import { config as loadEnv } from "dotenv";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { findWorkspaceRoot } from "../config/workspace";
import { logger } from "../http/logger";
import {
  closeDatabase,
  db,
  getDbMode,
  withPostgresAdvisoryLock,
} from "./index";

const DUPLICATE_SCHEMA_ERROR_CODES = new Set(["42P07", "42710"]);
/** 多副本 PostgreSQL 并发启动迁移互斥锁固定 ID（account-system migration lock） */
const MIGRATION_ADVISORY_LOCK_ID = 706_431_209;

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) {
    return result as T[];
  }
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    return Array.isArray(rows) ? (rows as T[]) : [];
  }
  return [];
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  if (typeof err.code === "string") {
    return err.code;
  }
  if (typeof err.cause?.code === "string") {
    return err.cause.code;
  }
  return undefined;
}

export interface MigrationRunResult {
  mode: "postgres" | "pglite";
  totalMigrations: number;
  appliedCount: number;
  baselinedCount: number;
}

/**
 * 幂等执行 Drizzle 版本化 SQL 迁移（兼容 PostgreSQL 19 与 PGlite）：
 * - PostgreSQL 模式下自动持有会话级 pg_advisory_lock（finally 释放），防多副本容器并发启动建表竞态
 * - 全新库按版本顺序严格执行 drizzle/*.sql 并记录至 drizzle.__drizzle_migrations
 * - 对已通过 db:push 建表的存量环境，首次迁移安全补齐基线记录不报重复建表错
 */
export async function runDatabaseMigrations(
  migrationsFolder = path.resolve(findWorkspaceRoot(), "drizzle")
): Promise<MigrationRunResult> {
  const mode = getDbMode();
  const migrations = readMigrationFiles({ migrationsFolder });

  return withPostgresAdvisoryLock(MIGRATION_ADVISORY_LOCK_ID, async () => {
    await db.execute(sql.raw(`CREATE SCHEMA IF NOT EXISTS "drizzle";`));
    await db.execute(
      sql.raw(`
        CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
          "id" SERIAL PRIMARY KEY,
          "hash" text NOT NULL,
          "created_at" bigint
        );
      `)
    );

    const existingResult = await db.execute(
      sql.raw(
        `SELECT "hash", "created_at" FROM "drizzle"."__drizzle_migrations" ORDER BY "created_at" DESC;`
      )
    );
    const existingRows = extractRows<{
      hash: string;
      created_at: string | number;
    }>(existingResult);

    const appliedHashes = new Set(existingRows.map((row) => row.hash));
    const lastCreatedAt =
      existingRows.length > 0 ? Number(existingRows[0].created_at) : null;

    // 判断是否为已通过 db:push 或 db:seed 建表但尚无迁移历史记录的存量库（检测全部 6 张业务表）
    let isPreExistingPushedSchema = false;
    if (existingRows.length === 0) {
      const tableCheck = await db.execute(
        sql.raw(
          `SELECT COUNT(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('users', 'user_sessions', 'security_audit_logs', 'admin_users', 'admin_sessions', 'admin_audit_logs');`
        )
      );
      const countRow = extractRows<{ cnt: number | string }>(tableCheck)[0];
      isPreExistingPushedSchema = Number(countRow?.cnt ?? 0) > 0;
    }

    let appliedCount = 0;
    let baselinedCount = 0;

    for (const migration of migrations) {
      if (
        appliedHashes.has(migration.hash) ||
        (lastCreatedAt !== null && migration.folderMillis <= lastCreatedAt)
      ) {
        continue;
      }

      const statements = migration.sql
        .map((stmt) => stmt.trim())
        .filter((stmt) => stmt.length > 0);

      if (isPreExistingPushedSchema) {
        // 存量 db:push/db:seed 环境基线对齐：本轮所有待基线迁移均容忍 42P07/42710，新表或新索引仍正常落盘
        for (const stmt of statements) {
          try {
            await db.execute(sql.raw(stmt));
          } catch (error) {
            const code = getPgErrorCode(error);
            if (!code || !DUPLICATE_SCHEMA_ERROR_CODES.has(code)) {
              throw error;
            }
          }
        }
        await db.execute(
          sql`INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES (${migration.hash}, ${migration.folderMillis});`
        );
        baselinedCount += 1;
        continue;
      }

      // 正常版本迁移：单份迁移的 DDL 与记录写入包裹在事务内保证原子性，避免半完成状态卡死重试
      await db.transaction(async (tx) => {
        for (const stmt of statements) {
          await tx.execute(sql.raw(stmt));
        }
        await tx.execute(
          sql`INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES (${migration.hash}, ${migration.folderMillis});`
        );
      });
      appliedCount += 1;
    }

    return {
      mode,
      totalMigrations: migrations.length,
      appliedCount,
      baselinedCount,
    };
  });
}

async function main(): Promise<void> {
  // 独立命令行运行时按需加载工作区根目录 .env.local，其次回退 .env（避免 import 副作用）
  const workspaceRoot = findWorkspaceRoot();
  loadEnv({ path: path.join(workspaceRoot, ".env.local") });
  loadEnv({ path: path.join(workspaceRoot, ".env") });

  try {
    const result = await runDatabaseMigrations();
    logger.info("db/migrate", "数据库版本化迁移执行完成", {
      mode: result.mode,
      totalMigrations: result.totalMigrations,
      appliedCount: result.appliedCount,
      baselinedCount: result.baselinedCount,
    });
  } finally {
    await closeDatabase();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("db/migrate.ts");

if (isDirectExecution) {
  main().catch((error) => {
    logger.error("db/migrate", "数据库迁移执行失败", { error });
    process.exit(1);
  });
}
