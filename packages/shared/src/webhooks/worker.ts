import path from "node:path";
import { config as loadEnv } from "dotenv";
import { findWorkspaceRoot } from "../config/workspace";
import { closeDatabase, getDbMode } from "../db";
import { logger } from "../http/logger";
import {
  processPendingWebhookDeliveries,
  type DeliverWebhookOptions,
} from "./dispatcher";

const DEFAULT_WORKER_INTERVAL_MS = 10_000;
const MIN_WORKER_INTERVAL_MS = 1_000;
const DEFAULT_WORKER_BATCH_SIZE = 50;

export interface WebhookWorkerOptions {
  /** 是否仅执行单轮扫描后退出（默认 false） */
  once?: boolean;
  /** 轮询间隔毫秒数（默认读取 WEBHOOK_WORKER_INTERVAL_MS 或 10000ms） */
  intervalMs?: number;
  /** 单轮处理最大投递条数（默认读取 WEBHOOK_WORKER_BATCH_SIZE 或 50） */
  batchSize?: number;
  /** 可选外部中止信号 */
  signal?: AbortSignal;
  /** 透传投递配置 */
  deliveryOptions?: DeliverWebhookOptions;
}

function parsePositiveIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number
): number {
  const parsed = raw ? Number.parseInt(raw.trim(), 10) : NaN;
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, parsed);
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * 运行 Webhook 重试队列消费 Worker（支持单轮 --once 模式或常驻轮询与优雅停机）
 */
export async function runWebhookWorker(
  options: WebhookWorkerOptions = {}
): Promise<void> {
  const once = options.once === true;
  const intervalMs = Math.max(
    MIN_WORKER_INTERVAL_MS,
    Math.floor(
      options.intervalMs ??
        parsePositiveIntEnv(
          process.env.WEBHOOK_WORKER_INTERVAL_MS,
          DEFAULT_WORKER_INTERVAL_MS,
          MIN_WORKER_INTERVAL_MS
        )
    )
  );
  const batchSize = Math.min(
    200,
    Math.max(
      1,
      Math.floor(
        options.batchSize ??
          parsePositiveIntEnv(
            process.env.WEBHOOK_WORKER_BATCH_SIZE,
            DEFAULT_WORKER_BATCH_SIZE,
            1
          )
      )
    )
  );

  logger.info("webhooks/worker", "Webhook 重试消费 Worker 启动", {
    mode: getDbMode(),
    once,
    intervalMs,
    batchSize,
  });

  while (!options.signal?.aborted) {
    try {
      const summary = await processPendingWebhookDeliveries(
        batchSize,
        options.deliveryOptions
      );
      if (summary.processedCount > 0 || once) {
        logger.info("webhooks/worker", "完成一轮 Webhook 投递队列处理", {
          processedCount: summary.processedCount,
          deliveredCount: summary.deliveredCount,
          retryingCount: summary.retryingCount,
          deadLetterCount: summary.deadLetterCount,
        });
      }
    } catch (error) {
      logger.error("webhooks/worker", "Webhook 队列轮询处理异常", { error });
      if (once) {
        throw error;
      }
    }

    if (once || options.signal?.aborted) {
      break;
    }

    await sleepWithAbort(intervalMs, options.signal);
  }
}

async function main(): Promise<void> {
  const workspaceRoot = findWorkspaceRoot();
  loadEnv({ path: path.join(workspaceRoot, ".env.local") });
  loadEnv({ path: path.join(workspaceRoot, ".env") });

  const args = new Set(process.argv.slice(2));
  const once = args.has("--once");
  const controller = new AbortController();

  const handleShutdown = (signal: NodeJS.Signals) => {
    if (controller.signal.aborted) {
      return;
    }
    logger.info("webhooks/worker", "收到退出信号，准备优雅停止 Worker", {
      signal,
    });
    controller.abort();
  };

  process.once("SIGTERM", () => handleShutdown("SIGTERM"));
  process.once("SIGINT", () => handleShutdown("SIGINT"));

  try {
    await runWebhookWorker({ once, signal: controller.signal });
  } finally {
    await closeDatabase();
    logger.info("webhooks/worker", "Webhook Worker 已优雅退出并关闭数据库连接");
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  /((?:webhooks\/worker\.ts)|(?:webhook-worker\.m?js))$/.test(
    process.argv[1].replace(/\\/g, "/")
  );

if (isDirectExecution) {
  main().catch((error) => {
    logger.error("webhooks/worker", "Webhook Worker 异常退出", { error });
    process.exit(1);
  });
}
