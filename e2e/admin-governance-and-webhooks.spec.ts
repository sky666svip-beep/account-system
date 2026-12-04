import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext } from "@playwright/test";
import { verifyWebhookSignature } from "../packages/shared/src/webhooks/crypto";
import {
  ADMIN_INIT_EMAIL,
  ADMIN_INIT_PASSWORD,
  ADMIN_URL,
  PORTAL_URL,
  attachRuntimeErrorCollector,
  extractWebhookSecretFromDialog,
  parseCsvRows,
  startLocalWebhookReceiver,
  type LocalWebhookReceiver,
} from "./helpers";

const DANGEROUS_CSV_PREFIX = /^[=+\-@\t\r]/;

test.describe("后台跨端用户治理、防公式注入流式导出与 Webhook HMAC-SHA256 闭环", () => {
  test("后台建号 -> 门户登录 -> 批量禁用实时踢出无死循环 -> 审计 CSV/JSONL 流式导出 -> Webhook 端到端签名或 SSRF 拦截", async ({
    browser,
    page: adminPage,
  }) => {
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const tempEmail = `e2e-v3-${runId}@example.com`;
    const tempDisplayName = `=SUM(1+1) E2E测试用户`;
    const tempBio = `=SUM(1+1) 自动化验收临时简介 (${runId})`;
    const tempPassword = `E2eTempPass!${runId.slice(-4)}A1`;
    const webhookName = `E2E 签名验真端点 ${runId}`;

    let createdUserId: string | null = null;
    let createdWebhookId: string | null = null;
    let portalContext: BrowserContext | null = null;
    let webhookReceiver: LocalWebhookReceiver | null = null;

    // 后台操作中未预期错误采集（未开启私有 URL 时 400 SSRF 响应属预期接口校验，不视为运行时崩溃）
    const adminErrors = attachRuntimeErrorCollector(adminPage, {
      ignoreStatusCodes: [400],
    });

    try {
      // =====================================================================
      // 1. 后台真实浏览器登录 admin@example.com 并核验 /overview
      // =====================================================================
      await adminPage.goto(`${ADMIN_URL}/login`, { waitUntil: "networkidle" });
      await adminPage.locator("#admin-login-email").fill(ADMIN_INIT_EMAIL);
      await adminPage.locator("#admin-login-password").fill(ADMIN_INIT_PASSWORD);
      await adminPage.locator('form button[type="submit"]').click();

      await expect(adminPage).toHaveURL(/\/overview(?:$|\?)/);
      await expect(
        adminPage.getByRole("heading", { level: 1, name: /运营概览|Overview/ })
      ).toBeVisible();

      // =====================================================================
      // 2. 在后台 /users 代建携带 =SUM(1+1) 公式载荷的临时测试用户
      // =====================================================================
      await adminPage.goto(`${ADMIN_URL}/users`, { waitUntil: "networkidle" });
      await expect(
        adminPage.getByRole("heading", { level: 1, name: /用户管理|Users/ })
      ).toBeVisible();

      await adminPage
        .getByRole("button", { name: /新建用户|Create User/ })
        .click();
      await expect(adminPage.locator("#create-user-form")).toBeVisible();

      await adminPage.locator("#create-user-email").fill(tempEmail);
      await adminPage.locator("#create-user-name").fill(tempDisplayName);
      await adminPage.locator("#create-user-password").fill(tempPassword);
      await adminPage.locator("#create-user-bio").fill(tempBio);

      const [createUserRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) =>
            res.url().endsWith("/api/admin/users") &&
            res.request().method() === "POST"
        ),
        adminPage.locator('#create-user-form button[type="submit"]').click(),
      ]);
      expect(createUserRes.status()).toBe(201);
      const createUserJson = (await createUserRes.json()) as {
        ok: boolean;
        data?: { user?: { id: string } };
      };
      expect(createUserJson.ok).toBe(true);
      createdUserId = createUserJson.data?.user?.id ?? null;
      expect(createdUserId).toBeTruthy();

      await expect(adminPage.locator("#create-user-form")).toBeHidden();

      // =====================================================================
      // 3. 使用独立浏览器上下文在门户 :3000 登录临时用户并核验 /dashboard 可访问
      // =====================================================================
      portalContext = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        locale: "zh-CN",
      });
      const portalPage = await portalContext.newPage();
      const portalErrors = attachRuntimeErrorCollector(portalPage, {
        ignoreStatusCodes: [401],
      });

      await portalPage.goto(`${PORTAL_URL}/login`, {
        waitUntil: "networkidle",
      });
      await portalPage.locator("#login-email").fill(tempEmail);
      await portalPage.locator("#login-password").fill(tempPassword);
      await portalPage.locator('form button[type="submit"]').click();

      await expect(portalPage).toHaveURL(/\/dashboard(?:$|\?|#)/);
      await expect(portalPage.getByText(tempEmail).first()).toBeVisible();

      // =====================================================================
      // 4. 回到后台 /users 勾选临时用户 -> 批量禁用 -> 切回门户刷新验证即时跳回 /login 无死循环
      // =====================================================================
      const userSearchInput = adminPage
        .locator('form input[aria-label="搜索"], form input[aria-label="Search"]')
        .first();
      await userSearchInput.fill(tempEmail);
      await Promise.all([
        adminPage.waitForResponse(
          (res) =>
            res.url().includes("/api/admin/users") &&
            res.request().method() === "GET"
        ),
        adminPage
          .locator('form button[type="submit"]')
          .first()
          .click(),
      ]);

      const targetRow = adminPage
        .locator("table tbody tr", { hasText: tempEmail })
        .first();
      await expect(targetRow).toBeVisible();
      await targetRow.locator('input[type="checkbox"]').check();

      await adminPage
        .getByRole("button", { name: /批量禁用|Bulk Disable/ })
        .click();

      const bulkConfirmDialog = adminPage.getByRole("dialog");
      await expect(bulkConfirmDialog).toBeVisible();
      const reasonInput = bulkConfirmDialog.locator("input").first();
      if (await reasonInput.isVisible()) {
        await reasonInput.fill(`=SUM(1+1) E2E 批量禁用验真 (${runId})`);
      }

      const [batchStatusRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) =>
            res.url().endsWith("/api/admin/users/batch-status") &&
            res.request().method() === "POST"
        ),
        bulkConfirmDialog
          .getByRole("button", { name: /确认执行|Confirm/ })
          .click(),
      ]);
      expect(batchStatusRes.status()).toBe(200);
      const batchStatusJson = (await batchStatusRes.json()) as {
        ok: boolean;
        data?: { updatedCount?: number };
      };
      expect(batchStatusJson.ok).toBe(true);
      expect(batchStatusJson.data?.updatedCount).toBe(1);
      await expect(bulkConfirmDialog).toBeHidden();

      // 切回门户独立上下文刷新，验证跨端缓存与黑名单实时失效并回跳 /login 且无重定向死循环
      let portalNavCount = 0;
      const onPortalFrameNav = () => {
        portalNavCount += 1;
      };
      portalPage.on("framenavigated", onPortalFrameNav);

      await portalPage.reload({ waitUntil: "domcontentloaded" });
      await expect(portalPage).toHaveURL(/\/login(?:$|\?)/, {
        timeout: 15_000,
      });
      await expect(portalPage.locator("#login-email")).toBeVisible();

      const navCountAtLogin = portalNavCount;
      await portalPage.waitForTimeout(1_200);
      portalPage.off("framenavigated", onPortalFrameNav);

      expect(portalPage.url()).toMatch(/\/login(?:$|\?)/);
      expect(
        portalNavCount - navCountAtLogin,
        "跳回 /login 后不得继续触发重定向死循环"
      ).toBeLessThanOrEqual(1);
      portalErrors.assertZeroErrors();

      // =====================================================================
      // 5. 回到后台 /audit-logs 触发流式导出 CSV（验证 BOM 与公式注入防线）与 JSONL
      // =====================================================================
      await adminPage.goto(`${ADMIN_URL}/audit-logs`, {
        waitUntil: "networkidle",
      });
      await expect(
        adminPage.getByRole("heading", {
          level: 1,
          name: /全站安全审计|Security Audit/,
        })
      ).toBeVisible();

      const auditSearchInput = adminPage
        .locator('form input[aria-label="搜索"], form input[aria-label="Search"]')
        .first();
      await auditSearchInput.fill(tempEmail);
      await Promise.all([
        adminPage.waitForResponse(
          (res) =>
            res.url().includes("/api/admin/audit-logs") &&
            !res.url().includes("/export") &&
            res.request().method() === "GET"
        ),
        adminPage
          .locator('form button[type="submit"]')
          .first()
          .click(),
      ]);

      // 5.1 触发 CSV 流式导出
      const [csvDownload, csvResponse] = await Promise.all([
        adminPage.waitForEvent("download"),
        adminPage.waitForResponse(
          (res) =>
            res.url().includes("/api/admin/audit-logs/export") &&
            res.url().includes("format=csv")
        ),
        adminPage
          .getByRole("button", { name: /导出 CSV|Export CSV/ })
          .click(),
      ]);

      expect(csvResponse.status()).toBe(200);
      expect(csvResponse.headers()["content-type"]).toContain("text/csv");
      expect(csvResponse.headers()["content-disposition"]).toContain(
        "attachment"
      );
      expect(csvDownload.suggestedFilename().toLowerCase()).toMatch(/\.csv$/);

      // 读取浏览器实际落盘的下载文件原始字节（避免 Chromium CDP response.body() 对 text/csv 解码剥离 UTF-8 BOM）
      const csvPath = await csvDownload.path();
      expect(csvPath, "浏览器应将 CSV 导出流完整落盘").toBeTruthy();
      const csvBuffer = await readFile(csvPath!);
      // 严格校验首 3 字节为 UTF-8 BOM (EF BB BF)
      expect(csvBuffer.length).toBeGreaterThan(3);
      expect(csvBuffer[0]).toBe(0xef);
      expect(csvBuffer[1]).toBe(0xbb);
      expect(csvBuffer[2]).toBe(0xbf);

      const csvText = csvBuffer.toString("utf8");
      expect(csvText.startsWith("\uFEFF")).toBe(true);
      const csvRows = parseCsvRows(csvText.slice(1));
      expect(csvRows.length).toBeGreaterThanOrEqual(2);
      expect(csvText).toContain(tempEmail);
      // 校验含 =SUM(1+1) 的危险单元格已前置单引号 ' 中和公式执行
      expect(csvText).toContain("'=SUM(1+1)");
      for (const dataRow of csvRows.slice(1)) {
        for (const cell of dataRow) {
          expect(
            DANGEROUS_CSV_PREFIX.test(cell),
            `检测到未转义的潜在 CSV 公式注入单元格: ${JSON.stringify(cell)}`
          ).toBe(false);
        }
      }

      // 5.2 触发 JSONL 流式导出
      const [jsonlDownload, jsonlResponse] = await Promise.all([
        adminPage.waitForEvent("download"),
        adminPage.waitForResponse(
          (res) =>
            res.url().includes("/api/admin/audit-logs/export") &&
            res.url().includes("format=jsonl")
        ),
        adminPage
          .getByRole("button", { name: /导出 JSONL|Export JSONL/ })
          .click(),
      ]);

      expect(jsonlResponse.status()).toBe(200);
      expect(jsonlResponse.headers()["content-type"]).toMatch(/ndjson|jsonl/i);
      expect(jsonlDownload.suggestedFilename().toLowerCase()).toMatch(
        /\.jsonl$/
      );

      const jsonlPath = await jsonlDownload.path();
      expect(jsonlPath, "浏览器应将 JSONL 导出流完整落盘").toBeTruthy();
      const jsonlText = await readFile(jsonlPath!, "utf8");
      const jsonlLines = jsonlText
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      expect(jsonlLines.length).toBeGreaterThanOrEqual(1);

      let matchedTempUserInJsonl = false;
      for (const line of jsonlLines) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        expect(parsed && typeof parsed === "object").toBe(true);
        if (parsed.userEmail === tempEmail) {
          matchedTempUserInJsonl = true;
        }
      }
      expect(matchedTempUserInJsonl).toBe(true);

      // =====================================================================
      // 6. 启动本地 127.0.0.1:0 HTTP 接收端，验证 /webhooks 真实签名投递或 SSRF 400 拦截
      // =====================================================================
      webhookReceiver = await startLocalWebhookReceiver();

      await adminPage.goto(`${ADMIN_URL}/webhooks`, {
        waitUntil: "networkidle",
      });
      await expect(
        adminPage.getByRole("heading", {
          level: 1,
          name: /Webhook/,
        })
      ).toBeVisible();

      await adminPage
        .getByRole("button", { name: /新建端点|Create Endpoint|New Endpoint/ })
        .first()
        .click();

      const webhookDialog = adminPage.getByRole("dialog");
      await expect(webhookDialog).toBeVisible();

      await webhookDialog
        .getByLabel(/端点名称|Endpoint Name|Name/i)
        .first()
        .fill(webhookName);
      await webhookDialog
        .getByLabel(/目标回调 URL|Callback URL|Target URL|URL/i)
        .first()
        .fill(webhookReceiver.url);

      // 确保至少勾选了一项事件（若未默认勾选，则勾选「全部事件 *」复选框）
      const dialogCheckboxes = webhookDialog.locator('input[type="checkbox"]');
      const checkboxCount = await dialogCheckboxes.count();
      if (checkboxCount > 0) {
        let anyChecked = false;
        for (let i = 0; i < checkboxCount; i += 1) {
          if (await dialogCheckboxes.nth(i).isChecked()) {
            anyChecked = true;
            break;
          }
        }
        if (!anyChecked) {
          await dialogCheckboxes.first().check();
        }
      }

      const [createWebhookRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) =>
            res.url().endsWith("/api/admin/webhooks") &&
            res.request().method() === "POST"
        ),
        webhookDialog.locator('button[type="submit"]').click(),
      ]);

      const allowPrivateEnv =
        process.env.WEBHOOK_ALLOW_PRIVATE_URLS?.trim().toLowerCase();
      const createWebhookJson = (await createWebhookRes.json()) as {
        ok: boolean;
        data?: { endpoint?: { id: string }; secret?: string };
        error?: { code?: string };
      };

      const shouldVerifyRealDelivery =
        allowPrivateEnv === "true" ||
        allowPrivateEnv === "1" ||
        allowPrivateEnv === "yes" ||
        (!allowPrivateEnv && createWebhookRes.status() === 201);

      if (shouldVerifyRealDelivery) {
        expect(
          createWebhookRes.status(),
          "启用 WEBHOOK_ALLOW_PRIVATE_URLS=true 时创建本地 Webhook 端点应返回 201"
        ).toBe(201);
        expect(createWebhookJson.ok).toBe(true);
        createdWebhookId = createWebhookJson.data?.endpoint?.id ?? null;
        expect(createdWebhookId).toBeTruthy();

        // 从一次性明文密钥弹窗中真实读取 whsec_... 密钥
        const secretDialog = adminPage
          .getByRole("dialog")
          .filter({ hasText: /whsec_/ })
          .first();
        await expect(secretDialog).toBeVisible();

        const plaintextSecret =
          await extractWebhookSecretFromDialog(secretDialog);
        expect(plaintextSecret).toBeTruthy();
        expect(plaintextSecret).toMatch(/^whsec_/);

        // 关闭一次性明文密钥弹窗
        await secretDialog
          .getByRole("button", { name: /我已妥善保存|Saved|关闭|Close/ })
          .first()
          .click();
        await expect(secretDialog).toBeHidden();

        // 自动等待列表刷新渲染新建端点行并点击「测试 Ping」
        const endpointRow = adminPage
          .locator("table tbody tr", { hasText: webhookName })
          .first();
        await expect(endpointRow).toBeVisible();

        const pingPromise = webhookReceiver.waitForRequest(
          (req) => req.headers["x-webhook-event"] === "webhook.ping",
          15_000
        );

        const [pingRes] = await Promise.all([
          adminPage.waitForResponse(
            (res) =>
              res.url().includes(`/api/admin/webhooks/${createdWebhookId}/test`) &&
              res.request().method() === "POST"
          ),
          endpointRow
            .getByRole("button", { name: /测试 Ping|Test Ping/ })
            .first()
            .click(),
        ]);
        expect(pingRes.status()).toBe(200);

        const receivedReq = await pingPromise;
        expect(receivedReq.method).toBe("POST");
        expect(receivedReq.headers["x-webhook-event"]).toBe("webhook.ping");
        const signatureHeader = String(
          receivedReq.headers["x-webhook-signature"] ?? ""
        );
        expect(signatureHeader).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/i);

        // 调用共享引擎 verifyWebhookSignature 实测验签通过
        const verifyResult = verifyWebhookSignature({
          rawBody: receivedReq.rawBody,
          signatureHeader,
          secret: plaintextSecret!,
        });
        expect(verifyResult).toEqual(expect.objectContaining({ valid: true }));

        const parsedEvent = JSON.parse(receivedReq.rawBody) as {
          type?: string;
          data?: { ping?: boolean; endpointId?: string };
        };
        expect(parsedEvent.type).toBe("webhook.ping");
        expect(parsedEvent.data?.ping).toBe(true);
        expect(parsedEvent.data?.endpointId).toBe(createdWebhookId);
      } else {
        // 未开启 WEBHOOK_ALLOW_PRIVATE_URLS 时必须触发 SSRF 防线拦截 400 WEBHOOK_URL_FORBIDDEN
        expect(createWebhookRes.status()).toBe(400);
        expect(createWebhookJson.ok).toBe(false);
        expect(createWebhookJson.error?.code).toBe("WEBHOOK_URL_FORBIDDEN");
        await expect(webhookDialog.getByRole("alert")).toBeVisible();

        // 关闭弹窗
        await webhookDialog
          .getByRole("button", { name: /取消|Cancel|关闭|Close/ })
          .first()
          .click();
      }

      adminErrors.assertZeroErrors();
    } finally {
      // 彻底清理全部临时资源与测试痕迹（绝不触碰 demo@example.com 与 admin@example.com）
      if (portalContext) {
        await portalContext.close().catch(() => {});
      }
      if (webhookReceiver) {
        await webhookReceiver.close().catch(() => {});
      }
      if (createdWebhookId) {
        await adminPage.request
          .delete(`${ADMIN_URL}/api/admin/webhooks/${createdWebhookId}`)
          .catch(() => {});
      }
      if (createdUserId) {
        await adminPage.request
          .patch(`${ADMIN_URL}/api/admin/users/${createdUserId}/status`, {
            data: { status: "disabled", reason: "E2E automated cleanup" },
          })
          .catch(() => {});
      }
    }
  });
});
