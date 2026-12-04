import path from "node:path";
import { config as loadEnv } from "dotenv";
import { sql } from "drizzle-orm";
import { findWorkspaceRoot } from "../config/workspace";
import { logger } from "../http/logger";
import { closeDatabase, db, getDbMode } from "./index";

const DEFAULT_BENCH_ROWS = 10_000;
const MIN_BENCH_ROWS = 100;
const MAX_BENCH_ROWS = 500_000;
const BENCH_EMAIL_SUFFIX = "@bench.invalid";

interface ExplainPlanNode {
  "Node Type": string;
  "Index Name"?: string;
  "Relation Name"?: string;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: ExplainPlanNode[];
}

interface ExplainRoot {
  Plan: ExplainPlanNode;
  "Planning Time"?: number;
  "Execution Time"?: number;
}

export interface BenchQuerySummary {
  name: string;
  expectedIndex: string;
  usedIndexScan: boolean;
  scanNodes: string[];
  matchedIndexes: string[];
  executionTimeMs: number;
  sharedHitBlocks: number;
  sharedReadBlocks: number;
}

function parseRowsArg(argv: string[]): number {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--rows=")) {
      const parsed = Number.parseInt(arg.slice("--rows=".length), 10);
      if (Number.isFinite(parsed)) {
        return Math.min(MAX_BENCH_ROWS, Math.max(MIN_BENCH_ROWS, parsed));
      }
    }
    if (arg === "--rows" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(parsed)) {
        return Math.min(MAX_BENCH_ROWS, Math.max(MIN_BENCH_ROWS, parsed));
      }
    }
  }
  return DEFAULT_BENCH_ROWS;
}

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

function collectPlanMetrics(
  node: ExplainPlanNode,
  acc: {
    scanNodes: string[];
    matchedIndexes: string[];
    sharedHitBlocks: number;
    sharedReadBlocks: number;
  }
): void {
  if (node["Node Type"].includes("Scan")) {
    acc.scanNodes.push(node["Node Type"]);
  }
  if (node["Index Name"]) {
    acc.matchedIndexes.push(node["Index Name"]);
  }
  if (typeof node["Shared Hit Blocks"] === "number") {
    acc.sharedHitBlocks += node["Shared Hit Blocks"];
  }
  if (typeof node["Shared Read Blocks"] === "number") {
    acc.sharedReadBlocks += node["Shared Read Blocks"];
  }
  if (Array.isArray(node.Plans)) {
    for (const child of node.Plans) {
      collectPlanMetrics(child, acc);
    }
  }
}

async function runExplainQuery(
  name: string,
  expectedIndex: string,
  querySql: ReturnType<typeof sql>
): Promise<BenchQuerySummary> {
  const explainResult = await db.execute(
    sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${querySql}`
  );
  const firstRow = extractRows<Record<string, unknown>>(explainResult)[0];
  const rawPlan = firstRow?.["QUERY PLAN"];
  const parsedList = (
    typeof rawPlan === "string" ? JSON.parse(rawPlan) : rawPlan
  ) as ExplainRoot[];
  const root = parsedList[0];

  const metrics = {
    scanNodes: [] as string[],
    matchedIndexes: [] as string[],
    sharedHitBlocks: 0,
    sharedReadBlocks: 0,
  };
  collectPlanMetrics(root.Plan, metrics);

  const uniqueIndexes = [...new Set(metrics.matchedIndexes)];
  const usedIndexScan = metrics.scanNodes.some((nodeType) =>
    nodeType.includes("Index")
  );

  return {
    name,
    expectedIndex,
    usedIndexScan,
    scanNodes: metrics.scanNodes,
    matchedIndexes: uniqueIndexes,
    executionTimeMs: Number((root["Execution Time"] ?? 0).toFixed(3)),
    sharedHitBlocks: metrics.sharedHitBlocks,
    sharedReadBlocks: metrics.sharedReadBlocks,
  };
}

async function cleanupBenchData(): Promise<number> {
  await db.execute(
    sql`DELETE FROM "users" WHERE "email" LIKE ${`%${BENCH_EMAIL_SUFFIX}`}`
  );
  const check = await db.execute(
    sql`SELECT COUNT(*)::int AS cnt FROM "users" WHERE "email" LIKE ${`%${BENCH_EMAIL_SUFFIX}`}`
  );
  const row = extractRows<{ cnt: number | string }>(check)[0];
  return Number(row?.cnt ?? 0);
}

/** 在真实 PostgreSQL 19 上执行合成数据批量注入、核心门户/后台/清理查询 EXPLAIN (ANALYZE, BUFFERS) 与彻底自清理 */
export async function runDatabaseBenchmark(rows: number): Promise<void> {
  const mode = getDbMode();
  if (mode !== "postgres") {
    logger.warn(
      "db/bench",
      "当前为 PGlite 嵌入式模式，索引与缓冲池基准脚本仅支持真实 PostgreSQL 19（postgresql://...），已跳过执行",
      { mode }
    );
    return;
  }

  const sessionSampleCount = Math.min(rows, 20_000);
  const auditSampleCount = Math.min(rows * 2, 40_000);
  const targetSeq = Math.max(1, Math.floor(rows / 2));
  const formatSeq = (seq: number) =>
    seq <= 9_999 ? String(seq).padStart(4, "0") : String(seq);
  const targetEmail = `bench-${formatSeq(targetSeq)}${BENCH_EMAIL_SUFFIX}`;

  logger.info("db/bench", "开始准备 PostgreSQL 19 索引基准测试数据", {
    rows,
    sessionSampleCount,
    auditSampleCount,
  });

  try {
    await cleanupBenchData();

    const insertStart = performance.now();

    await db.execute(sql`
      INSERT INTO "users" (
        "id", "email", "password_hash", "display_name",
        "bio", "timezone",
        "status", "session_version", "login_count", "last_login_at", "created_at", "updated_at"
      )
      SELECT
        uuidv7(),
        'bench-' || CASE WHEN gs <= 9999 THEN lpad(gs::text, 4, '0') ELSE gs::text END || ${BENCH_EMAIL_SUFFIX},
        '$argon2id$v=19$m=19456,t=2,p=1$benchplaceholder$benchplaceholderhash',
        '压测用户 ' || CASE WHEN gs <= 9999 THEN lpad(gs::text, 4, '0') ELSE gs::text END,
        'Synthetic benchmark record',
        'Asia/Shanghai',
        CASE WHEN gs % 20 = 0 THEN 'disabled' ELSE 'active' END,
        1,
        (gs % 25),
        CASE WHEN gs % 5 = 0 THEN NULL ELSE NOW() - ((gs % 60) || ' days')::interval END,
        NOW() - ((gs % 365) || ' days')::interval,
        NOW()
      FROM generate_series(1, ${rows}::int) AS gs
    `);

    const targetRows = extractRows<{ id: string }>(
      await db.execute(
        sql`SELECT "id" FROM "users" WHERE "email" = ${targetEmail} LIMIT 1`
      )
    );
    const targetUserId = targetRows[0]?.id;
    if (!targetUserId) {
      throw new Error("未找到基准测试目标用户记录");
    }

    await db.execute(sql`
      INSERT INTO "user_sessions" (
        "id", "user_id", "session_version", "ip_address",
        "user_agent", "device_label", "device_type",
        "created_at", "last_active_at", "expires_at", "revoked_at"
      )
      SELECT
        uuidv7(),
        u."id",
        1,
        '10.200.' || ((rn / 250) % 255)::text || '.' || ((rn % 250) + 1)::text,
        'Mozilla/5.0 Chrome/134.0',
        'Chrome · Windows',
        'desktop',
        NOW() - ((rn % 720) || ' hours')::interval,
        NOW() - ((rn % 360) || ' minutes')::interval,
        -- 模拟 30 天留存的真实分布：约 5% 当前活跃、约 5% 超 30 天待清理，其余 90% 为近 30 天内已过期/已吊销历史会话
        CASE
          WHEN rn % 20 = 0 THEN NOW() + interval '24 hours'
          WHEN rn % 20 = 1 THEN NOW() - interval '45 days'
          ELSE NOW() - (((rn % 25) + 1) || ' days')::interval
        END,
        CASE
          WHEN rn % 20 = 0 THEN NULL
          WHEN rn % 20 = 1 THEN NULL
          WHEN rn % 4 = 0 THEN NOW() - (((rn % 20) + 1) || ' days')::interval
          ELSE NULL
        END
      FROM (
        SELECT "id", row_number() OVER () AS rn
        FROM "users"
        WHERE "email" LIKE ${`%${BENCH_EMAIL_SUFFIX}`}
        LIMIT ${sessionSampleCount}::int
      ) AS u
    `);

    await db.execute(sql`
      INSERT INTO "user_sessions" (
        "id", "user_id", "session_version", "ip_address",
        "user_agent", "device_label", "device_type",
        "created_at", "last_active_at", "expires_at", "revoked_at"
      )
      SELECT
        uuidv7(),
        ${targetUserId}::uuid,
        1,
        '10.201.0.' || gs::text,
        'Mozilla/5.0 Safari/18.2',
        'Safari · macOS',
        'desktop',
        NOW() - (gs || ' hours')::interval,
        NOW() - (gs || ' minutes')::interval,
        NOW() + interval '24 hours',
        NULL
      FROM generate_series(1, 3) AS gs
    `);

    await db.execute(sql`
      INSERT INTO "security_audit_logs" (
        "id", "user_id", "event_type", "status",
        "ip_address", "device_label", "detail", "created_at"
      )
      SELECT
        uuidv7(),
        u."id",
        CASE (u.rn % 4)
          WHEN 0 THEN 'login_success'
          WHEN 1 THEN 'profile_updated'
          WHEN 2 THEN 'logout'
          ELSE 'login_failed'
        END,
        CASE WHEN u.rn % 4 = 3 THEN 'failure' ELSE 'success' END,
        '10.202.0.' || ((u.rn % 250) + 1)::text,
        'Chrome · Windows',
        'Benchmark audit event',
        NOW() - ((u.rn % 1440) || ' minutes')::interval
      FROM (
        SELECT "id", row_number() OVER () AS rn
        FROM "users"
        CROSS JOIN generate_series(1, 2) AS rep
        WHERE "email" LIKE ${`%${BENCH_EMAIL_SUFFIX}`}
        LIMIT ${auditSampleCount}::int
      ) AS u
    `);

    await db.execute(sql`
      INSERT INTO "security_audit_logs" (
        "id", "user_id", "event_type", "status",
        "ip_address", "device_label", "detail", "created_at"
      )
      SELECT
        uuidv7(),
        ${targetUserId}::uuid,
        'login_success',
        'success',
        '10.203.0.10',
        'Chrome · Windows',
        'Target user benchmark log #' || gs::text,
        NOW() - (gs || ' minutes')::interval
      FROM generate_series(1, 25) AS gs
    `);

    // PG GIN 索引默认开启 fastupdate，批量注入后先刷空 pending list 再 ANALYZE，防止优化器退化为 Seq Scan
    for (const ginIndex of [
      "users_email_trgm_idx",
      "users_display_name_trgm_idx",
    ] as const) {
      await db.execute(
        sql`SELECT gin_clean_pending_list(idx) FROM (SELECT to_regclass(${ginIndex}) AS idx) AS t WHERE idx IS NOT NULL`
      );
    }

    await db.execute(sql.raw(`ANALYZE "users";`));
    await db.execute(sql.raw(`ANALYZE "user_sessions";`));
    await db.execute(sql.raw(`ANALYZE "security_audit_logs";`));

    const insertDurationMs = Number((performance.now() - insertStart).toFixed(1));

    const results: BenchQuerySummary[] = [
      await runExplainQuery(
        "邮箱登录唯一点查",
        "users_email_uidx",
        sql`SELECT "id", "email", "password_hash", "status", "session_version" FROM "users" WHERE "email" = ${targetEmail} LIMIT 1`
      ),
      await runExplainQuery(
        "主键资料点查",
        "users_pkey",
        sql`SELECT "id", "email", "display_name", "timezone", "status", "session_version", "login_count" FROM "users" WHERE "id" = ${targetUserId}::uuid LIMIT 1`
      ),
      await runExplainQuery(
        "用户活跃会话列表",
        "user_sessions_user_active_idx",
        sql`SELECT "id", "device_label", "ip_address", "last_active_at", "expires_at" FROM "user_sessions" WHERE "user_id" = ${targetUserId}::uuid AND "revoked_at" IS NULL AND "expires_at" > NOW() ORDER BY "last_active_at" DESC`
      ),
      await runExplainQuery(
        "安全审计日志倒序分页",
        "security_audit_logs_user_time_idx",
        sql`SELECT "id", "event_type", "status", "ip_address", "device_label", "detail", "created_at" FROM "security_audit_logs" WHERE "user_id" = ${targetUserId}::uuid ORDER BY "created_at" DESC LIMIT 15 OFFSET 0`
      ),
      // 0002 / 0003 新增后台运营与分批清理索引验证
      await runExplainQuery(
        "后台按状态筛选用户倒序分页",
        "users_status_created_idx",
        sql`SELECT "id", "email", "status", "created_at" FROM "users" WHERE "status" = 'disabled' ORDER BY "created_at" DESC LIMIT 20 OFFSET 0`
      ),
      await runExplainQuery(
        "后台用户按创建时间倒序分页",
        "users_created_at_idx",
        sql`SELECT "id", "email", "created_at" FROM "users" ORDER BY "created_at" DESC LIMIT 20 OFFSET 0`
      ),
      await runExplainQuery(
        "后台用户按最近登录时间倒序分页",
        "users_last_login_at_idx",
        sql`SELECT "id", "email", "last_login_at" FROM "users" WHERE "last_login_at" IS NOT NULL ORDER BY "last_login_at" DESC LIMIT 20 OFFSET 0`
      ),
      await runExplainQuery(
        "后台全局活跃用户会话统计",
        "user_sessions_active_global_idx",
        sql`SELECT COUNT(*)::int FROM "user_sessions" WHERE "revoked_at" IS NULL AND "expires_at" > NOW()`
      ),
      await runExplainQuery(
        "清理脚本过期用户会话分批扫描",
        "user_sessions_expires_at_idx",
        sql`SELECT "id" FROM "user_sessions" WHERE "expires_at" < NOW() - interval '30 days' LIMIT 1000`
      ),
      await runExplainQuery(
        "后台全站安全审计日志倒序分页",
        "security_audit_logs_time_idx",
        sql`SELECT "id", "event_type", "status", "created_at" FROM "security_audit_logs" ORDER BY "created_at" DESC LIMIT 20 OFFSET 0`
      ),
      await runExplainQuery(
        "后台按事件类型筛选安全审计日志",
        "security_audit_logs_event_time_idx",
        sql`SELECT "id", "event_type", "created_at" FROM "security_audit_logs" WHERE "event_type" = 'login_failed' ORDER BY "created_at" DESC LIMIT 20 OFFSET 0`
      ),
      await runExplainQuery(
        "后台近期失败安全告警倒序检索",
        "security_audit_logs_status_time_idx",
        sql`SELECT "id", "user_id", "event_type", "created_at" FROM "security_audit_logs" WHERE "status" = 'failure' ORDER BY "created_at" DESC LIMIT 10`
      ),
      // 0005 新增 pg_trgm GIN 模糊搜索索引验证
      await runExplainQuery(
        "后台用户邮箱 pg_trgm GIN 模糊检索",
        "users_email_trgm_idx",
        sql`SELECT "id", "email", "display_name" FROM "users" WHERE "email" ILIKE '%bench-0042%' LIMIT 20`
      ),
      await runExplainQuery(
        "后台用户昵称 pg_trgm GIN 模糊检索",
        "users_display_name_trgm_idx",
        sql`SELECT "id", "email", "display_name" FROM "users" WHERE "display_name" ILIKE '%用户 0042%' LIMIT 20`
      ),
    ];

    logger.info("db/bench", "PostgreSQL 19 核心索引压测完成", {
      rows,
      insertDurationMs,
      queries: results,
    });

    const missedIndexQueries = results.filter((item) => !item.usedIndexScan);
    if (rows >= 1_000 && missedIndexQueries.length > 0) {
      throw new Error(
        `检测到未命中索引的核心查询：${missedIndexQueries.map((q) => q.name).join("、")}`
      );
    }
  } finally {
    const remaining = await cleanupBenchData();
    await db.execute(sql.raw(`ANALYZE "users";`));
    await db.execute(sql.raw(`ANALYZE "user_sessions";`));
    await db.execute(sql.raw(`ANALYZE "security_audit_logs";`));

    logger.info("db/bench", "已彻底清理合成基准测试数据", {
      remainingBenchUsers: remaining,
    });

    if (remaining !== 0) {
      throw new Error(`基准测试清理失败，仍残留 ${remaining} 条合成用户`);
    }
  }
}

async function main(): Promise<void> {
  // 独立命令行运行时按需加载工作区根目录 .env.local，其次回退 .env（避免 import 副作用）
  const workspaceRoot = findWorkspaceRoot();
  loadEnv({ path: path.join(workspaceRoot, ".env.local") });
  loadEnv({ path: path.join(workspaceRoot, ".env") });

  const rows = parseRowsArg(process.argv.slice(2));
  try {
    await runDatabaseBenchmark(rows);
  } finally {
    await closeDatabase();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("db/bench.ts");

if (isDirectExecution) {
  main().catch((error) => {
    logger.error("db/bench", "PostgreSQL 19 基准测试执行失败", { error });
    process.exit(1);
  });
}
