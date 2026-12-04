import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { v7 as uuidv7 } from "uuid";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkLoginRateLimit,
  clearMemoryCache,
  closeCache,
} from "../src/cache";
import {
  getServerEnv,
  resetServerEnvCache,
  runProductionPreflight,
} from "../src/config";
import { closeDatabase, db, ensureDatabaseReady } from "../src/db";
import { webhookDeliveries, webhookEndpoints } from "../src/db/schema";
import {
  UTF8_BOM,
  createBatchedExportStream,
  escapeCsvCell,
  formatCsvRow,
  formatJsonlLine,
} from "../src/export";
import { createBasePublicApiHandler } from "../src/http";
import {
  createLivenessHandler,
  createMetricsHandler,
  createReadinessHandler,
  normalizeMetricRoute,
  recordAuthEventMetric,
  renderPrometheusMetrics,
  resetMetricsForTest,
} from "../src/observability";
import {
  KEYSET_CURSOR_VERSION,
  decodeKeysetCursor,
  encodeKeysetCursor,
} from "../src/pagination";
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_TARGET_TYPES,
  CORE_ADMIN_PERMISSIONS,
  adminBatchRevokeSessionsSchema,
  adminBatchUserStatusSchema,
  adminCreateWebhookSchema,
  adminExportFormatSchema,
  adminUpdateWebhookSchema,
  adminUserListQuerySchema,
  adminWebhookDeliveryListQuerySchema,
  auditLogQuerySchema,
  getAdminAuditActionLabel,
  getAdminAuditTargetLabel,
  hasAdminPermission,
} from "../src/validations";
import {
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_SECRET_PREFIX,
  WebhookSsrfError,
  assertSafeWebhookUrl,
  computeBackoffDelayMs,
  createCacheWebhookReplayStore,
  decryptWebhookSecret,
  deliverWebhookById,
  dispatchAccountEvent,
  encryptWebhookSecret,
  generateWebhookSecret,
  isPrivateOrReservedIp,
  processPendingWebhookDeliveries,
  sendWebhookTestPing,
  signWebhookPayload,
  verifyWebhookDelivery,
  verifyWebhookSignature,
} from "../src/webhooks";

process.env.DATABASE_URL = "pglite://memory";
process.env.REDIS_URL = "memory";
process.env.JWT_SECRET = "vitest-v3-portal-jwt-secret-key-at-least-32-bytes";
process.env.ADMIN_JWT_SECRET =
  "vitest-v3-admin-jwt-secret-key-at-least-32-bytes!";

function withEnvOverrides<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T
): T {
  const backup = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    backup.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  resetServerEnvCache();

  const restore = () => {
    for (const [key, value] of backup.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    resetServerEnvCache();
  };

  try {
    const result = fn();
    if (result instanceof Promise) {
      return result.finally(restore) as T;
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

async function readStreamToBytes(
  stream: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

afterEach(() => {
  clearMemoryCache();
  resetServerEnvCache();
  resetMetricsForTest();
});

afterAll(async () => {
  await closeDatabase();
  await closeCache();
});

describe("@account-system/shared/pagination Keyset 游标编解码与防篡改", () => {
  it("应正确编解码字符串、数字、null 与 Date 类型游标值并校验排序上下文一致性", () => {
    const id = uuidv7();
    const now = new Date("2026-12-03T08:00:00.000Z");

    const dateCursor = encodeKeysetCursor({
      sortBy: "createdAt",
      sortOrder: "desc",
      value: now,
      id,
    });
    expect(dateCursor).toMatch(/^[A-Za-z0-9_-]+$/);

    const decodedDate = decodeKeysetCursor(dateCursor, {
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    expect(decodedDate).toEqual({
      ok: true,
      cursor: {
        v: KEYSET_CURSOR_VERSION,
        sortBy: "createdAt",
        sortOrder: "desc",
        value: "2026-12-03T08:00:00.000Z",
        id,
      },
    });

    // 数字与 null 排序值（如 loginCount / lastLoginAt）
    const numCursor = encodeKeysetCursor({
      sortBy: "loginCount",
      sortOrder: "asc",
      value: 42,
      id,
    });
    const decodedNum = decodeKeysetCursor(numCursor, {
      sortBy: "loginCount",
      sortOrder: "asc",
    });
    expect(decodedNum.ok).toBe(true);
    if (decodedNum.ok) {
      expect(decodedNum.cursor.value).toBe(42);
    }

    const nullCursor = encodeKeysetCursor({
      sortBy: "lastLoginAt",
      sortOrder: "desc",
      value: null,
      id,
    });
    const decodedNull = decodeKeysetCursor(nullCursor, {
      sortBy: "lastLoginAt",
      sortOrder: "desc",
    });
    expect(decodedNull.ok).toBe(true);
    if (decodedNull.ok) {
      expect(decodedNull.cursor.value).toBeNull();
    }

    // 切换排序字段或排序方向时必须拒绝
    expect(
      decodeKeysetCursor(dateCursor, {
        sortBy: "lastLoginAt",
        sortOrder: "desc",
      })
    ).toMatchObject({ ok: false, code: "INVALID_CURSOR" });
    expect(
      decodeKeysetCursor(dateCursor, {
        sortBy: "createdAt",
        sortOrder: "asc",
      })
    ).toMatchObject({ ok: false, code: "INVALID_CURSOR" });
  });

  it("应拦截畸形编码、伪造版本、非 UUID、额外字段及超长恶意游标", () => {
    const id = uuidv7();
    const toB64Url = (obj: unknown) =>
      Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");

    const invalidInputs = [
      "",
      "   ",
      "not+valid/base64==",
      "a".repeat(600),
      Buffer.from("not-json", "utf8").toString("base64url"),
      toB64Url({
        v: 2,
        sortBy: "createdAt",
        sortOrder: "desc",
        value: "2026-01-01",
        id,
      }),
      toB64Url({
        v: 1,
        sortBy: "createdAt",
        sortOrder: "desc",
        value: "2026-01-01",
        id: "not-a-uuid",
      }),
      toB64Url({
        v: 1,
        sortBy: "createdAt",
        sortOrder: "desc",
        value: "2026-01-01",
        id,
        injected: "DROP TABLE users",
      }),
    ];

    for (const bad of invalidInputs) {
      expect(
        decodeKeysetCursor(bad, { sortBy: "createdAt", sortOrder: "desc" })
      ).toMatchObject({
        ok: false,
        code: "INVALID_CURSOR",
      });
    }
  });
});

describe("@account-system/shared/export CSV 公式注入防护与分批流式导出", () => {
  it("escapeCsvCell 应拦截全字符集公式注入（=、+、-、@、\\t、\\r 及前导空白绕过）并遵循 RFC 4180", () => {
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+1+1")).toBe("'+1+1");
    expect(escapeCsvCell("-2+3")).toBe("'-2+3");
    expect(escapeCsvCell("@cmd|' /C calc'!A0")).toBe("'@cmd|' /C calc'!A0");
    expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(escapeCsvCell("\r=1+1")).toBe(`"'\r=1+1"`);
    expect(escapeCsvCell("   =HYPERLINK(\"http://evil\")")).toBe(
      `"'   =HYPERLINK(""http://evil"")"`
    );
    expect(escapeCsvCell(" \n+cmd")).toBe(`"' \n+cmd"`);

    // 正常单元格与 RFC 4180 转义
    expect(escapeCsvCell("user@example.com")).toBe("user@example.com");
    expect(escapeCsvCell('hello, "world"\nline2')).toBe(
      '"hello, ""world""\nline2"'
    );
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");

    expect(formatCsvRow(["id", "=1+1", "a,b"])).toBe(`id,'=1+1,"a,b"\r\n`);
    expect(formatJsonlLine({ a: 1, b: "中文" })).toBe('{"a":1,"b":"中文"}\n');
  });

  it("createBatchedExportStream 应支持分批流式输出、maxRows 截断与消费端 cancel() 提前终止", async () => {
    // 1. CSV + UTF8_BOM 分批导出与 maxRows 上限截断
    const allItems = Array.from({ length: 12 }, (_, idx) => ({
      seq: idx + 1,
      name: idx === 0 ? "=EVIL()" : `用户${idx + 1}`,
    }));

    let completionStats:
      | { exportedRows: number; truncated: boolean; cancelled: boolean }
      | undefined;

    const csvStream = createBatchedExportStream({
      headerChunk: `${UTF8_BOM}${formatCsvRow(["seq", "name"])}`,
      batchSize: 4,
      maxRows: 10,
      fetchBatch: async ({ offset, limit }) => {
        const slice = allItems.slice(offset, offset + limit);
        return {
          rows: slice,
          hasMore: offset + slice.length < allItems.length,
        };
      },
      formatRow: (row) => formatCsvRow([row.seq, row.name]),
      onComplete: (stats) => {
        completionStats = stats;
      },
    });

    const csvBytes = await readStreamToBytes(csvStream);
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      csvBytes
    );
    expect(csvText.startsWith(UTF8_BOM)).toBe(true);
    const lines = csvText.slice(1).trim().split("\r\n");
    expect(lines).toHaveLength(11); // 1 header + 10 rows (capped by maxRows)
    expect(lines[1]).toBe("1,'=EVIL()");
    expect(completionStats).toEqual({
      exportedRows: 10,
      truncated: true,
      cancelled: false,
    });

    // 2. JSONL 流式消费端提前 cancel() 必须立刻停止后续拉取
    let fetchCalls = 0;
    let cancelStats:
      | { exportedRows: number; truncated: boolean; cancelled: boolean }
      | undefined;

    const jsonlStream = createBatchedExportStream({
      batchSize: 2,
      maxRows: 100,
      fetchBatch: async ({ offset, limit }) => {
        fetchCalls += 1;
        return Array.from({ length: limit }, (_, idx) => ({
          idx: offset + idx,
        }));
      },
      formatRow: (row) => formatJsonlLine(row),
      onComplete: (stats) => {
        cancelStats = stats;
      },
    });

    const reader = jsonlStream.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    await reader.cancel();

    expect(fetchCalls).toBe(1);
    expect(cancelStats).toEqual({
      exportedRows: 2,
      truncated: false,
      cancelled: true,
    });
  });
});

describe("@account-system/shared/webhooks 加密、HMAC 签名与 SSRF 防护", () => {
  it("AES-256-GCM 密文加解密应使用随机 IV、拒绝篡改并在生产态拦截弱密钥", () => {
    const generated = generateWebhookSecret();
    expect(generated.secret.startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true);
    expect(generated.secretPrefix).toBe(generated.secret.slice(0, 14));
    expect(generated.secret.length).toBeGreaterThan(40);

    const enc1 = encryptWebhookSecret(generated.secret);
    const enc2 = encryptWebhookSecret(generated.secret);
    expect(enc1).not.toBe(enc2);
    expect(enc1.startsWith("v1:")).toBe(true);
    expect(decryptWebhookSecret(enc1)).toBe(generated.secret);
    expect(decryptWebhookSecret(enc2)).toBe(generated.secret);

    // 篡改密文认证标签或负载必须抛错
    const [ivPart, tagPart, cipherPart] = enc1.slice(3).split(".");
    const tamperedTag = `${tagPart.slice(0, -2)}AA`;
    const tamperedCipher = `${cipherPart.slice(0, -2)}BB`;
    expect(() =>
      decryptWebhookSecret(`v1:${ivPart}.${tamperedTag}.${cipherPart}`)
    ).toThrow();
    expect(() =>
      decryptWebhookSecret(`v1:${ivPart}.${tagPart}.${tamperedCipher}`)
    ).toThrow();

    // 更换密钥后无法解密旧密文
    expect(() =>
      decryptWebhookSecret(enc1, {
        NODE_ENV: "test",
        WEBHOOK_ENCRYPTION_KEY:
          "completely-different-webhook-encryption-key-64-bytes-long-0001",
      })
    ).toThrow();

    // 生产态弱密钥必须拒绝
    expect(() =>
      encryptWebhookSecret(generated.secret, {
        NODE_ENV: "production",
        WEBHOOK_ENCRYPTION_KEY: "replace-with-weak-placeholder-key-123456",
      })
    ).toThrow(/弱密钥|占位/);
  });

  it("HMAC-SHA256 签名应通过 timingSafeEqual 校验并执行防重放时间窗拦截", () => {
    const { secret } = generateWebhookSecret();
    const rawBody = JSON.stringify({
      id: uuidv7(),
      type: "user.registered",
      data: { email: "alice@example.com" },
    });
    const ts = 1_760_000_000;

    const header = signWebhookPayload(rawBody, secret, ts);
    expect(header).toMatch(/^t=1760000000,v1=[0-9a-f]{64}$/);

    // 正常时间窗内通过
    expect(
      verifyWebhookSignature({
        rawBody,
        signatureHeader: header,
        secret,
        toleranceSeconds: 300,
        nowSeconds: ts + 120,
      })
    ).toEqual({ valid: true, timestamp: ts });

    // 篡改消息体失败
    expect(
      verifyWebhookSignature({
        rawBody: `${rawBody} `,
        signatureHeader: header,
        secret,
        nowSeconds: ts,
      }).valid
    ).toBe(false);

    // 错误密钥失败
    expect(
      verifyWebhookSignature({
        rawBody,
        signatureHeader: header,
        secret: `${secret}_wrong`,
        nowSeconds: ts,
      }).valid
    ).toBe(false);

    // 超出 300s 防重放窗口拒绝
    expect(
      verifyWebhookSignature({
        rawBody,
        signatureHeader: header,
        secret,
        toleranceSeconds: 300,
        nowSeconds: ts + 301,
      }).valid
    ).toBe(false);

    // 多签名轮换头支持
    const rotatedHeader = `${header},v1=${"0".repeat(64)}`;
    expect(
      verifyWebhookSignature({
        rawBody,
        signatureHeader: rotatedHeader,
        secret,
        nowSeconds: ts,
      }).valid
    ).toBe(true);
  });

  it("verifyWebhookDelivery 结合 createCacheWebhookReplayStore 应拒绝缺失或重复的 X-Webhook-Id 重放", async () => {
    clearMemoryCache();
    const secret = generateWebhookSecret().secret;
    const rawBody = JSON.stringify({
      id: uuidv7(),
      type: "user.enabled",
      data: { userId: uuidv7() },
    });
    const ts = Math.floor(Date.now() / 1_000);
    const header = signWebhookPayload(rawBody, secret, ts);
    const replayStore = createCacheWebhookReplayStore("test-wh-replay");
    const deliveryId = uuidv7();

    // 缺少 X-Webhook-Id 时拒绝
    const missingIdRes = await verifyWebhookDelivery({
      rawBody,
      signatureHeader: header,
      secret,
      webhookId: "",
      replayStore,
      nowSeconds: ts,
    });
    expect(missingIdRes.valid).toBe(false);

    // 首次消费成功
    const firstRes = await verifyWebhookDelivery({
      rawBody,
      signatureHeader: header,
      secret,
      webhookId: deliveryId,
      replayStore,
      nowSeconds: ts,
    });
    expect(firstRes).toEqual({
      valid: true,
      timestamp: ts,
      webhookId: deliveryId,
    });

    // 同一 X-Webhook-Id 在窗口内重放必须被拒绝
    const replayRes = await verifyWebhookDelivery({
      rawBody,
      signatureHeader: header,
      secret,
      webhookId: deliveryId,
      replayStore,
      nowSeconds: ts + 5,
    });
    expect(replayRes.valid).toBe(false);
    clearMemoryCache();
  });

  it("SSRF 守卫应拦截 HTTP、本地域名、全部私有/回环/元数据/IPv6 映射地址，并支持 allowPrivate 开关", async () => {
    const blockedIps = [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "64:ff9b::10.0.0.1",
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
    }

    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(
      false
    );

    const blockedUrls = [
      "http://hooks.example.com/events",
      "https://localhost/webhook",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://127.0.0.1/webhook",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/webhook",
      "https://[::ffff:127.0.0.1]/webhook",
      "https://user:pass@hooks.example.com/webhook",
      "ftp://hooks.example.com/file",
    ];

    for (const badUrl of blockedUrls) {
      await expect(assertSafeWebhookUrl(badUrl)).rejects.toBeInstanceOf(
        WebhookSsrfError
      );
    }

    // DNS 解析返回双栈中夹杂 1 个内网 IP 时也必须全部拒绝
    await expect(
      assertSafeWebhookUrl("https://rebind.example.com/hook", {
        lookup: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.8", family: 4 },
        ],
      })
    ).rejects.toBeInstanceOf(WebhookSsrfError);

    // 纯公网解析地址应放行
    const safe = await assertSafeWebhookUrl("https://hooks.example.com/events", {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(safe.resolvedAddresses).toEqual(["93.184.216.34"]);

    // 显式 allowPrivate 或 WEBHOOK_ALLOW_PRIVATE_URLS=true 放行本地 HTTP
    await expect(
      assertSafeWebhookUrl("http://127.0.0.1:8080/hook", { allowPrivate: true })
    ).resolves.toMatchObject({ url: expect.any(URL) });

    await withEnvOverrides({ WEBHOOK_ALLOW_PRIVATE_URLS: "true" }, async () => {
      await expect(
        assertSafeWebhookUrl("http://127.0.0.1:8080/hook")
      ).resolves.toMatchObject({ url: expect.any(URL) });
    });
  });
});

describe("@account-system/shared/webhooks 真实本地 HTTP 投递、指数退避重试与死信状态机", () => {
  let server: http.Server;
  let baseUrl = "";
  let nextStatusCode = 200;
  let receivedRequests: Array<{
    path: string;
    headers: http.IncomingHttpHeaders;
    rawBody: string;
  }> = [];

  beforeEach(async () => {
    await closeDatabase();
    await ensureDatabaseReady();
    receivedRequests = [];
    nextStatusCode = 200;
  });

  // 启动独立本地随机端口 mock HTTP server 验证真实端到端 POST 投递与签名校验
  const serverReady = new Promise<void>((resolve) => {
    server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        receivedRequests.push({
          path: req.url ?? "/",
          headers: req.headers,
          rawBody: Buffer.concat(chunks).toString("utf8"),
        });
        if (req.url === "/redirect-302") {
          res.statusCode = 302;
          res.setHeader("Location", "/hooks/account");
          res.end();
          return;
        }
        res.statusCode = nextStatusCode;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: nextStatusCode < 300 }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  afterAll(async () => {
    await serverReady;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("computeBackoffDelayMs 应严格落在 Full Jitter 指数退避区间内", () => {
    expect(computeBackoffDelayMs(1, 5_000, 60_000, () => 0.5)).toBe(2_500);
    expect(computeBackoffDelayMs(2, 5_000, 60_000, () => 1)).toBe(10_000);
    expect(computeBackoffDelayMs(10, 5_000, 60_000, () => 1)).toBe(60_000);
    expect(computeBackoffDelayMs(1, 5_000, 60_000, () => 0)).toBe(1);
  });

  it("应完成事件分发、标准签名头校验、重试队列重放直至死信及 webhook.ping 探测", async () => {
    await serverReady;

    const { secret, secretPrefix } = generateWebhookSecret();
    const endpointId = uuidv7();
    await db.insert(webhookEndpoints).values({
      id: endpointId,
      name: "本地实测接收器",
      url: `${baseUrl}/hooks/account`,
      secretEncrypted: encryptWebhookSecret(secret),
      secretPrefix,
      events: JSON.stringify(["*"]),
      status: "active",
      description: "vitest mock server",
      timeoutMs: 3_000,
      maxRetries: 2, // maxAttempts = 3
    });

    // 1. 首次投递成功（200）并验证所有标准签名头
    const dispatched = await dispatchAccountEvent(
      "user.registered",
      { userId: uuidv7(), email: "new@example.com" },
      { allowPrivate: true, awaitDelivery: true }
    );
    expect(dispatched.queuedCount).toBe(1);
    expect(dispatched.attempts?.[0]).toMatchObject({
      status: "delivered",
      httpStatus: 200,
      attemptCount: 1,
    });
    expect(receivedRequests).toHaveLength(1);

    const req1 = receivedRequests[0];
    expect(req1.headers["x-webhook-id"]).toBe(dispatched.deliveryIds[0]);
    expect(req1.headers["x-webhook-event"]).toBe("user.registered");
    expect(typeof req1.headers["x-webhook-timestamp"]).toBe("string");
    const sigCheck = verifyWebhookSignature({
      rawBody: req1.rawBody,
      signatureHeader: String(req1.headers["x-webhook-signature"] ?? ""),
      secret,
    });
    expect(sigCheck.valid).toBe(true);

    // 2. 服务端持续 500：1st -> retrying, 2nd -> retrying, 3rd -> dead_letter
    nextStatusCode = 500;
    const failedDispatch = await dispatchAccountEvent(
      "user.disabled",
      { userId: uuidv7() },
      {
        allowPrivate: true,
        awaitDelivery: true,
        backoffBaseMs: 5,
        backoffMaxMs: 20,
        randomFn: () => 0.5,
      }
    );
    const failedDeliveryId = failedDispatch.deliveryIds[0];
    expect(failedDispatch.attempts?.[0]).toMatchObject({
      status: "retrying",
      httpStatus: 500,
      attemptCount: 1,
      maxAttempts: 3,
    });

    // 强制到期并由 Worker 队列处理器执行第 2 次重试
    await db
      .update(webhookDeliveries)
      .set({ nextAttemptAt: new Date(Date.now() - 1_000) })
      .where(eq(webhookDeliveries.id, failedDeliveryId));

    const round2 = await processPendingWebhookDeliveries(10, {
      allowPrivate: true,
      backoffBaseMs: 5,
      backoffMaxMs: 20,
      randomFn: () => 0.5,
    });
    expect(round2.processedCount).toBe(1);
    expect(round2.retryingCount).toBe(1);

    // 第 3 次达到 maxAttempts=3，必须落入 dead_letter 终态
    await db
      .update(webhookDeliveries)
      .set({ nextAttemptAt: new Date(Date.now() - 1_000) })
      .where(eq(webhookDeliveries.id, failedDeliveryId));

    const round3 = await processPendingWebhookDeliveries(10, {
      allowPrivate: true,
      backoffBaseMs: 5,
      backoffMaxMs: 20,
    });
    expect(round3.processedCount).toBe(1);
    expect(round3.deadLetterCount).toBe(1);

    // 再次轮询不再拾取死信任务
    const round4 = await processPendingWebhookDeliveries(10, {
      allowPrivate: true,
    });
    expect(round4.processedCount).toBe(0);

    // 3. sendWebhookTestPing 恢复 200 即时返回成功
    nextStatusCode = 200;
    const pingResult = await sendWebhookTestPing(endpointId, {
      allowPrivate: true,
    });
    expect(pingResult).toMatchObject({
      endpointId,
      status: "delivered",
      httpStatus: 200,
      error: "",
    });

    // 4. 不存在的 deliveryId 返回 null
    await expect(deliverWebhookById(uuidv7())).resolves.toBeNull();

    // 5. 遇到 3xx 重定向响应必须严格拦截拒绝（防 SSRF 重定向绕过）
    const redirectEndpointId = uuidv7();
    const redirectSecret = generateWebhookSecret();
    await db.insert(webhookEndpoints).values({
      id: redirectEndpointId,
      name: "重定向拦截测试",
      url: `${baseUrl}/redirect-302`,
      secretEncrypted: encryptWebhookSecret(redirectSecret.secret),
      secretPrefix: redirectSecret.secretPrefix,
      events: JSON.stringify(["webhook.ping"]),
      status: "active",
      description: "redirect block test",
      timeoutMs: 3_000,
      maxRetries: 0,
    });
    const redirectPing = await sendWebhookTestPing(redirectEndpointId, {
      allowPrivate: true,
    });
    expect(redirectPing.status).toBe("dead_letter");
    expect(redirectPing.error).toContain("重定向");

    // 6. 校验 webhook 指标已自动记录到 Prometheus Registry
    const { body } = await renderPrometheusMetrics();
    expect(body).toContain("webhook_deliveries_total");
    expect(body).toContain("webhook_delivery_duration_seconds");
  });
});

describe("@account-system/shared/observability Prometheus 指标、自然埋点与 K8s 探针", () => {
  it("应自动采集 HTTP/限流/认证指标，并严格校验 METRICS_BEARER_TOKEN（未配置 404、错令牌 401、正令牌 200）", async () => {
    expect(
      normalizeMetricRoute(
        `/api/admin/users/${uuidv7()}/sessions/12345?limit=20`
      )
    ).toBe("/api/admin/users/:id/sessions/:id");

    // 1. 触发 api-boundary 自动埋点
    const wrapped = createBasePublicApiHandler("test/metrics", async () =>
      NextResponse.json({ ok: true })
    );
    const apiRes = await wrapped(
      new NextRequest(`http://localhost:3000/api/users/${uuidv7()}`),
      {}
    );
    expect(apiRes.status).toBe(200);

    // 2. 触发 rate-limiter 自动埋点（6 次触发邮箱维度限流拦截）
    for (let i = 0; i < 6; i += 1) {
      await checkLoginRateLimit({ ip: "10.9.0.1", email: "metric@example.com" });
    }

    // 3. 触发认证事件指标
    recordAuthEventMetric("oauth_login", "success");

    const metricsHandler = createMetricsHandler();

    // 未配置 METRICS_BEARER_TOKEN 时返回 404 拒绝公网暴露
    await withEnvOverrides({ METRICS_BEARER_TOKEN: undefined }, async () => {
      const res = await metricsHandler(
        new Request("http://localhost:3000/api/metrics")
      );
      expect(res.status).toBe(404);
    });

    // 已配置令牌时：缺头与错令牌均返回 401，正确 Bearer 返回 200 与完整指标文本
    await withEnvOverrides(
      { METRICS_BEARER_TOKEN: "super-secret-metrics-token-2026" },
      async () => {
        const noAuth = await metricsHandler(
          new Request("http://localhost:3000/api/metrics")
        );
        expect(noAuth.status).toBe(401);

        const wrongAuth = await metricsHandler(
          new Request("http://localhost:3000/api/metrics", {
            headers: { authorization: "Bearer wrong-token" },
          })
        );
        expect(wrongAuth.status).toBe(401);

        const okRes = await metricsHandler(
          new Request("http://localhost:3000/api/metrics", {
            headers: {
              authorization: "Bearer super-secret-metrics-token-2026",
            },
          })
        );
        expect(okRes.status).toBe(200);
        expect(okRes.headers.get("content-type")).toContain("text/plain");

        const metricsText = await okRes.text();
        expect(metricsText).toContain("http_requests_total");
        expect(metricsText).toContain('route="/api/users/:id"');
        expect(metricsText).toContain("http_request_duration_seconds");
        expect(metricsText).toContain("rate_limit_blocks_total");
        expect(metricsText).toContain("auth_events_total");
      }
    );
  });

  it("/api/live 与 /api/ready 探针应返回标准状态契约与无缓存头", async () => {
    const liveHandler = createLivenessHandler("portal");
    const liveRes = await liveHandler(
      new Request("http://localhost:3000/api/live")
    );
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("cache-control")).toBe("no-store");
    const liveBody = await liveRes.json();
    expect(liveBody).toMatchObject({
      status: "alive",
      app: "portal",
    });

    const readyHandler = createReadinessHandler("admin");
    const readyRes = await readyHandler(
      new Request("http://localhost:3001/api/ready")
    );
    expect(readyRes.status).toBe(200);
    const readyBody = await readyRes.json();
    expect(readyBody).toMatchObject({
      status: "ready",
      app: "admin",
      db: "up",
      redis: "up",
    });
  });
});

describe("@account-system/shared v3 RBAC、校验 Schema 与生产预检扩展", () => {
  it("应包含 webhooks 权限、8 项新增审计动作、webhook 目标、去重批量操作与新环境变量预检告警", () => {
    expect(CORE_ADMIN_PERMISSIONS["webhooks:read"]).toEqual([
      "super_admin",
      "admin",
      "auditor",
    ]);
    expect(CORE_ADMIN_PERMISSIONS["webhooks:write"]).toEqual([
      "super_admin",
      "admin",
    ]);
    expect(hasAdminPermission("auditor", "webhooks:read")).toBe(true);
    expect(hasAdminPermission("auditor", "webhooks:write")).toBe(false);
    expect(hasAdminPermission("admin", "webhooks:write")).toBe(true);

    expect(ADMIN_AUDIT_ACTIONS).toContain("users_batch_status_updated");
    expect(ADMIN_AUDIT_ACTIONS).toContain("webhook_tested");
    expect(ADMIN_AUDIT_TARGET_TYPES).toContain("webhook");
    expect(getAdminAuditActionLabel("users_exported")).toBe("导出用户列表");
    expect(getAdminAuditTargetLabel("webhook")).toBe("Webhook 端点");
    expect(WEBHOOK_EVENT_TYPES).toHaveLength(11);

    // 批量操作 UUID 去重与 1~100 边界
    const u1 = uuidv7();
    const u2 = uuidv7();
    const batchStatus = adminBatchUserStatusSchema.parse({
      userIds: [u1, u1, u2],
      status: "disabled",
    });
    expect(batchStatus.userIds).toEqual([u1, u2]);
    expect(
      adminBatchRevokeSessionsSchema.safeParse({ userIds: [] }).success
    ).toBe(false);
    expect(adminExportFormatSchema.parse("jsonl")).toBe("jsonl");
    expect(adminExportFormatSchema.safeParse("xlsx").success).toBe(false);

    // Webhook 创建/更新/投递列表与 cursor 查询校验
    const createdWebhook = adminCreateWebhookSchema.parse({
      name: "审计通知",
      url: "https://hooks.example.com/events",
      events: ["user.registered", "user.registered", "*"],
    });
    expect(createdWebhook.events).toEqual(["user.registered", "*"]);
    expect(createdWebhook.timeoutMs).toBe(5000);
    expect(adminUpdateWebhookSchema.safeParse({}).success).toBe(false);
    expect(
      adminUpdateWebhookSchema.safeParse({ rotateSecret: true }).success
    ).toBe(true);
    expect(
      adminWebhookDeliveryListQuerySchema.parse({ cursor: "abc_123" }).cursor
    ).toBe("abc_123");
    expect(adminUserListQuerySchema.parse({ cursor: "cur_1" }).cursor).toBe(
      "cur_1"
    );
    expect(auditLogQuerySchema.parse({ cursor: "cur_2" }).cursor).toBe("cur_2");

    // 新增环境变量解析与生产态 WEBHOOK_ALLOW_PRIVATE_URLS 安全告警
    withEnvOverrides(
      {
        APP_BASE_URL: "https://portal.example.com/",
        WEBHOOK_ALLOW_PRIVATE_URLS: "true",
        WEBHOOK_DELIVERY_RETENTION_DAYS: "45",
        METRICS_BEARER_TOKEN: "tok-123",
      },
      () => {
        const env = getServerEnv();
        expect(env.APP_BASE_URL).toBe("https://portal.example.com");
        expect(env.WEBHOOK_ALLOW_PRIVATE_URLS).toBe(true);
        expect(env.WEBHOOK_DELIVERY_RETENTION_DAYS).toBe(45);
        expect(env.METRICS_BEARER_TOKEN).toBe("tok-123");
      }
    );

    const prodReport = runProductionPreflight(
      {
        NODE_ENV: "production",
        JWT_SECRET:
          "9f8e7d6c5b4a39281726354453627180a1b2c3d4e5f60718293a4b5c6d7e8f90",
        ADMIN_JWT_SECRET:
          "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
        DATABASE_URL: "postgresql://portal:strong_pass@db:5432/account_portal",
        REDIS_URL: "redis://redis:6379",
        WEBHOOK_ALLOW_PRIVATE_URLS: "true",
      },
      { requireAdminSecret: true }
    );
    expect(prodReport.ok).toBe(true);
    expect(prodReport.warnings.map((w) => w.code)).toContain(
      "WEBHOOK_ALLOW_PRIVATE_URLS_IN_PRODUCTION"
    );

    // 生产态配置过短或占位 METRICS_BEARER_TOKEN 必须阻断
    const weakMetricsProd = runProductionPreflight(
      {
        NODE_ENV: "production",
        JWT_SECRET:
          "9f8e7d6c5b4a39281726354453627180a1b2c3d4e5f60718293a4b5c6d7e8f90",
        ADMIN_JWT_SECRET:
          "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
        DATABASE_URL: "postgresql://portal:strong_pass@db:5432/account_portal",
        REDIS_URL: "redis://redis:6379",
        METRICS_BEARER_TOKEN: "short-weak-token",
      },
      { requireAdminSecret: true }
    );
    expect(weakMetricsProd.ok).toBe(false);
    expect(weakMetricsProd.errors.map((e) => e.code)).toContain(
      "METRICS_BEARER_TOKEN_WEAK"
    );
  });

  it("dispatchAccountEvent 应遵守 bounded concurrency 并发上限完成多订阅端点分发", async () => {
    await ensureDatabaseReady();
    await db.delete(webhookDeliveries);
    await db.delete(webhookEndpoints);

    let inFlight = 0;
    let maxInFlight = 0;
    let receivedCount = 0;

    const server = http.createServer(
      (_req: IncomingMessage, res: ServerResponse) => {
        inFlight += 1;
        if (inFlight > maxInFlight) {
          maxInFlight = inFlight;
        }
        setTimeout(() => {
          inFlight -= 1;
          receivedCount += 1;
          res.statusCode = 200;
          res.end("ok");
        }, 25);
      }
    );

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const address = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${address.port}`;

      for (let idx = 0; idx < 6; idx++) {
        const { secret, secretPrefix } = generateWebhookSecret();
        await db.insert(webhookEndpoints).values({
          id: uuidv7(),
          name: `并发测试端点-${idx + 1}`,
          url: `${baseUrl}/hook-${idx + 1}`,
          secretEncrypted: encryptWebhookSecret(secret),
          secretPrefix,
          events: JSON.stringify(["user.password_changed"]),
          status: "active",
          description: "bounded concurrency test",
          timeoutMs: 3_000,
          maxRetries: 0,
        });
      }

      const result = await dispatchAccountEvent(
        "user.password_changed",
        { userId: uuidv7() },
        { allowPrivate: true, awaitDelivery: true, concurrency: 2 }
      );

      expect(result.queuedCount).toBe(6);
      expect(receivedCount).toBe(6);
      expect(maxInFlight).toBeGreaterThanOrEqual(1);
      expect(maxInFlight).toBeLessThanOrEqual(2);
    } finally {
      await db.delete(webhookDeliveries);
      await db.delete(webhookEndpoints);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
