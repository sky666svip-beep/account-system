import path from "node:path";
import { config as loadEnv } from "dotenv";
import { and, asc, eq, gt } from "drizzle-orm";
import { findWorkspaceRoot } from "../config/workspace";
import { closeDatabase, db, ensureDatabaseReady, getDbMode } from "../db";
import { webhookEndpoints } from "../db/schema";
import { logger } from "../http/logger";
import {
  decryptWebhookSecretWithMetadata,
  deriveWebhookEncryptionKey,
  encryptWebhookSecret,
} from "./crypto";

const DEFAULT_REENCRYPT_BATCH_SIZE = 100;
const MAX_REENCRYPT_BATCH_SIZE = 500;

export interface ReencryptWebhookSecretsOptions {
  /** 仅演练统计旧密钥命中数量而不写入数据库（默认 false） */
  dryRun?: boolean;
  /** 单批扫描条数（默认 100，范围 1~500） */
  batchSize?: number;
  /** 可选自定义环境变量集合（默认 process.env） */
  env?: NodeJS.ProcessEnv;
}

export interface ReencryptWebhookSecretsReport {
  totalScanned: number;
  alreadyCurrent: number;
  reencryptedCount: number;
  dryRunWouldReencrypt: number;
  failedCount: number;
  failedIds: string[];
  remainingOldKeyCount: number;
}

/**
 * 幂等扫描 webhook_endpoints 全表，将使用历史旧密钥加密的 Webhook 密钥离线重加密为当前主密钥：
 * - 按 id 主键游标分批扫描，支持任意规模数据零内存膨胀
 * - 已由当前主密钥加密的记录自动跳过（天然幂等）
 * - 更新时附带乐观条件 eq(secretEncrypted, 原密文)，避免覆盖并发发生的端点密钥轮换
 */
export async function reencryptWebhookSecrets(
  options: ReencryptWebhookSecretsOptions = {}
): Promise<ReencryptWebhookSecretsReport> {
  const dryRun = options.dryRun === true;
  const batchSize = Math.min(
    MAX_REENCRYPT_BATCH_SIZE,
    Math.max(
      1,
      Math.floor(options.batchSize ?? DEFAULT_REENCRYPT_BATCH_SIZE)
    )
  );
  const env = options.env ?? process.env;

  // 扫描前先校验当前主加密密钥可用，避免配置错误时做无意义全表扫描
  deriveWebhookEncryptionKey(env);
  await ensureDatabaseReady();

  let totalScanned = 0;
  let alreadyCurrent = 0;
  let reencryptedCount = 0;
  let dryRunWouldReencrypt = 0;
  let failedCount = 0;
  const failedIds: string[] = [];
  let remainingOldKeyCount = 0;

  let lastId: string | null = null;

  while (true) {
    const rows = await db
      .select({
        id: webhookEndpoints.id,
        secretEncrypted: webhookEndpoints.secretEncrypted,
      })
      .from(webhookEndpoints)
      .where(lastId ? gt(webhookEndpoints.id, lastId) : undefined)
      .orderBy(asc(webhookEndpoints.id))
      .limit(batchSize);

    if (rows.length === 0) {
      break;
    }

    for (const row of rows) {
      totalScanned += 1;
      lastId = row.id;

      let decoded: ReturnType<typeof decryptWebhookSecretWithMetadata>;
      try {
        decoded = decryptWebhookSecretWithMetadata(row.secretEncrypted, env);
      } catch {
        failedCount += 1;
        failedIds.push(row.id);
        continue;
      }

      if (!decoded.usedPreviousKey) {
        alreadyCurrent += 1;
        continue;
      }

      if (dryRun) {
        dryRunWouldReencrypt += 1;
        remainingOldKeyCount += 1;
        continue;
      }

      const nextCiphertext = encryptWebhookSecret(decoded.plaintext, env);
      const updated = await db
        .update(webhookEndpoints)
        .set({
          secretEncrypted: nextCiphertext,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(webhookEndpoints.id, row.id),
            eq(webhookEndpoints.secretEncrypted, row.secretEncrypted)
          )
        )
        .returning({ id: webhookEndpoints.id });

      if (updated.length > 0) {
        reencryptedCount += 1;
        continue;
      }

      // 乐观锁未命中说明期间发生并发密钥轮换或删除；复查当前最新状态以精确统计
      const [latest] = await db
        .select({ secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, row.id))
        .limit(1);

      if (!latest) {
        alreadyCurrent += 1;
        continue;
      }

      try {
        const latestDecoded = decryptWebhookSecretWithMetadata(
          latest.secretEncrypted,
          env
        );
        if (latestDecoded.usedPreviousKey) {
          remainingOldKeyCount += 1;
        } else {
          alreadyCurrent += 1;
        }
      } catch {
        failedCount += 1;
        failedIds.push(row.id);
      }
    }

    if (rows.length < batchSize) {
      break;
    }
  }

  return {
    totalScanned,
    alreadyCurrent,
    reencryptedCount,
    dryRunWouldReencrypt,
    failedCount,
    failedIds,
    remainingOldKeyCount,
  };
}

function parseCliOptions(rawArgs: readonly string[]): {
  dryRun: boolean;
  batchSize: number;
} {
  let dryRun = false;
  let batchSize = DEFAULT_REENCRYPT_BATCH_SIZE;

  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg.startsWith("--batch-size=")) {
      const parsed = Number.parseInt(arg.slice("--batch-size=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        batchSize = parsed;
      }
      continue;
    }
    if (arg === "--batch-size" && i + 1 < rawArgs.length) {
      const parsed = Number.parseInt(rawArgs[i + 1], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        batchSize = parsed;
      }
      i += 1;
    }
  }

  return { dryRun, batchSize };
}

async function main(): Promise<void> {
  const workspaceRoot = findWorkspaceRoot();
  loadEnv({ path: path.join(workspaceRoot, ".env.local") });
  loadEnv({ path: path.join(workspaceRoot, ".env") });

  const cliOptions = parseCliOptions(process.argv.slice(2));
  let report: ReencryptWebhookSecretsReport;

  try {
    logger.info("webhooks/reencrypt", "开始扫描 Webhook 端点密文执行密钥重加密", {
      mode: getDbMode(),
      dryRun: cliOptions.dryRun,
      batchSize: cliOptions.batchSize,
    });

    report = await reencryptWebhookSecrets({
      dryRun: cliOptions.dryRun,
      batchSize: cliOptions.batchSize,
    });

    if (report.failedCount > 0) {
      logger.error("webhooks/reencrypt", "Webhook 密文重加密存在解密失败记录", {
        ...report,
        dryRun: cliOptions.dryRun,
      });
    } else {
      logger.info(
        "webhooks/reencrypt",
        cliOptions.dryRun
          ? "Webhook 密文重加密演练（dry-run）完成"
          : "Webhook 密文离线重加密完成",
        {
          ...report,
          dryRun: cliOptions.dryRun,
        }
      );
    }
  } finally {
    await closeDatabase();
  }

  if (report.failedCount > 0) {
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("webhooks/reencrypt.ts");

if (isDirectExecution) {
  main().catch((error) => {
    logger.error("webhooks/reencrypt", "Webhook 密文重加密任务异常退出", {
      error,
    });
    process.exit(1);
  });
}
