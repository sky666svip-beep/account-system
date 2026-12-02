import { config as loadEnv } from "dotenv";
import { v7 as uuidv7 } from "uuid";
import { hashPassword } from "@/server/auth/password";
import {
  closeDatabase,
  db,
  DEMO_USER_SEED,
  ensureUsersTableExists,
  getDbMode,
} from "./index";
import { users } from "./schema";

// 独立命令行运行时优先加载本地开发环境变量，其次回退到 .env
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

/** 幂等写入或重置默认演示用户（兼容 PostgreSQL 与 PGlite） */
export async function seedDemoUser(): Promise<{
  id: string;
  email: string;
  mode: "postgres" | "pglite";
}> {
  const mode = getDbMode();
  await ensureUsersTableExists();

  const normalizedEmail = DEMO_USER_SEED.email.trim().toLowerCase();
  const passwordHash = await hashPassword(DEMO_USER_SEED.password);
  const now = new Date();

  const [record] = await db
    .insert(users)
    .values({
      id: uuidv7(),
      email: normalizedEmail,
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
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        passwordHash,
        displayName: DEMO_USER_SEED.displayName,
        avatarUrl: DEMO_USER_SEED.avatarUrl,
        jobTitle: DEMO_USER_SEED.jobTitle,
        department: DEMO_USER_SEED.department,
        bio: DEMO_USER_SEED.bio,
        timezone: DEMO_USER_SEED.timezone,
        status: DEMO_USER_SEED.status,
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

async function main(): Promise<void> {
  try {
    const result = await seedDemoUser();
    console.log(
      `[db:seed] 演示账号初始化成功 (${result.mode}) -> ${result.email} (id=${result.id})`
    );
  } finally {
    await closeDatabase();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("src/server/db/seed.ts");

if (isDirectExecution) {
  main().catch((error) => {
    console.error("[db:seed] 执行失败:", error);
    process.exit(1);
  });
}
