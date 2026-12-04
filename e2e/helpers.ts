import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Locator, type Page } from "@playwright/test";

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  return (trimmed || fallback).replace(/\/+$/, "");
}

export const PORTAL_URL = normalizeBaseUrl(
  process.env.E2E_PORTAL_URL,
  "http://127.0.0.1:3000"
);
export const ADMIN_URL = normalizeBaseUrl(
  process.env.E2E_ADMIN_URL,
  "http://127.0.0.1:3001"
);

export const DEMO_USER_EMAIL =
  process.env.DEMO_USER_EMAIL?.trim() || "demo@example.com";
export const DEMO_USER_PASSWORD =
  process.env.DEMO_USER_PASSWORD?.trim() || "DemoPass123!";
export const ADMIN_INIT_EMAIL =
  process.env.ADMIN_INIT_EMAIL?.trim() || "admin@example.com";
export const ADMIN_INIT_PASSWORD =
  process.env.ADMIN_INIT_PASSWORD?.trim() || "AdminPass123!";

export const WEBHOOK_SECRET_REGEX = /whsec_[A-Za-z0-9_-]{20,}/;

const HYDRATION_OR_CSP_PATTERN =
  /hydration|did not match|content security policy|refused to (load|execute|connect|apply)/i;

export interface RuntimeErrorCollector {
  errors: string[];
  clear: () => void;
  assertZeroErrors: () => void;
}

/** 挂载浏览器运行时错误采集器，拦截 Console error、未捕获异常、CSP 违例与 Hydration 报错 */
export function attachRuntimeErrorCollector(
  page: Page,
  options?: { ignoreStatusCodes?: number[] }
): RuntimeErrorCollector {
  const errors: string[] = [];
  const ignoredCodes = options?.ignoreStatusCodes ?? [];

  page.on("pageerror", (error) => {
    errors.push(`[pageerror] ${error.message}`);
  });

  page.on("console", (msg) => {
    const text = msg.text();
    const type = msg.type();
    if (type === "error") {
      const shouldIgnore = ignoredCodes.some((code) =>
        text.includes(`status of ${code}`)
      );
      if (!shouldIgnore) {
        errors.push(`[console.error] ${text}`);
      }
      return;
    }

    if (type === "warning" && HYDRATION_OR_CSP_PATTERN.test(text)) {
      errors.push(`[console.warning] ${text}`);
    }
  });

  return {
    errors,
    clear: () => {
      errors.length = 0;
    },
    assertZeroErrors: () => {
      expect(
        errors,
        `预期浏览器零 Console / CSP / Hydration 错误，实际捕获：\n${errors.join("\n")}`
      ).toEqual([]);
    },
  };
}

/** 标准 RFC 4180 CSV 解析器（完整处理双引号包裹、内部转义双引号 "" 与多行单元格） */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];

    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && csvText[i + 1] === "\n") {
        i += 1;
      }
      row.push(cell);
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
      }
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

/** 从一次性 Webhook 密钥揭示弹窗中提取明文 whsec_... 密钥（兼容文本节点与只读输入框） */
export async function extractWebhookSecretFromDialog(
  dialog: Locator
): Promise<string | null> {
  const visibleText = await dialog.innerText();
  const textMatch = WEBHOOK_SECRET_REGEX.exec(visibleText);
  if (textMatch) {
    return textMatch[0];
  }

  const inputValues = await dialog
    .locator("input, textarea")
    .evaluateAll((elements) =>
      elements.map((el) =>
        "value" in el && typeof el.value === "string" ? el.value : ""
      )
    );

  for (const val of inputValues) {
    const match = WEBHOOK_SECRET_REGEX.exec(val);
    if (match) {
      return match[0];
    }
  }

  return null;
}

export interface CapturedWebhookRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  rawBody: string;
  receivedAt: number;
}

export interface LocalWebhookReceiver {
  url: string;
  port: number;
  requests: CapturedWebhookRequest[];
  waitForRequest: (
    predicate?: (req: CapturedWebhookRequest) => boolean,
    timeoutMs?: number
  ) => Promise<CapturedWebhookRequest>;
  close: () => Promise<void>;
}

/** 在本机 127.0.0.1 随机空闲端口启动临时 HTTP 接收端，供 Webhook E2E 真实验签使用 */
export async function startLocalWebhookReceiver(): Promise<LocalWebhookReceiver> {
  const requests: CapturedWebhookRequest[] = [];
  const waiters: Array<{
    predicate: (req: CapturedWebhookRequest) => boolean;
    resolve: (req: CapturedWebhookRequest) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const captured: CapturedWebhookRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        rawBody: Buffer.concat(chunks).toString("utf8"),
        receivedAt: Date.now(),
      };
      requests.push(captured);

      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const waiter = waiters[i];
        if (waiter.predicate(captured)) {
          clearTimeout(waiter.timer);
          waiters.splice(i, 1);
          waiter.resolve(captured);
        }
      }

      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ received: true }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const port = address.port;
  const url = `http://127.0.0.1:${port}/webhook`;

  return {
    url,
    port,
    requests,
    waitForRequest: (
      predicate = () => true,
      timeoutMs = 15_000
    ): Promise<CapturedWebhookRequest> => {
      const existing = requests.find(predicate);
      if (existing) {
        return Promise.resolve(existing);
      }

      return new Promise<CapturedWebhookRequest>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((item) => item.resolve === resolve);
          if (idx >= 0) {
            waiters.splice(idx, 1);
          }
          reject(
            new Error(
              `等待本地 Webhook 接收端（${url}）请求超时（${timeoutMs}ms）`
            )
          );
        }, timeoutMs);

        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    close: async () => {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("本地 Webhook 接收端已关闭"));
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
