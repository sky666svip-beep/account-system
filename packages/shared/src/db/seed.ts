import path from "node:path";
import { config as loadEnv } from "dotenv";
import { v7 as uuidv7 } from "uuid";
import { hashPassword } from "../auth/password";
import { findWorkspaceRoot } from "../config/workspace";
import type { AdminRole } from "../types";
import {
  closeDatabase,
  db,
  DEMO_ADMIN_SEED,
  DEMO_USER_SEED,
  ensureAllTablesExist,
  getDbMode,
  resolveDemoUserSeed,
  resolveInitialAdminSeed,
  type SeedAdminOptions,
  type SeedUserOptions,
} from "./index";
import { adminUsers, users } from "./schema";

export type { SeedAdminOptions, SeedUserOptions };

const SEED_PLACEHOLDER_PATTERNS = [
  "replace-with",
  "change-me",
  "change_me",
  "dev-local",
  "dev-fallback",
] as const;

function assertSafeProductionSeedPassword(params: {
  explicitPassword?: string;
  envPassword?: string;
  defaultPassword: string;
  envKey: string;
}): void {
  if (process.env.NODE_ENV !== "production") {
    return;
  }

  const raw = params.explicitPassword?.trim() || params.envPassword?.trim() || "";
  if (!raw) {
    throw new Error(
      `生产环境执行种子初始化必须显式配置 ${params.envKey}，严禁写入内置默认口令`
    );
  }

  const lower = raw.toLowerCase();
  const hasPlaceholder = SEED_PLACEHOLDER_PATTERNS.some((pattern) =>
    lower.includes(pattern)
  );
  const meetsComplexity =
    raw.length >= 8 &&
    /[A-Z]/.test(raw) &&
    /[a-z]/.test(raw) &&
    /\d/.test(raw);

  if (raw === params.defaultPassword || hasPlaceholder || !meetsComplexity) {
    throw new Error(
      `生产环境严禁使用默认、占位或弱种子口令（${params.envKey} 须至少 8 位且包含大小写字母与数字）`
    );
  }
}

/**
 * 幂等写入或重置默认演示用户（兼容 PostgreSQL 与 PGlite）
 * 支持显式参数与 DEMO_USER_EMAIL / DEMO_USER_PASSWORD / DEMO_USER_NAME 环境变量覆盖
 */
export async function seedDemoUser(options?: SeedUserOptions): Promise<{
  id: string;
  email: string;
  mode: "postgres" | "pglite";
}> {
  assertSafeProductionSeedPassword({
    explicitPassword: options?.password,
    envPassword: process.env.DEMO_USER_PASSWORD,
    defaultPassword: DEMO_USER_SEED.password,
    envKey: "DEMO_USER_PASSWORD",
  });

  const mode = getDbMode();
  await ensureAllTablesExist();

  const resolved = resolveDemoUserSeed(options);
  const passwordHash = await hashPassword(resolved.password);
  const now = new Date();

  const [record] = await db
    .insert(users)
    .values({
      id: uuidv7(),
      email: resolved.email,
      passwordHash,
      displayName: resolved.displayName,
      avatarUrl: resolved.avatarUrl,
      bio: resolved.bio,
      timezone: resolved.timezone,
      status: resolved.status,
      sessionVersion: 1,
      loginCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        passwordHash,
        displayName: resolved.displayName,
        avatarUrl: resolved.avatarUrl,
        bio: resolved.bio,
        timezone: resolved.timezone,
        status: resolved.status,
        updatedAt: now,
      },
    })
    .returning({ id: users.id, email: users.email });

  return {
    id: record.id,
    email: record.email,
    mode,
  };
}

/**
 * 幂等写入或重置初始超级管理员账号（支持 ADMIN_INIT_EMAIL / ADMIN_INIT_PASSWORD / ADMIN_INIT_NAME 覆盖）
 */
export async function seedInitialAdmin(
  options?: SeedAdminOptions
): Promise<{
  id: string;
  email: string;
  role: AdminRole;
  mode: "postgres" | "pglite";
}> {
  assertSafeProductionSeedPassword({
    explicitPassword: options?.password,
    envPassword: process.env.ADMIN_INIT_PASSWORD,
    defaultPassword: DEMO_ADMIN_SEED.password,
    envKey: "ADMIN_INIT_PASSWORD",
  });

  const mode = getDbMode();
  await ensureAllTablesExist();

  const resolved = resolveInitialAdminSeed(options);
  const passwordHash = await hashPassword(resolved.password);
  const now = new Date();

  const [record] = await db
    .insert(adminUsers)
    .values({
      id: uuidv7(),
      email: resolved.email,
      passwordHash,
      displayName: resolved.displayName,
      role: resolved.role,
      status: resolved.status,
      sessionVersion: 1,
      loginCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: adminUsers.email,
      set: {
        passwordHash,
        displayName: resolved.displayName,
        role: resolved.role,
        status: resolved.status,
        updatedAt: now,
      },
    })
    .returning({
      id: adminUsers.id,
      email: adminUsers.email,
      role: adminUsers.role,
    });

  return {
    id: record.id,
    email: record.email,
    role: record.role,
    mode,
  };
}

async function main(): Promise<void> {
  // 独立命令行运行时按需加载工作区根目录 .env.local，其次回退 .env（避免 import 副作用）
  const workspaceRoot = findWorkspaceRoot();
  loadEnv({ path: path.join(workspaceRoot, ".env.local") });
  loadEnv({ path: path.join(workspaceRoot, ".env") });

  const args = new Set(process.argv.slice(2));
  const adminOnly = args.has("--admin-only");

  try {
    if (!adminOnly) {
      const userResult = await seedDemoUser();
      console.log(
        `[db:seed] 演示用户初始化成功 (${userResult.mode}) -> ${userResult.email} (id=${userResult.id})`
      );
    }

    const adminResult = await seedInitialAdmin();
    console.log(
      `[db:seed] 超级管理员初始化成功 (${adminResult.mode}) -> ${adminResult.email} (role=${adminResult.role}, id=${adminResult.id})`
    );
  } finally {
    await closeDatabase();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("db/seed.ts");

if (isDirectExecution) {
  main().catch((error) => {
    console.error("[db:seed] 执行失败:", error);
    process.exit(1);
  });
}
