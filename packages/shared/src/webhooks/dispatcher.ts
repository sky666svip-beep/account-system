import type { LookupAddress, LookupOneOptions } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db, ensureDatabaseReady, getDbMode } from "../db";
import { webhookDeliveries, webhookEndpoints } from "../db/schema";
import { DomainServiceError } from "../http/errors";
import { logger } from "../http/logger";
import { recordWebhookDeliveryMetric } from "../observability/metrics";
import type { WebhookDeliveryStatus, WebhookTestPingResult } from "../types";
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_SUBSCRIBABLE_EVENTS,
  getWebhookEventLabel,
  parseWebhookEvents,
  type WebhookEventType,
  type WebhookSubscribableEvent,
} from "../validations/webhook";
import { decryptWebhookSecret, signWebhookPayload } from "./crypto";
import { assertSafeWebhookUrl, type AssertSafeWebhookUrlOptions } from "./ssrf";

export {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_SUBSCRIBABLE_EVENTS,
  getWebhookEventLabel,
  parseWebhookEvents,
  type WebhookEventType,
  type WebhookSubscribableEvent,
};

const DEFAULT_BACKOFF_BASE_MS = 5_000;
const DEFAULT_BACKOFF_MAX_MS = 3_600_000;
const MAX_ERROR_MESSAGE_LENGTH = 512;
const WORKER_DELIVERY_CONCURRENCY = 5;
const DEFAULT_INITIAL_DISPATCH_CONCURRENCY = 10;

export interface WebhookEventEnvelope<
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  id: string;
  type: WebhookEventType;
  createdAt: string;
  data: TData;
}

export interface DeliverWebhookOptions {
  /** 是否放行私有地址/HTTP（未指定时遵循 WEBHOOK_ALLOW_PRIVATE_URLS） */
  allowPrivate?: boolean;
  /** 可选自定义 DNS 查找（供单测注入） */
  lookup?: AssertSafeWebhookUrlOptions["lookup"];
  /** 可选自定义 fetch 实现（供单测注入） */
  fetchFn?: typeof fetch;
  /** 退避基准毫秒数（默认 5000ms，单测可调小） */
  backoffBaseMs?: number;
  /** 退避最大毫秒数（默认 3600000ms） */
  backoffMaxMs?: number;
  /** 可选随机数发生器（供确定性单元测试） */
  randomFn?: () => number;
}

export interface DispatchWebhookOptions extends DeliverWebhookOptions {
  /** 是否等待首次投递完成（默认 false，异步非阻断不拖慢业务接口） */
  awaitDelivery?: boolean;
  /** 首次扇出最大在途并发数（默认 10，防止订阅端点较多时打满出站连接） */
  concurrency?: number;
}

export interface WebhookDeliveryAttemptResult {
  deliveryId: string;
  endpointId: string;
  eventId: string;
  eventType: WebhookEventType;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  httpStatus: number | null;
  durationMs: number;
  error: string;
  nextAttemptAt: string | null;
}

export interface DispatchWebhookResult {
  eventId: string;
  eventType: WebhookEventType;
  queuedCount: number;
  deliveryIds: string[];
  attempts?: WebhookDeliveryAttemptResult[];
}

export interface ProcessPendingWebhooksResult {
  processedCount: number;
  deliveredCount: number;
  retryingCount: number;
  deadLetterCount: number;
  results: WebhookDeliveryAttemptResult[];
}

function truncateErrorMessage(raw: string): string {
  const cleaned = raw.trim();
  if (cleaned.length <= MAX_ERROR_MESSAGE_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_ERROR_MESSAGE_LENGTH - 3)}...`;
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

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) {
    return [];
  }
  const workerCount = Math.min(
    Math.max(1, Math.floor(concurrency)),
    items.length
  );
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      try {
        const value = await worker(items[current]);
        results[current] = { status: "fulfilled", value };
      } catch (reason) {
        results[current] = { status: "rejected", reason };
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * 计算指数退避 + Full Jitter 延迟时间（毫秒）：
 * delay = random(1 .. min(maxMs, baseMs * 2^(attempt - 1)))
 */
export function computeBackoffDelayMs(
  attempt: number,
  baseMs = DEFAULT_BACKOFF_BASE_MS,
  maxMs = DEFAULT_BACKOFF_MAX_MS,
  randomFn: () => number = Math.random
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const safeBase = Math.max(1, Math.floor(baseMs));
  const safeMax = Math.max(safeBase, Math.floor(maxMs));
  const ceiling = Math.min(safeMax, safeBase * 2 ** (safeAttempt - 1));
  const jitter = Math.min(1, Math.max(0, randomFn()));
  return Math.min(ceiling, Math.max(1, Math.floor(jitter * ceiling)));
}

function createPinnedDnsLookup(resolvedAddresses: readonly string[]) {
  const candidates: LookupAddress[] = resolvedAddresses.map((address) => ({
    address,
    family: isIP(address) === 6 ? 6 : 4,
  }));

  return (
    _hostname: string,
    lookupOptions: LookupOneOptions & { all?: boolean },
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void
  ): void => {
    if (candidates.length === 0) {
      callback(new Error("缺少已校验的 Webhook 目标 IP"), "");
      return;
    }
    if (lookupOptions && lookupOptions.all) {
      callback(null, candidates);
      return;
    }
    const primary = candidates[0];
    callback(null, primary.address, primary.family);
  };
}

/**
 * 使用已校验解析的 IP 地址直连投递 Webhook（DNS Pinning）：
 * - 消除 SSRF 校验与实际网络连接之间的 DNS Rebinding 窗口
 * - 强制禁止跟随 3xx 重定向，与 fetch(..., { redirect: "error" }) 语义一致
 */
function postWebhookWithPinnedDns(params: {
  url: URL;
  resolvedAddresses: readonly string[];
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}): Promise<{ status: number }> {
  const bodyBuffer = Buffer.from(params.body, "utf8");
  const isHttps = params.url.protocol === "https:";
  const transport = isHttps ? https : http;
  const hostname = params.url.hostname.replace(/^\[|\]$/g, "");
  const signal = AbortSignal.timeout(params.timeoutMs);

  const requestOptions: https.RequestOptions = {
    method: "POST",
    headers: {
      ...params.headers,
      "Content-Length": String(bodyBuffer.byteLength),
    },
    signal,
    ...(params.resolvedAddresses.length > 0
      ? {
          lookup: createPinnedDnsLookup(
            params.resolvedAddresses
          ) as unknown as http.RequestOptions["lookup"],
        }
      : {}),
    ...(isHttps ? { servername: hostname } : {}),
  };

  return new Promise((resolve, reject) => {
    const req = transport.request(params.url, requestOptions, (res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      if (status >= 300 && status < 400) {
        reject(new Error("Webhook 目标返回重定向响应，已按安全策略拦截"));
        return;
      }
      resolve({ status });
    });

    req.on("error", (err) => {
      reject(err);
    });

    req.end(bodyBuffer);
  });
}

/**
 * 执行单条 Webhook 投递记录的一次真实 HTTP POST 尝试，并原子更新投递状态机与监控指标
 */
export async function deliverWebhookById(
  deliveryId: string,
  options?: DeliverWebhookOptions
): Promise<WebhookDeliveryAttemptResult | null> {
  await ensureDatabaseReady();

  const rows = await db
    .select({
      delivery: webhookDeliveries,
      endpoint: webhookEndpoints,
    })
    .from(webhookDeliveries)
    .innerJoin(
      webhookEndpoints,
      eq(webhookDeliveries.endpointId, webhookEndpoints.id)
    )
    .where(eq(webhookDeliveries.id, deliveryId))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }

  const { delivery, endpoint } = row;
  const startTime = performance.now();
  const nextAttemptCount = delivery.attemptCount + 1;

  let httpStatus: number | null = null;
  let errorMessage = "";
  let succeeded = false;

  try {
    const safeTarget = await assertSafeWebhookUrl(endpoint.url, {
      allowPrivate: options?.allowPrivate,
      lookup: options?.lookup,
    });

    const plaintextSecret = decryptWebhookSecret(endpoint.secretEncrypted);
    const timestampSec = Math.floor(Date.now() / 1_000);
    const signatureHeader = signWebhookPayload(
      delivery.payload,
      plaintextSecret,
      timestampSec
    );
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "User-Agent": "AccountSystem-Webhook/3.0",
      "X-Webhook-Id": delivery.id,
      "X-Webhook-Event": delivery.eventType,
      "X-Webhook-Timestamp": String(timestampSec),
      "X-Webhook-Signature": signatureHeader,
    };
    const timeoutMs = Math.max(1_000, endpoint.timeoutMs);

    if (options?.fetchFn) {
      const response = await options.fetchFn(endpoint.url, {
        method: "POST",
        headers,
        body: delivery.payload,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      httpStatus = response.status;
      // 主动释放响应流防止 Keep-Alive 连接泄漏
      await response.body?.cancel().catch(() => {});
    } else {
      const response = await postWebhookWithPinnedDns({
        url: safeTarget.url,
        resolvedAddresses: safeTarget.resolvedAddresses,
        headers,
        body: delivery.payload,
        timeoutMs,
      });
      httpStatus = response.status;
    }

    if (httpStatus >= 200 && httpStatus < 300) {
      succeeded = true;
    } else {
      errorMessage = `目标端点返回非 2xx 状态码：HTTP ${httpStatus}`;
    }
  } catch (error) {
    errorMessage =
      error instanceof Error ? error.message : "Webhook 网络投递失败";
  }

  const elapsedMs = performance.now() - startTime;
  const durationMs = Math.max(0, Math.round(elapsedMs));
  const now = new Date();

  let nextStatus: WebhookDeliveryStatus;
  let nextAttemptAt: Date | null = null;
  let deliveredAt: Date | null = null;

  if (succeeded) {
    nextStatus = "delivered";
    deliveredAt = now;
    errorMessage = "";
  } else if (nextAttemptCount >= delivery.maxAttempts) {
    nextStatus = "dead_letter";
  } else {
    nextStatus = "retrying";
    const delayMs = computeBackoffDelayMs(
      nextAttemptCount,
      options?.backoffBaseMs,
      options?.backoffMaxMs,
      options?.randomFn
    );
    nextAttemptAt = new Date(now.getTime() + delayMs);
  }

  const truncatedError = truncateErrorMessage(errorMessage);

  await db
    .update(webhookDeliveries)
    .set({
      status: nextStatus,
      attemptCount: nextAttemptCount,
      nextAttemptAt,
      lastHttpStatus: httpStatus,
      lastError: truncatedError,
      lastDurationMs: durationMs,
      deliveredAt,
      updatedAt: now,
    })
    .where(eq(webhookDeliveries.id, delivery.id));

  recordWebhookDeliveryMetric(delivery.eventType, nextStatus, elapsedMs / 1_000);

  return {
    deliveryId: delivery.id,
    endpointId: endpoint.id,
    eventId: delivery.eventId,
    eventType: delivery.eventType,
    status: nextStatus,
    attemptCount: nextAttemptCount,
    maxAttempts: delivery.maxAttempts,
    httpStatus,
    durationMs,
    error: truncatedError,
    nextAttemptAt: nextAttemptAt ? nextAttemptAt.toISOString() : null,
  };
}

/**
 * 分发通用账户系统事件至全部订阅的活跃 Webhook 端点（支持 "*" 通配订阅）：
 * - 落盘 webhook_deliveries 后默认非阻断触发首次投递，不拖慢主业务 API
 * - 失败自动按指数退避落入重试队列，由后台 Worker 持续接管直至成功或进入死信
 */
export async function dispatchAccountEvent(
  eventType: WebhookEventType,
  data: Record<string, unknown>,
  options?: DispatchWebhookOptions
): Promise<DispatchWebhookResult> {
  await ensureDatabaseReady();

  const activeEndpoints = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.status, "active"));

  const matchedEndpoints = activeEndpoints.filter((endpoint) => {
    const subscribed = parseWebhookEvents(endpoint.events);
    return subscribed.includes("*") || subscribed.includes(eventType);
  });

  const eventId = uuidv7();
  if (matchedEndpoints.length === 0) {
    return {
      eventId,
      eventType,
      queuedCount: 0,
      deliveryIds: [],
    };
  }

  const now = new Date();
  const envelope: WebhookEventEnvelope = {
    id: eventId,
    type: eventType,
    createdAt: now.toISOString(),
    data,
  };
  const payload = JSON.stringify(envelope);

  const deliveryRows = matchedEndpoints.map((endpoint) => ({
    id: uuidv7(),
    endpointId: endpoint.id,
    eventId,
    eventType,
    payload,
    status: "pending" as const,
    attemptCount: 0,
    maxAttempts: Math.max(1, endpoint.maxRetries + 1),
    nextAttemptAt: now,
    lastError: "",
    createdAt: now,
    updatedAt: now,
  }));

  await db.insert(webhookDeliveries).values(deliveryRows);
  const deliveryIds = deliveryRows.map((item) => item.id);

  const effectiveConcurrency = Math.max(
    1,
    Math.floor(options?.concurrency ?? DEFAULT_INITIAL_DISPATCH_CONCURRENCY)
  );
  const executeInitialAttempts = async (): Promise<
    WebhookDeliveryAttemptResult[]
  > => {
    const settled = await mapWithConcurrency(
      deliveryIds,
      effectiveConcurrency,
      (id) => deliverWebhookById(id, options)
    );
    const attempts: WebhookDeliveryAttemptResult[] = [];
    for (const item of settled) {
      if (item.status === "fulfilled" && item.value) {
        attempts.push(item.value);
      } else if (item.status === "rejected") {
        logger.warn("webhooks/dispatcher", "Webhook 首次投递发生未预期异常", {
          eventId,
          eventType,
          error: item.reason,
        });
      }
    }
    return attempts;
  };

  if (options?.awaitDelivery) {
    const attempts = await executeInitialAttempts();
    return {
      eventId,
      eventType,
      queuedCount: deliveryIds.length,
      deliveryIds,
      attempts,
    };
  }

  void executeInitialAttempts();

  return {
    eventId,
    eventType,
    queuedCount: deliveryIds.length,
    deliveryIds,
  };
}

/**
 * 向指定 Webhook 端点发送同步 webhook.ping 连通性探测事件（不进入自动重试，即时返回状态与耗时）
 */
export async function sendWebhookTestPing(
  endpointId: string,
  options?: DeliverWebhookOptions
): Promise<WebhookTestPingResult> {
  await ensureDatabaseReady();

  const [endpoint] = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, endpointId))
    .limit(1);

  if (!endpoint) {
    throw new DomainServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  const now = new Date();
  const eventId = uuidv7();
  const deliveryId = uuidv7();
  const payload = JSON.stringify({
    id: eventId,
    type: "webhook.ping",
    createdAt: now.toISOString(),
    data: {
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      ping: true,
    },
  } satisfies WebhookEventEnvelope);

  await db.insert(webhookDeliveries).values({
    id: deliveryId,
    endpointId: endpoint.id,
    eventId,
    eventType: "webhook.ping",
    payload,
    status: "pending",
    attemptCount: 0,
    maxAttempts: 1,
    nextAttemptAt: now,
    lastError: "",
    createdAt: now,
    updatedAt: now,
  });

  const attempt = await deliverWebhookById(deliveryId, options);
  if (!attempt) {
    throw new DomainServiceError(
      500,
      "WEBHOOK_PING_FAILED",
      "Webhook 测试投递记录读取失败"
    );
  }

  return {
    deliveryId: attempt.deliveryId,
    endpointId: attempt.endpointId,
    status: attempt.status,
    httpStatus: attempt.httpStatus,
    durationMs: attempt.durationMs,
    error: attempt.error,
  };
}

async function claimDueDeliveryIds(limit: number): Promise<string[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const mode = getDbMode();

  if (mode === "postgres") {
    // 使用 FOR UPDATE SKIP LOCKED 短事务租约抢占（120s 租约），既防多 Worker 重复投递又避免 HTTP I/O 占用行锁
    const result = await db.execute(sql`
      WITH due AS (
        SELECT "id"
        FROM "webhook_deliveries"
        WHERE "status" IN ('pending', 'retrying')
          AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= NOW())
        ORDER BY "next_attempt_at" ASC NULLS FIRST, "created_at" ASC
        LIMIT ${safeLimit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "webhook_deliveries" AS wd
      SET "next_attempt_at" = NOW() + interval '120 seconds',
          "updated_at" = NOW()
      FROM due
      WHERE wd."id" = due."id"
      RETURNING wd."id";
    `);
    return extractRows<{ id: string }>(result).map((row) => row.id);
  }

  const now = new Date();
  const rows = await db
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(
      and(
        inArray(webhookDeliveries.status, ["pending", "retrying"]),
        or(
          isNull(webhookDeliveries.nextAttemptAt),
          lte(webhookDeliveries.nextAttemptAt, now)
        )
      )
    )
    .orderBy(
      asc(webhookDeliveries.nextAttemptAt),
      asc(webhookDeliveries.createdAt)
    )
    .limit(safeLimit);

  return rows.map((row) => row.id);
}

/**
 * 批量拉取并执行到期 Webhook 待重试/待投递队列（PostgreSQL 模式基于 FOR UPDATE SKIP LOCKED 并发安全）
 */
export async function processPendingWebhookDeliveries(
  limit = 50,
  options?: DeliverWebhookOptions
): Promise<ProcessPendingWebhooksResult> {
  await ensureDatabaseReady();

  const dueIds = await claimDueDeliveryIds(limit);
  if (dueIds.length === 0) {
    return {
      processedCount: 0,
      deliveredCount: 0,
      retryingCount: 0,
      deadLetterCount: 0,
      results: [],
    };
  }

  const results: WebhookDeliveryAttemptResult[] = [];
  const settled = await mapWithConcurrency(
    dueIds,
    WORKER_DELIVERY_CONCURRENCY,
    (id) => deliverWebhookById(id, options)
  );
  for (const item of settled) {
    if (item.status === "fulfilled" && item.value) {
      results.push(item.value);
    } else if (item.status === "rejected") {
      logger.warn("webhooks/dispatcher", "队列重试单条投递异常", {
        error: item.reason,
      });
    }
  }

  let deliveredCount = 0;
  let retryingCount = 0;
  let deadLetterCount = 0;
  for (const item of results) {
    if (item.status === "delivered") {
      deliveredCount += 1;
    } else if (item.status === "retrying") {
      retryingCount += 1;
    } else if (item.status === "dead_letter") {
      deadLetterCount += 1;
    }
  }

  return {
    processedCount: results.length,
    deliveredCount,
    retryingCount,
    deadLetterCount,
    results,
  };
}
