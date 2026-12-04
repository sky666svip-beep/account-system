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
import { hashPassword } from "../auth/password";
import { getServerEnv } from "../config/env";
import { findWorkspaceRoot } from "../config/workspace";
import { logger } from "../http/logger";
import * as schema from "./schema";

export type DbMode = "postgres" | "pglite";
export type AppDatabase = PostgresJsDatabase<typeof schema>;

export interface SeedUserOptions {
  email?: string;
  password?: string;
  displayName?: string;
  avatarUrl?: string | null;
  bio?: string;
  timezone?: string;
  status?: "active" | "disabled";
}

export interface SeedAdminOptions {
  email?: string;
  password?: string;
  displayName?: string;
  role?: schema.AdminUserRecord["role"];
}

/** 默认演示门户账号配置（中性无业务绑定，支持 DEMO_USER_* 环境变量覆盖） */
export const DEMO_USER_SEED = {
  email: "demo@example.com",
  password: "DemoPass123!",
  displayName: "演示用户",
  avatarUrl: null as string | null,
  bio: "默认演示账户，用于验证登录、资料编辑与安全中心完整闭环。",
  timezone: "Asia/Shanghai",
  status: "active" as const,
};

/** 默认初始超级管理员账号配置（支持 ADMIN_INIT_* 环境变量覆盖） */
export const DEMO_ADMIN_SEED = {
  email: "admin@example.com",
  password: "AdminPass123!",
  displayName: "系统超级管理员",
  role: "super_admin" as const,
  status: "active" as const,
};

/** 合并显式参数、DEMO_USER_* 环境变量与默认演示用户配置 */
export function resolveDemoUserSeed(options?: SeedUserOptions) {
  const email = (
    options?.email?.trim() ||
    process.env.DEMO_USER_EMAIL?.trim() ||
    DEMO_USER_SEED.email
  ).toLowerCase();
  const password =
    options?.password?.trim() ||
    process.env.DEMO_USER_PASSWORD?.trim() ||
    DEMO_USER_SEED.password;
  const displayName =
    options?.displayName?.trim() ||
    process.env.DEMO_USER_NAME?.trim() ||
    DEMO_USER_SEED.displayName;

  return {
    email,
    password,
    displayName,
    avatarUrl:
      options?.avatarUrl !== undefined
        ? options.avatarUrl
        : DEMO_USER_SEED.avatarUrl,
    bio: options?.bio !== undefined ? options.bio : DEMO_USER_SEED.bio,
    timezone: options?.timezone?.trim() || DEMO_USER_SEED.timezone,
    status: options?.status ?? DEMO_USER_SEED.status,
  };
}

/** 合并显式参数、ADMIN_INIT_* 环境变量与默认初始超管配置 */
export function resolveInitialAdminSeed(options?: SeedAdminOptions) {
  const email = (
    options?.email?.trim() ||
    process.env.ADMIN_INIT_EMAIL?.trim() ||
    DEMO_ADMIN_SEED.email
  ).toLowerCase();
  const password =
    options?.password?.trim() ||
    process.env.ADMIN_INIT_PASSWORD?.trim() ||
    DEMO_ADMIN_SEED.password;
  const displayName =
    options?.displayName?.trim() ||
    process.env.ADMIN_INIT_NAME?.trim() ||
    DEMO_ADMIN_SEED.displayName;
  const role = options?.role ?? DEMO_ADMIN_SEED.role;

  return {
    email,
    password,
    displayName,
    role,
    status: DEMO_ADMIN_SEED.status,
  };
}

/** 幂等建表与全量索引 DDL（覆盖全部 9 张表与 25 条 B-Tree 索引，与 schema.ts 保持 1:1 一致） */
export const ALL_TABLES_DDL = `
CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY NOT NULL,
  "email" varchar(255) NOT NULL,
  "password_hash" text NOT NULL,
  "display_name" varchar(64) NOT NULL,
  "avatar_url" varchar(512),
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
CREATE INDEX IF NOT EXISTS "users_status_created_idx" ON "users" USING btree ("status", "created_at");
CREATE INDEX IF NOT EXISTS "users_created_at_idx" ON "users" USING btree ("created_at");
CREATE INDEX IF NOT EXISTS "users_last_login_at_idx" ON "users" USING btree ("last_login_at");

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
CREATE INDEX IF NOT EXISTS "user_sessions_active_global_idx" ON "user_sessions" USING btree ("revoked_at", "expires_at");
CREATE INDEX IF NOT EXISTS "user_sessions_expires_at_idx" ON "user_sessions" USING btree ("expires_at");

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
CREATE INDEX IF NOT EXISTS "security_audit_logs_time_idx" ON "security_audit_logs" USING btree ("created_at");
CREATE INDEX IF NOT EXISTS "security_audit_logs_event_time_idx" ON "security_audit_logs" USING btree ("event_type", "created_at");
CREATE INDEX IF NOT EXISTS "security_audit_logs_status_time_idx" ON "security_audit_logs" USING btree ("status", "created_at");

CREATE TABLE IF NOT EXISTS "admin_users" (
  "id" uuid PRIMARY KEY NOT NULL,
  "email" varchar(255) NOT NULL,
  "password_hash" text NOT NULL,
  "display_name" varchar(64) NOT NULL,
  "role" varchar(32) DEFAULT 'admin' NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "session_version" integer DEFAULT 1 NOT NULL,
  "login_count" integer DEFAULT 0 NOT NULL,
  "last_login_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "admin_users_email_uidx" ON "admin_users" USING btree ("email");
CREATE INDEX IF NOT EXISTS "admin_users_role_status_idx" ON "admin_users" USING btree ("role", "status");

CREATE TABLE IF NOT EXISTS "admin_sessions" (
  "id" uuid PRIMARY KEY NOT NULL,
  "admin_id" uuid NOT NULL REFERENCES "admin_users"("id") ON DELETE CASCADE,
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
CREATE INDEX IF NOT EXISTS "admin_sessions_admin_active_idx" ON "admin_sessions" USING btree ("admin_id", "revoked_at", "expires_at");
CREATE INDEX IF NOT EXISTS "admin_sessions_active_global_idx" ON "admin_sessions" USING btree ("revoked_at", "expires_at");
CREATE INDEX IF NOT EXISTS "admin_sessions_expires_at_idx" ON "admin_sessions" USING btree ("expires_at");

CREATE TABLE IF NOT EXISTS "admin_audit_logs" (
  "id" uuid PRIMARY KEY NOT NULL,
  "admin_id" uuid NOT NULL REFERENCES "admin_users"("id") ON DELETE CASCADE,
  "action" varchar(64) NOT NULL,
  "target_type" varchar(32) NOT NULL,
  "target_id" varchar(64) DEFAULT '' NOT NULL,
  "status" varchar(16) NOT NULL,
  "ip_address" varchar(64) DEFAULT '' NOT NULL,
  "device_label" varchar(128) DEFAULT '' NOT NULL,
  "detail" varchar(512) DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "admin_audit_logs_time_idx" ON "admin_audit_logs" USING btree ("created_at");
CREATE INDEX IF NOT EXISTS "admin_audit_logs_admin_time_idx" ON "admin_audit_logs" USING btree ("admin_id", "created_at");
CREATE INDEX IF NOT EXISTS "admin_audit_logs_action_time_idx" ON "admin_audit_logs" USING btree ("action", "created_at");

CREATE TABLE IF NOT EXISTS "user_identities" (
  "id" uuid PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "provider" varchar(32) NOT NULL,
  "provider_account_id" varchar(255) NOT NULL,
  "provider_email" varchar(255),
  "email_verified" boolean DEFAULT false NOT NULL,
  "display_name" varchar(128) DEFAULT '' NOT NULL,
  "avatar_url" varchar(512),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "user_identities_provider_account_uidx" ON "user_identities" USING btree ("provider", "provider_account_id");
CREATE INDEX IF NOT EXISTS "user_identities_user_idx" ON "user_identities" USING btree ("user_id");

CREATE TABLE IF NOT EXISTS "webhook_endpoints" (
  "id" uuid PRIMARY KEY NOT NULL,
  "name" varchar(100) NOT NULL,
  "url" varchar(512) NOT NULL,
  "secret_encrypted" text NOT NULL,
  "secret_prefix" varchar(24) NOT NULL,
  "events" text NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "description" varchar(256) DEFAULT '' NOT NULL,
  "timeout_ms" integer DEFAULT 5000 NOT NULL,
  "max_retries" integer DEFAULT 5 NOT NULL,
  "created_by" uuid REFERENCES "admin_users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "webhook_endpoints_status_idx" ON "webhook_endpoints" USING btree ("status", "created_at");

CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
  "id" uuid PRIMARY KEY NOT NULL,
  "endpoint_id" uuid NOT NULL REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE,
  "event_id" uuid NOT NULL,
  "event_type" varchar(64) NOT NULL,
  "payload" text NOT NULL,
  "status" varchar(16) DEFAULT 'pending' NOT NULL,
  "attempt_count" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 6 NOT NULL,
  "next_attempt_at" timestamp with time zone,
  "last_http_status" integer,
  "last_error" varchar(512) DEFAULT '' NOT NULL,
  "last_duration_ms" integer,
  "delivered_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "webhook_deliveries_endpoint_time_idx" ON "webhook_deliveries" USING btree ("endpoint_id", "created_at");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_retry_queue_idx" ON "webhook_deliveries" USING btree ("status", "next_attempt_at");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_created_at_idx" ON "webhook_deliveries" USING btree ("created_at");
`;

const POSTGRES_GIN_INDEXES_DDL = `
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS "users_email_trgm_idx" ON "users" USING gin ("email" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "users_display_name_trgm_idx" ON "users" USING gin ("display_name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "security_audit_logs_ip_trgm_idx" ON "security_audit_logs" USING gin ("ip_address" gin_trgm_ops);
`;

/** 识别 PostgreSQL / PGlite 唯一约束冲突错误（SQLSTATE 23505） */
export function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  return err.code === "23505" || err.cause?.code === "23505";
}

/** 转义 SQL LIKE / ILIKE 模式中的通配符（\、%、_），防止搜索词触发通配符注入 */
export function escapeLikePattern(keyword: string): string {
  return keyword.replace(/[\\%_]/g, "\\$&");
}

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

function resolvePgliteDataDir(rawTarget: string): string {
  if (path.isAbsolute(rawTarget)) {
    return path.resolve(rawTarget);
  }
  // 相对路径统一以含 pnpm-workspace.yaml 的 Monorepo 根目录为基准，确保 portal 与 admin 共享同一份本地库
  return path.resolve(findWorkspaceRoot(), rawTarget);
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
      const dataDir = resolvePgliteDataDir(rawTarget);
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
      "不支持的 DATABASE_URL 协议：仅支持 postgresql://、postgres:// 或 pglite://"
    );
  }

  const env = getServerEnv();
  const postgresClient = postgres(url, {
    max: env.DB_POOL_MAX,
    idle_timeout: 20,
    connect_timeout: 10,
    // 接入 PgBouncer 事务级连接池时设置 DB_PREPARE=false 禁用服务端预编译语句
    prepare: env.DB_PREPARE,
    // 限制单条 SQL 最大执行时长（默认 15000ms，防止慢查询耗尽连接池；设为 0 可关闭）
    ...(env.DB_STATEMENT_TIMEOUT_MS > 0
      ? { connection: { statement_timeout: env.DB_STATEMENT_TIMEOUT_MS } }
      : {}),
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
  await runtime.pgliteClient.exec(ALL_TABLES_DDL);

  // 本地 PGlite 模式自动幂等写入默认演示门户用户与初始超级管理员（支持 DEMO_USER_* 与 ADMIN_INIT_* 覆盖）
  const demoUser = resolveDemoUserSeed();
  const initialAdmin = resolveInitialAdminSeed();
  const [userPasswordHash, adminPasswordHash] = await Promise.all([
    hashPassword(demoUser.password),
    hashPassword(initialAdmin.password),
  ]);

  await Promise.all([
    runtime.db
      .insert(schema.users)
      .values({
        id: uuidv7(),
        email: demoUser.email,
        passwordHash: userPasswordHash,
        displayName: demoUser.displayName,
        avatarUrl: demoUser.avatarUrl,
        bio: demoUser.bio,
        timezone: demoUser.timezone,
        status: demoUser.status,
        sessionVersion: 1,
        loginCount: 0,
      })
      .onConflictDoNothing({ target: schema.users.email }),
    runtime.db
      .insert(schema.adminUsers)
      .values({
        id: uuidv7(),
        email: initialAdmin.email,
        passwordHash: adminPasswordHash,
        displayName: initialAdmin.displayName,
        role: initialAdmin.role,
        status: initialAdmin.status,
        sessionVersion: 1,
        loginCount: 0,
      })
      .onConflictDoNothing({ target: schema.adminUsers.email }),
  ]);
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

/** 在 PGlite 或 PostgreSQL 上执行全量 9 表与索引幂等建表（供独立种子脚本使用） */
export async function ensureAllTablesExist(): Promise<void> {
  const runtime = getRuntime();
  if (runtime.mode === "pglite" && runtime.pgliteClient) {
    await runtime.pgliteClient.waitReady;
    await runtime.pgliteClient.exec(ALL_TABLES_DDL);
    return;
  }

  if (runtime.postgresClient) {
    await runtime.postgresClient.unsafe(ALL_TABLES_DDL);
    try {
      await runtime.postgresClient.unsafe(POSTGRES_GIN_INDEXES_DDL);
    } catch (error) {
      logger.warn(
        "db/index",
        "跳过 PostgreSQL pg_trgm GIN 索引初始化（可能缺少扩展创建权限）",
        { error }
      );
    }
  }
}

/**
 * 在 PostgreSQL 模式下通过独立单连接获取会话级 pg_advisory_lock 保护并发关键路径（如多副本启动迁移）
 * - 独立 max=1 连接避免与主连接池争抢或 DB_POOL_MAX=1 时自锁，且 lock/unlock 严格落在同一后端会话
 * - PGlite 嵌入式单进程模式下直接透传执行
 */
export async function withPostgresAdvisoryLock<T>(
  lockId: number,
  task: () => Promise<T>
): Promise<T> {
  const runtime = getRuntime();
  if (runtime.mode !== "postgres") {
    return task();
  }

  const lockClient = postgres(runtime.url, {
    max: 1,
    idle_timeout: 5,
    connect_timeout: 10,
    prepare: false,
    onnotice: () => {},
  });

  let lockAcquired = false;
  try {
    await lockClient`SELECT pg_advisory_lock(${lockId})`;
    lockAcquired = true;
    return await task();
  } finally {
    if (lockAcquired) {
      await lockClient`SELECT pg_advisory_unlock(${lockId})`.catch(() => {});
    }
    await lockClient.end({ timeout: 5 }).catch(() => {});
  }
}

function isDatabaseSchemaReadyResult(result: unknown): boolean {
  const rows = Array.isArray(result)
    ? result
    : result && typeof result === "object" && "rows" in result
      ? ((result as { rows?: unknown[] }).rows ?? [])
      : [];
  const firstRow = rows[0] as { ready?: unknown } | undefined;
  return firstRow?.ready === true || firstRow?.ready === "t";
}

/** 检测数据库连通性及核心业务表就绪状态，供 /api/health 与 /api/ready 探针调用 */
export async function checkDbHealth(): Promise<boolean> {
  try {
    await ensureDatabaseReady();
    const result = await db.execute(
      sql`SELECT (
        to_regclass('public.users') IS NOT NULL AND
        to_regclass('public.user_sessions') IS NOT NULL AND
        to_regclass('public.admin_users') IS NOT NULL AND
        to_regclass('public.admin_sessions') IS NOT NULL
      ) AS ready`
    );
    return isDatabaseSchemaReadyResult(result);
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

export { findWorkspaceRoot };
