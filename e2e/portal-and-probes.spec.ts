import { expect, test } from "@playwright/test";
import {
  ADMIN_URL,
  DEMO_USER_EMAIL,
  DEMO_USER_PASSWORD,
  PORTAL_URL,
  attachRuntimeErrorCollector,
} from "./helpers";

test.describe("双端云原生探针、Prometheus 指标与门户核心浏览器体验", () => {
  test("双端 /api/live 与 /api/ready 探针均正常就绪，且 /api/metrics 严格遵循 Bearer 鉴权契约", async ({
    request,
  }) => {
    const targets = [
      { name: "portal", baseUrl: PORTAL_URL, warmRoute: "/api/auth/oauth/providers" },
      { name: "admin", baseUrl: ADMIN_URL, warmRoute: "/api/admin/me" },
    ] as const;

    const metricsToken = process.env.METRICS_BEARER_TOKEN?.trim() || "";

    for (const target of targets) {
      // 1. 存活探针 /api/live（零外部依赖，返回 200 alive）
      const liveRes = await request.get(`${target.baseUrl}/api/live`);
      expect(liveRes.status(), `${target.name} /api/live 应返回 200`).toBe(200);
      expect(liveRes.headers()["x-request-id"]).toBeTruthy();
      expect(liveRes.headers()["cache-control"]).toContain("no-store");
      const liveJson = (await liveRes.json()) as {
        status: string;
        app: string;
        uptimeSeconds: number;
        timestamp: string;
      };
      expect(liveJson.status).toBe("alive");
      expect(liveJson.app).toBe(target.name);
      expect(typeof liveJson.uptimeSeconds).toBe("number");
      expect(liveJson.uptimeSeconds).toBeGreaterThanOrEqual(0);

      // 2. 就绪探针 /api/ready（并行探测 DB 与 Redis，返回 200 ready）
      const readyRes = await request.get(`${target.baseUrl}/api/ready`);
      expect(readyRes.status(), `${target.name} /api/ready 应返回 200`).toBe(
        200
      );
      expect(readyRes.headers()["x-request-id"]).toBeTruthy();
      const readyJson = (await readyRes.json()) as {
        status: string;
        app: string;
        db: string;
        redis: string;
      };
      expect(readyJson.status).toBe("ready");
      expect(readyJson.app).toBe(target.name);
      expect(readyJson.db).toBe("up");
      expect(readyJson.redis).toBe("up");

      // 预热一次标准 API 路由，确保 http_requests_total 指标具备实测样本
      await request.get(`${target.baseUrl}${target.warmRoute}`);

      // 3. Prometheus 指标端点 /api/metrics 鉴权校验
      if (!metricsToken) {
        const disabledRes = await request.get(`${target.baseUrl}/api/metrics`);
        expect(
          disabledRes.status(),
          `未配置 METRICS_BEARER_TOKEN 时 ${target.name} /api/metrics 必须返回 404`
        ).toBe(404);
      } else {
        const noAuthRes = await request.get(`${target.baseUrl}/api/metrics`);
        expect(noAuthRes.status()).toBe(401);

        const badAuthRes = await request.get(`${target.baseUrl}/api/metrics`, {
          headers: {
            Authorization: "Bearer invalid-wrong-metrics-token-0000",
          },
        });
        expect(badAuthRes.status()).toBe(401);

        const okMetricsRes = await request.get(`${target.baseUrl}/api/metrics`, {
          headers: {
            Authorization: `Bearer ${metricsToken}`,
          },
        });
        expect(okMetricsRes.status()).toBe(200);
        expect(okMetricsRes.headers()["content-type"]).toContain("text/plain");
        const metricsText = await okMetricsRes.text();
        expect(metricsText).toContain("http_requests_total");
        expect(metricsText).toContain("http_request_duration_seconds");
      }
    }
  });

  test("门户真浏览器登录、/dashboard 与 /dashboard/security 巡检、明暗主题与中英文刷新无闪烁且 0 错误", async ({
    page,
  }) => {
    const errorCollector = attachRuntimeErrorCollector(page);

    // 1. 登录门户演示账户（demo@example.com）
    await page.goto(`${PORTAL_URL}/login`, { waitUntil: "networkidle" });
    await page.locator("#login-email").fill(DEMO_USER_EMAIL);
    await page.locator("#login-password").fill(DEMO_USER_PASSWORD);
    await page.locator('form button[type="submit"]').click();

    await expect(page).toHaveURL(/\/dashboard(?:$|\?|#)/);
    await expect(
      page.getByRole("heading", { level: 1, name: /账户信息|Account Information/ })
    ).toBeVisible();
    await expect(page.getByText(DEMO_USER_EMAIL).first()).toBeVisible();

    // 2. 访问安全中心 /dashboard/security
    await page.goto(`${PORTAL_URL}/dashboard/security`, {
      waitUntil: "networkidle",
    });
    await expect(
      page.getByRole("heading", { level: 1, name: /安全中心|Security Center/ })
    ).toBeVisible();
    await expect(page.locator("#sessions")).toBeVisible();
    await expect(page.locator("#audit-logs")).toBeVisible();

    // 3. 明暗主题切换与刷新持久化验证
    const initialIsDark = await page.evaluate(() =>
      document.documentElement.classList.contains("dark")
    );
    const themeToggleBtn = page
      .locator(
        'header button[aria-label*="模式"], header button[aria-label*="mode"], header button[aria-label*="主题"], header button[aria-label*="theme"]'
      )
      .first();
    await expect(themeToggleBtn).toBeVisible();
    await themeToggleBtn.click();

    await expect
      .poll(async () =>
        page.evaluate(() => document.documentElement.classList.contains("dark"))
      )
      .toBe(!initialIsDark);

    await page.reload({ waitUntil: "networkidle" });
    const darkAfterReload = await page.evaluate(() =>
      document.documentElement.classList.contains("dark")
    );
    expect(darkAfterReload).toBe(!initialIsDark);

    // 恢复初始主题
    await themeToggleBtn.click();
    await expect
      .poll(async () =>
        page.evaluate(() => document.documentElement.classList.contains("dark"))
      )
      .toBe(initialIsDark);

    // 4. 中英文切换与 SSR Cookie 刷新无闪烁验证
    const initialLang = await page.evaluate(() => document.documentElement.lang);
    const isStartingChinese = initialLang.toLowerCase().startsWith("zh");

    const langToggleBtn = page
      .locator(
        'header button[aria-label*="英文"], header button[aria-label*="English"], header button[aria-label*="Chinese"], header button[aria-label*="中文"]'
      )
      .first();
    await expect(langToggleBtn).toBeVisible();
    await langToggleBtn.click();

    const expectedSwitchedLang = isStartingChinese ? /^en/i : /^zh/i;
    await expect
      .poll(async () => page.evaluate(() => document.documentElement.lang))
      .toMatch(expectedSwitchedLang);

    if (isStartingChinese) {
      await expect(
        page.getByRole("heading", { level: 1, name: "Security Center" })
      ).toBeVisible();
    } else {
      await expect(
        page.getByRole("heading", { level: 1, name: "安全中心" })
      ).toBeVisible();
    }

    // 整页刷新后语言立即生效且无水合/CSP 错误
    await page.reload({ waitUntil: "networkidle" });
    const langAfterReload = await page.evaluate(
      () => document.documentElement.lang
    );
    expect(langAfterReload).toMatch(expectedSwitchedLang);

    // 切回初始语言保持洁净
    await langToggleBtn.click();
    await expect
      .poll(async () => page.evaluate(() => document.documentElement.lang))
      .toMatch(isStartingChinese ? /^zh/i : /^en/i);

    // 严格断言全程 0 Console / PageError / CSP / Hydration 错误
    errorCollector.assertZeroErrors();
  });
});
