import { mkdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import {
  drizzle as drizzlePglite,
  type PgliteDatabase,
} from "drizzle-orm/pglite";
import {
  drizzle as drizzlePostgres,
  type PostgresJsDatabase,
} from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import { hashPassword } from "@/server/auth/password";
import { getServerEnv } from "@/server/config/env";
import * as schema from "./schema";

export type DbMode = "postgres" | "pglite";
export type AppDatabase = PostgresJsDatabase<typeof schema>;

/** 默认演示账号基础配置（供 PGlite 首次自举与 seed.ts 复用） */
export const DEMO_USER_SEED = {
  email: "demo@portal.io",
  password: "DemoPass123!",
  displayName: "林致远",
  avatarUrl: null as string | null,
  jobTitle: "平台架构师",
  department: "核心基础设施部",
  bio: "专注于高并发账户基础设施、分布式缓存架构与企业级 SaaS 平台工程。",
  timezone: "Asia/Shanghai",
  status: "active" as const,
};

/** 幂等建表与索引 DDL（含 users、user_sessions、security_audit_logs），与 schema.ts 保持 1:1 一致 */
export const USERS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY NOT NULL,
  "email" varchar(255) NOT NULL,
  "password_hash" text NOT NULL,
  "display_name" varchar(64) NOT NULL,
  "avatar_url" varchar(512),
  "job_title" varchar(64) DEFAULT '' NOT NULL,
  "department" varchar(64) DEFAULT '' NOT NULL,
  "bio" varchar(280) DEFAULT '' NOT NULL,
  "timezone" varchar(64) DEFAULT 'Asia/Shanghai' NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "session_version" integer DEFAULT 1 NOT NULL,
  "login_count" integer DEFAULT 0 NOT NULL,
  "last_login_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_uidx" ON "users" USING btree ("email");

CREATE TABLE IF NOT EXISTS "user_sessions" (
  "id" uuid PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "session_version" integer NOT NULL,
  "ip_address" varchar(64) NOT NULL,
  "user_agent" varchar(512) DEFAULT '' NOT NULL,
  "device_label" varchar(128) NOT NULL,
  "device_type" varchar(16) DEFAULT 'unknown' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone
);
CREATE INDEX IF NOT EXISTS "user_sessions_user_active_idx" ON "user_sessions" USING btree ("user_id", "revoked_at", "expires_at");

CREATE TABLE IF NOT EXISTS "security_audit_logs" (
  "id" uuid PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "event_type" varchar(32) NOT NULL,
  "status" varchar(16) NOT NULL,
  "ip_address" varchar(64) DEFAULT '' NOT NULL,
  "device_label" varchar(128) DEFAULT '' NOT NULL,
  "detail" varchar(256) DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "security_audit_logs_user_time_idx" ON "security_audit_logs" USING btree ("user_id", "created_at");
`;

interface DbRuntimeState {
  url: string;
  mode: DbMode;
  db: AppDatabase;
  pgliteClient?: PGlite;
  postgresClient?: ReturnType<typeof postgres>;
  readyPromise?: Promise<void>;
}

interface DbGlobalHolder {
  __portalDbRuntime?: DbRuntimeState;
}

const globalHolder = globalThis as unknown as DbGlobalHolder;

function resolveDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL?.trim();
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === "test") {
    return "pglite://memory";
  }
  return "pglite://.data/pglite";
}

/** 获取当前数据库运行模式（postgres 或 pglite） */
export function getDbMode(): DbMode {
  const url = resolveDatabaseUrl();
  return url.startsWith("pglite://") ? "pglite" : "postgres";
}

function createRuntime(url: string): DbRuntimeState {
  if (url.startsWith("pglite://")) {
    const rawTarget = url.slice("pglite://".length).trim();
    const isMemory =
      !rawTarget || rawTarget === "memory" || rawTarget === ":memory:";

    let pgliteClient: PGlite;
    if (isMemory) {
      pgliteClient = new PGlite();
    } else {
      const dataDir = path.resolve(process.cwd(), rawTarget);
      mkdirSync(dataDir, { recursive: true });
      pgliteClient = new PGlite(dataDir);
    }

    const pgliteDb: PgliteDatabase<typeof schema> = drizzlePglite(
      pgliteClient,
      { schema }
    );
    return {
      url,
      mode: "pglite",
      // PgliteDatabase 与 PostgresJsDatabase 共享 PgDatabase 全部查询 API
      db: pgliteDb as unknown as AppDatabase,
      pgliteClient,
    };
  }

  if (!url.startsWith("postgres://") && !url.startsWith("postgresql://")) {
    throw new Error(
      `不支持的 DATABASE_URL 协议：仅支持 postgresql://、postgres:// 或 pglite://`
    );
  }

  const env = getServerEnv();
  const postgresClient = postgres(url, {
    max: env.DB_POOL_MAX,
    idle_timeout: 20,
    connect_timeout: 10,
    // 接入 PgBouncer 事务级连接池时设置 DB_PREPARE=false 禁用服务端预编译语句
    prepare: env.DB_PREPARE,
    onnotice: () => {},
  });

  return {
    url,
    mode: "postgres",
    db: drizzlePostgres(postgresClient, { schema }),
    postgresClient,
  };
}

function getRuntime(): DbRuntimeState {
  const targetUrl = resolveDatabaseUrl();
  const existing = globalHolder.__portalDbRuntime;

  if (existing && existing.url === targetUrl) {
    return existing;
  }

  const created = createRuntime(targetUrl);
  globalHolder.__portalDbRuntime = created;
  return created;
}

/**
 * 统一 Drizzle 数据库实例（惰性代理单例）
 * 仅在首次实际访问时建立连接，避免 Next.js 构建阶段多 Worker 抢占 PGlite 目录锁
 */
export const db: AppDatabase = new Proxy({} as AppDatabase, {
  get(_target, prop) {
    const instance = getRuntime().db;
    const value = Reflect.get(instance, prop, instance);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

async function bootstrapPglite(runtime: DbRuntimeState): Promise<void> {
  if (!runtime.pgliteClient) {
    return;
  }

  await runtime.pgliteClient.waitReady;
  await runtime.pgliteClient.exec(USERS_TABLE_DDL);

  // 本地 PGlite 模式自动幂等写入默认演示账号，保证开箱即跑且不覆盖已修改资料
  const passwordHash = await hashPassword(DEMO_USER_SEED.password);
  await runtime.db
    .insert(schema.users)
    .values({
      id: uuidv7(),
      email: DEMO_USER_SEED.email,
      passwordHash,
      displayName: DEMO_USER_SEED.displayName,
      avatarUrl: DEMO_USER_SEED.avatarUrl,
      jobTitle: DEMO_USER_SEED.jobTitle,
      department: DEMO_USER_SEED.department,
      bio: DEMO_USER_SEED.bio,
      timezone: DEMO_USER_SEED.timezone,
      status: DEMO_USER_SEED.status,
      sessionVersion: 1,
      loginCount: 0,
    })
    .onConflictDoNothing({ target: schema.users.email });
}

/** 确保数据库结构与基础运行环境就绪（并发调用共享同一个初始化 Promise） */
export async function ensureDatabaseReady(): Promise<void> {
  const runtime = getRuntime();
  if (runtime.mode !== "pglite") {
    return;
  }

  if (!runtime.readyPromise) {
    runtime.readyPromise = bootstrapPglite(runtime).catch((error) => {
      runtime.readyPromise = undefined;
      throw error;
    });
  }

  await runtime.readyPromise;
}

/** 在 PGlite 或 PostgreSQL 上执行幂等建表（供独立种子脚本使用） */
export async function ensureUsersTableExists(): Promise<void> {
  const runtime = getRuntime();
  if (runtime.mode === "pglite" && runtime.pgliteClient) {
    await runtime.pgliteClient.waitReady;
    await runtime.pgliteClient.exec(USERS_TABLE_DDL);
    return;
  }

  if (runtime.postgresClient) {
    await runtime.postgresClient.unsafe(USERS_TABLE_DDL);
  }
}

/** 检测数据库连通性，供 /api/health 探针调用 */
export async function checkDbHealth(): Promise<boolean> {
  try {
    await ensureDatabaseReady();
    await db.execute(sql`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}

/** 优雅关闭底层连接（供独立脚本退出或测试清理调用） */
export async function closeDatabase(): Promise<void> {
  const runtime = globalHolder.__portalDbRuntime;
  if (!runtime) {
    return;
  }

  globalHolder.__portalDbRuntime = undefined;

  if (runtime.pgliteClient) {
    await runtime.pgliteClient.close();
  }
  if (runtime.postgresClient) {
    await runtime.postgresClient.end({ timeout: 5 });
  }
}
