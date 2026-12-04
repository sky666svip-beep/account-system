import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  checkDbHealth,
  closeDatabase,
  db,
  DEMO_ADMIN_SEED,
  ensureAllTablesExist,
  ensureDatabaseReady,
  findWorkspaceRoot,
} from "../src/db";
import { cleanupExpiredRecords } from "../src/db/cleanup";
import { runDatabaseMigrations } from "../src/db/migrate";
import {
  adminAuditLogs,
  adminSessions,
  adminUsers,
  securityAuditLogs,
  userSessions,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "../src/db/schema";
import { seedDemoUser, seedInitialAdmin } from "../src/db/seed";

process.env.DATABASE_URL = "pglite://memory";
process.env.REDIS_URL = "memory";

function extractCount(result: unknown): number {
  if (Array.isArray(result)) {
    return Number((result[0] as { cnt?: number | string } | undefined)?.cnt ?? 0);
  }
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: Array<{ cnt?: number | string }> }).rows;
    return Number(rows?.[0]?.cnt ?? 0);
  }
  return 0;
}

beforeEach(async () => {
  await closeDatabase();
});

afterAll(async () => {
  await closeDatabase();
});

describe("@account-system/shared 数据库迁移、存量基线容错与两阶段分批清理", () => {
  it("全新库应幂等执行全部 0000~0005 版本化迁移（含 9 张核心表与 PGlite 优雅跳过 pg_trgm）", async () => {
    expect(findWorkspaceRoot().replace(/\\/g, "/")).toMatch(/account-system$/i);

    const first = await runDatabaseMigrations();
    expect(first.mode).toBe("pglite");
    expect(first.totalMigrations).toBeGreaterThanOrEqual(6);
    expect(first.appliedCount).toBe(first.totalMigrations);
    expect(first.baselinedCount).toBe(0);

    // 校验 9 张核心业务表已全部建表落盘
    const tablesCheck = await db.execute(
      sql.raw(
        `SELECT COUNT(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('users', 'user_sessions', 'security_audit_logs', 'admin_users', 'admin_sessions', 'admin_audit_logs', 'user_identities', 'webhook_endpoints', 'webhook_deliveries');`
      )
    );
    expect(extractCount(tablesCheck)).toBe(9);

    // 再次执行必须严格幂等
    const second = await runDatabaseMigrations();
    expect(second.appliedCount).toBe(0);
    expect(second.baselinedCount).toBe(0);

    await expect(checkDbHealth()).resolves.toBe(true);
  });

  it("9 表存量 db:push 库（无迁移历史）应自动基线对齐并容忍 42P07/42710 与 pg_trgm 跳过", async () => {
    // 先模拟已通过 db:push 建好全部 9 张业务表与 25 条索引，但尚无 drizzle.__drizzle_migrations 记录
    await ensureAllTablesExist();

    const baselined = await runDatabaseMigrations();
    expect(baselined.totalMigrations).toBeGreaterThanOrEqual(6);
    expect(baselined.appliedCount).toBe(0);
    expect(baselined.baselinedCount).toBe(baselined.totalMigrations);

    // 基线写入后二次执行应 0 变更
    const rerun = await runDatabaseMigrations();
    expect(rerun.appliedCount).toBe(0);
    expect(rerun.baselinedCount).toBe(0);
  });

  it("单份迁移中间 SQL 失败时必须整份事务回滚，避免留下半完成脏表", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "shared-mig-tx-"));
    try {
      mkdirSync(path.join(tempDir, "meta"), { recursive: true });
      writeFileSync(
        path.join(tempDir, "0000_ok.sql"),
        `CREATE TABLE "mig_tx_ok" ("id" integer PRIMARY KEY);\n`,
        "utf8"
      );
      writeFileSync(
        path.join(tempDir, "0001_broken.sql"),
        [
          `CREATE TABLE "mig_tx_partial" ("id" integer PRIMARY KEY);`,
          "--> statement-breakpoint",
          `THIS IS INVALID SQL SYNTAX;`,
        ].join("\n"),
        "utf8"
      );
      writeFileSync(
        path.join(tempDir, "meta", "_journal.json"),
        JSON.stringify({
          version: "7",
          dialect: "postgresql",
          entries: [
            {
              idx: 0,
              version: "7",
              when: 1700000000000,
              tag: "0000_ok",
              breakpoints: true,
            },
            {
              idx: 1,
              version: "7",
              when: 1700000001000,
              tag: "0001_broken",
              breakpoints: true,
            },
          ],
        }),
        "utf8"
      );

      await expect(runDatabaseMigrations(tempDir)).rejects.toThrow();

      // 0000 已独立事务提交成功
      const okTableCheck = await db.execute(
        sql.raw(
          `SELECT COUNT(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'mig_tx_ok';`
        )
      );
      expect(extractCount(okTableCheck)).toBe(1);

      // 0001 的前一条建表必须已随事务回滚，且仅记录了 1 条成功迁移
      const partialTableCheck = await db.execute(
        sql.raw(
          `SELECT COUNT(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'mig_tx_partial';`
        )
      );
      expect(extractCount(partialTableCheck)).toBe(0);

      const migrationRowsCheck = await db.execute(
        sql.raw(
          `SELECT COUNT(*)::int AS cnt FROM "drizzle"."__drizzle_migrations";`
        )
      );
      expect(extractCount(migrationRowsCheck)).toBe(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("cleanupExpiredRecords 应正确执行两阶段（expiresAt→revokedAt）会话清理并按 maxBatches 截断返回 truncated", async () => {
    await ensureDatabaseReady();

    // 验证自举超管与独立 seedInitialAdmin
    const [bootstrappedAdmin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, DEMO_ADMIN_SEED.email))
      .limit(1);
    expect(bootstrappedAdmin).toBeDefined();

    const seededAdmin = await seedInitialAdmin({
      email: "ops-cleanup@portal.io",
      password: "OpsCleanupPass123!",
      displayName: "清理验证超管",
    });

    const [demoUser] = await db.select().from(users).limit(1);
    expect(demoUser).toBeDefined();

    const now = new Date("2026-12-03T00:00:00.000Z");
    const dayMs = 86_400_000;

    // 写入 5 条门户待清理会话（3 条按 expiresAt 超期 + 2 条未过期但按 revokedAt 超期）与 1 条活跃会话
    const activeUserSessionId = uuidv7();
    await db.insert(userSessions).values([
      ...Array.from({ length: 3 }, () => ({
        id: uuidv7(),
        userId: demoUser.id,
        sessionVersion: 1,
        ipAddress: "10.0.0.1",
        deviceLabel: "Chrome · Windows",
        deviceType: "desktop" as const,
        createdAt: new Date(now.getTime() - 50 * dayMs),
        lastActiveAt: new Date(now.getTime() - 50 * dayMs),
        expiresAt: new Date(now.getTime() - 40 * dayMs),
      })),
      ...Array.from({ length: 2 }, () => ({
        id: uuidv7(),
        userId: demoUser.id,
        sessionVersion: 1,
        ipAddress: "10.0.0.2",
        deviceLabel: "Safari · macOS",
        deviceType: "desktop" as const,
        createdAt: new Date(now.getTime() - 45 * dayMs),
        lastActiveAt: new Date(now.getTime() - 45 * dayMs),
        // 故意设为未过期，验证第二阶段 revokedAt 索引路径
        expiresAt: new Date(now.getTime() + 10 * dayMs),
        revokedAt: new Date(now.getTime() - 40 * dayMs),
      })),
      {
        id: activeUserSessionId,
        userId: demoUser.id,
        sessionVersion: 1,
        ipAddress: "10.0.0.3",
        deviceLabel: "Edge · Windows",
        deviceType: "desktop" as const,
        createdAt: new Date(now.getTime() - 1 * dayMs),
        lastActiveAt: now,
        expiresAt: new Date(now.getTime() + 5 * dayMs),
      },
    ]);

    // 同样写入 2 条管理员待清理会话（1 过期 + 1 已吊销超期）、1 条活跃管理员会话、以及超期审计日志
    const activeAdminSessionId = uuidv7();
    await db.insert(adminSessions).values([
      {
        id: uuidv7(),
        adminId: seededAdmin.id,
        sessionVersion: 1,
        ipAddress: "10.1.0.1",
        deviceLabel: "Chrome · Linux",
        deviceType: "desktop",
        createdAt: new Date(now.getTime() - 50 * dayMs),
        lastActiveAt: new Date(now.getTime() - 50 * dayMs),
        expiresAt: new Date(now.getTime() - 40 * dayMs),
      },
      {
        id: uuidv7(),
        adminId: seededAdmin.id,
        sessionVersion: 1,
        ipAddress: "10.1.0.2",
        deviceLabel: "Firefox · macOS",
        deviceType: "desktop",
        createdAt: new Date(now.getTime() - 45 * dayMs),
        lastActiveAt: new Date(now.getTime() - 45 * dayMs),
        expiresAt: new Date(now.getTime() + 10 * dayMs),
        revokedAt: new Date(now.getTime() - 40 * dayMs),
      },
      {
        id: activeAdminSessionId,
        adminId: seededAdmin.id,
        sessionVersion: 1,
        ipAddress: "10.1.0.3",
        deviceLabel: "Safari · macOS",
        deviceType: "desktop",
        createdAt: new Date(now.getTime() - 1 * dayMs),
        lastActiveAt: now,
        expiresAt: new Date(now.getTime() + 5 * dayMs),
      },
    ]);

    await db.insert(securityAuditLogs).values({
      id: uuidv7(),
      userId: demoUser.id,
      eventType: "login_success",
      status: "success",
      ipAddress: "10.0.0.1",
      deviceLabel: "Chrome · Windows",
      detail: "超期安全审计日志",
      createdAt: new Date(now.getTime() - 200 * dayMs),
    });

    await db.insert(adminAuditLogs).values({
      id: uuidv7(),
      adminId: seededAdmin.id,
      action: "user_status_updated",
      targetType: "user",
      targetId: demoUser.id,
      status: "success",
      ipAddress: "10.1.0.1",
      deviceLabel: "Chrome · Linux",
      detail: "超期管理员审计日志",
      createdAt: new Date(now.getTime() - 400 * dayMs),
    });

    // 写入 1 个 Webhook 端点及 3 条投递记录（1 超期 delivered、1 超期 dead_letter、1 超期 retrying 不应被误删）
    const endpointId = uuidv7();
    const activeRetryingDeliveryId = uuidv7();
    await db.insert(webhookEndpoints).values({
      id: endpointId,
      name: "清理验证端点",
      url: "https://hooks.example.com/cleanup",
      secretEncrypted: "v1:placeholder.placeholder.placeholder",
      secretPrefix: "whsec_cleanup1",
      events: JSON.stringify(["*"]),
      status: "active",
      description: "",
      timeoutMs: 5000,
      maxRetries: 5,
      createdBy: seededAdmin.id,
    });
    await db.insert(webhookDeliveries).values([
      {
        id: uuidv7(),
        endpointId,
        eventId: uuidv7(),
        eventType: "user.registered",
        payload: "{}",
        status: "delivered",
        attemptCount: 1,
        maxAttempts: 6,
        createdAt: new Date(now.getTime() - 40 * dayMs),
        updatedAt: new Date(now.getTime() - 40 * dayMs),
      },
      {
        id: uuidv7(),
        endpointId,
        eventId: uuidv7(),
        eventType: "user.disabled",
        payload: "{}",
        status: "dead_letter",
        attemptCount: 6,
        maxAttempts: 6,
        createdAt: new Date(now.getTime() - 35 * dayMs),
        updatedAt: new Date(now.getTime() - 35 * dayMs),
      },
      {
        id: activeRetryingDeliveryId,
        endpointId,
        eventId: uuidv7(),
        eventType: "user.enabled",
        payload: "{}",
        status: "retrying",
        attemptCount: 2,
        maxAttempts: 6,
        nextAttemptAt: new Date(now.getTime() + 60_000),
        createdAt: new Date(now.getTime() - 40 * dayMs),
        updatedAt: new Date(now.getTime() - 40 * dayMs),
      },
    ]);

    // 第 1 次受限批次清理（batchSize=2, maxBatches=1）：门户会话应被截断且 truncated=true
    const partial = await cleanupExpiredRecords({
      sessionRetentionDays: 30,
      auditLogRetentionDays: 180,
      adminAuditLogRetentionDays: 365,
      webhookDeliveryRetentionDays: 30,
      batchSize: 2,
      maxBatches: 1,
      now,
    });
    expect(partial.deletedSessions).toBe(2);
    expect(partial.sessionBatches).toBe(1);
    expect(partial.truncated).toBe(true);
    expect(partial.deletedAuditLogs).toBe(1);
    expect(partial.deletedAdminAuditLogs).toBe(1);
    expect(partial.deletedWebhookDeliveries).toBe(2);
    expect(partial.webhookDeliveryBatches).toBe(1);

    // 第 2 次不限批次彻底清完剩余 expiresAt 与 revokedAt 两阶段记录
    const finalPass = await cleanupExpiredRecords({
      sessionRetentionDays: 30,
      auditLogRetentionDays: 180,
      adminAuditLogRetentionDays: 365,
      webhookDeliveryRetentionDays: 30,
      batchSize: 2,
      now,
    });
    expect(finalPass.deletedSessions).toBe(3);
    expect(finalPass.deletedWebhookDeliveries).toBe(0);
    expect(finalPass.truncated).toBe(false);

    const remainingDeliveries = await db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpointId));
    expect(remainingDeliveries.map((r) => r.id)).toEqual([
      activeRetryingDeliveryId,
    ]);

    // 校验两张会话表仅剩各自的活跃会话
    const remainingUserSessions = await db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.userId, demoUser.id));
    expect(remainingUserSessions.map((r) => r.id)).toEqual([
      activeUserSessionId,
    ]);

    const remainingAdminSessions = await db
      .select({ id: adminSessions.id })
      .from(adminSessions)
      .where(eq(adminSessions.adminId, seededAdmin.id));
    expect(remainingAdminSessions.map((r) => r.id)).toEqual([
      activeAdminSessionId,
    ]);
  });

  it("seedInitialAdmin 与 seedDemoUser 在生产环境下应强制拦截缺失、默认或弱口令", async () => {
    await ensureDatabaseReady();

    const envBackup = new Map<string, string | undefined>([
      ["NODE_ENV", process.env.NODE_ENV],
      ["ADMIN_INIT_EMAIL", process.env.ADMIN_INIT_EMAIL],
      ["ADMIN_INIT_PASSWORD", process.env.ADMIN_INIT_PASSWORD],
      ["DEMO_USER_EMAIL", process.env.DEMO_USER_EMAIL],
      ["DEMO_USER_PASSWORD", process.env.DEMO_USER_PASSWORD],
    ]);

    try {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "production";
      delete process.env.ADMIN_INIT_PASSWORD;
      delete process.env.DEMO_USER_PASSWORD;

      await expect(seedInitialAdmin()).rejects.toThrow();
      await expect(
        seedInitialAdmin({ password: "AdminPass123!" })
      ).rejects.toThrow();
      await expect(
        seedInitialAdmin({ password: "weakpass" })
      ).rejects.toThrow();

      const seededProdAdmin = await seedInitialAdmin({
        email: "prod-seed-check@portal.io",
        password: "ProdAdminStrong2026!",
        displayName: "生产种子超管",
      });
      expect(seededProdAdmin.email).toBe("prod-seed-check@portal.io");

      await expect(seedDemoUser()).rejects.toThrow();
      process.env.DEMO_USER_PASSWORD = "DemoPass123!";
      await expect(seedDemoUser()).rejects.toThrow();

      process.env.DEMO_USER_EMAIL = "prod-demo-check@portal.io";
      process.env.DEMO_USER_PASSWORD = "ProdDemoStrong2026!";
      const seededProdDemo = await seedDemoUser();
      expect(seededProdDemo.email).toBe("prod-demo-check@portal.io");
    } finally {
      for (const [key, value] of envBackup.entries()) {
        if (value === undefined) {
          delete (process.env as Record<string, string | undefined>)[key];
        } else {
          (process.env as Record<string, string | undefined>)[key] = value;
        }
      }
    }
  });

  it("checkDbHealth 应在核心业务表缺失时返回 false，避免 /api/ready 误报就绪", async () => {
    await ensureDatabaseReady();
    await expect(checkDbHealth()).resolves.toBe(true);

    await db.execute(sql.raw(`DROP TABLE "user_sessions" CASCADE;`));
    await expect(checkDbHealth()).resolves.toBe(false);
  });
});
