import { config as loadEnv } from "dotenv";
import { sql } from "drizzle-orm";
import { logger } from "@/server/http/logger";
import { closeDatabase, db, getDbMode } from "./index";

// 独立命令行运行时优先加载 .env.local，其次回退 .env
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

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

/** 在真实 PostgreSQL 19 上执行合成数据批量注入、4 条核心查询 EXPLAIN (ANALYZE, BUFFERS) 与彻底自清理 */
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
  const targetEmail = `bench-${String(targetSeq).padStart(7, "0")}${BENCH_EMAIL_SUFFIX}`;

  logger.info("db/bench", "开始准备 PostgreSQL 19 索引基准测试数据", {
    rows,
    sessionSampleCount,
    auditSampleCount,
  });

  try {
    // 清理可能残留的历史压测数据
    await cleanupBenchData();

    const insertStart = performance.now();

    // 1. 批量注入合成用户（使用 PostgreSQL 19 原生 uuidv7()）
    await db.execute(sql`
      INSERT INTO "users" (
        "id", "email", "password_hash", "display_name",
        "job_title", "department", "bio", "timezone",
        "status", "session_version", "login_count", "created_at", "updated_at"
      )
      SELECT
        uuidv7(),
        'bench-' || lpad(gs::text, 7, '0') || ${BENCH_EMAIL_SUFFIX},
        '$argon2id$v=19$m=19456,t=2,p=1$benchplaceholder$benchplaceholderhash',
        'Bench User ' || gs::text,
        'Platform Engineer',
        'Infrastructure',
        'Synthetic benchmark record',
        'Asia/Shanghai',
        'active',
        1,
        (gs % 25),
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

    // 2. 批量注入多端活跃会话（覆盖大量独立用户以确保索引选择性真实）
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
        NOW() - ((rn % 72) || ' hours')::interval,
        NOW() - ((rn % 60) || ' minutes')::interval,
        NOW() + interval '24 hours',
        CASE WHEN rn % 5 = 0 THEN NOW() - interval '1 hour' ELSE NULL END
      FROM (
        SELECT "id", row_number() OVER () AS rn
        FROM "users"
        WHERE "email" LIKE ${`%${BENCH_EMAIL_SUFFIX}`}
        LIMIT ${sessionSampleCount}::int
      ) AS u
    `);

    // 为目标用户补齐 3 条有效活跃会话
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

    // 3. 批量注入安全审计日志（跨用户分布 + 为目标用户写入 25 条历史记录）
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

    // 刷新统计信息确保优化器使用最新基数估算
    await db.execute(sql.raw(`ANALYZE "users";`));
    await db.execute(sql.raw(`ANALYZE "user_sessions";`));
    await db.execute(sql.raw(`ANALYZE "security_audit_logs";`));

    const insertDurationMs = Number((performance.now() - insertStart).toFixed(1));

    // 4. 对 4 条核心业务查询执行 EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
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
  const rows = parseRowsArg(process.argv.slice(2));
  try {
    await runDatabaseBenchmark(rows);
  } finally {
    await closeDatabase();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("src/server/db/bench.ts");

if (isDirectExecution) {
  main().catch((error) => {
    logger.error("db/bench", "PostgreSQL 19 基准测试执行失败", { error });
    process.exit(1);
  });
}
