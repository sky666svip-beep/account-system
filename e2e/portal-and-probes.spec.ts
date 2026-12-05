import { expect, test } from "@playwright/test";
import {
  parseSecretList,
  verifyPortalAccessTokenWithJwks,
  type PortalPublicJwks,
} from "../packages/shared/src/auth/jwt";
import {
  ADMIN_URL,
  DEMO_USER_EMAIL,
  DEMO_USER_PASSWORD,
  PORTAL_URL,
  attachRuntimeErrorCollector,
} from "./helpers";

const FORBIDDEN_PRIVATE_JWK_FIELDS = [
  "d",
  "p",
  "q",
  "dp",
  "dq",
  "qi",
  "oth",
  "k",
] as const;

test.describe("双端云原生探针、Prometheus 指标、JWKS 发现与门户核心浏览器体验", () => {
  test("双端 /api/live 与 /api/ready 探针均正常就绪，/api/metrics 遵循轮换鉴权，且门户 /.well-known/jwks.json 符合契约", async ({
    request,
  }) => {
    const targets = [
      { name: "portal", baseUrl: PORTAL_URL, warmRoute: "/api/auth/oauth/providers" },
      { name: "admin", baseUrl: ADMIN_URL, warmRoute: "/api/admin/me" },
    ] as const;

    const metricsToken = process.env.METRICS_BEARER_TOKEN?.trim() || "";
    const previousMetricsTokens = parseSecretList(
      process.env.METRICS_BEARER_TOKEN_PREVIOUS
    );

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

        // 同时配置轮换旧令牌时，校验旧令牌访问双端 /api/metrics 均平滑放行
        for (const prevToken of previousMetricsTokens) {
          const prevMetricsRes = await request.get(
            `${target.baseUrl}/api/metrics`,
            {
              headers: {
                Authorization: `Bearer ${prevToken}`,
              },
            }
          );
          expect(
            prevMetricsRes.status(),
            `${target.name} /api/metrics 使用轮换旧令牌应返回 200`
          ).toBe(200);
          expect(prevMetricsRes.headers()["content-type"]).toContain(
            "text/plain"
          );
          const prevMetricsText = await prevMetricsRes.text();
          expect(prevMetricsText).toContain("http_requests_total");
        }
      }
    }

    // 4. 门户 JWKS 公钥发现端点 /.well-known/jwks.json 契约校验
    const jwksRes = await request.get(`${PORTAL_URL}/.well-known/jwks.json`);
    expect(jwksRes.status(), "门户 /.well-known/jwks.json 应返回 200").toBe(200);
    expect(jwksRes.headers()["content-type"]).toContain(
      "application/jwk-set+json"
    );
    expect(jwksRes.headers()["cache-control"]).toContain("public");
    expect(jwksRes.headers()["x-request-id"]).toBeTruthy();

    const jwksJson = (await jwksRes.json()) as {
      keys?: Array<Record<string, unknown>>;
    };
    expect(Array.isArray(jwksJson.keys)).toBe(true);
    const jwkList = jwksJson.keys ?? [];

    const hasPrivateKey = Boolean(process.env.JWT_PRIVATE_KEY?.trim());
    if (!hasPrivateKey) {
      expect(
        jwkList.length,
        "未配置 JWT_PRIVATE_KEY 时 /.well-known/jwks.json 应返回空 keys 数组"
      ).toBe(0);
    } else {
      expect(
        jwkList.length,
        "配置 JWT_PRIVATE_KEY 时 /.well-known/jwks.json 应至少暴露 1 把签名公钥"
      ).toBeGreaterThanOrEqual(1);

      for (const jwk of jwkList) {
        expect(jwk.use).toBe("sig");
        expect(typeof jwk.kid === "string" && jwk.kid.trim().length > 0).toBe(
          true
        );
        for (const forbiddenField of FORBIDDEN_PRIVATE_JWK_FIELDS) {
          expect(
            Object.prototype.hasOwnProperty.call(jwk, forbiddenField),
            `JWKS 公开条目严禁包含私钥或对称字段 ${forbiddenField}`
          ).toBe(false);
          expect(jwk[forbiddenField]).toBeUndefined();
        }
      }
    }
  });

  test("门户真浏览器登录、/dashboard 与 /dashboard/security 巡检、明暗主题与中英文刷新无闪烁且 0 错误", async ({
    page,
    request,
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

    // 1.5 非对称模式下使用 /.well-known/jwks.json 对真实浏览器登录签发的会话令牌执行离线验签
    if (process.env.JWT_PRIVATE_KEY?.trim()) {
      const sessionCookieName =
        process.env.SESSION_COOKIE_NAME?.trim() || "portal_session";
      const portalCookies = await page.context().cookies(PORTAL_URL);
      const sessionCookie = portalCookies.find(
        (cookie) => cookie.name === sessionCookieName
      );
      expect(
        sessionCookie?.value,
        `应能读取门户会话 Cookie（${sessionCookieName}）`
      ).toBeTruthy();

      const jwksRes = await request.get(`${PORTAL_URL}/.well-known/jwks.json`);
      expect(jwksRes.status()).toBe(200);
      const jwksPayload = (await jwksRes.json()) as PortalPublicJwks;
      expect(Array.isArray(jwksPayload.keys)).toBe(true);
      expect(jwksPayload.keys.length).toBeGreaterThanOrEqual(1);

      const configuredIssuer = process.env.JWT_ISSUER?.trim() || undefined;
      const verified = await verifyPortalAccessTokenWithJwks({
        token: sessionCookie!.value,
        jwks: jwksPayload,
        audience: "portal",
        ...(configuredIssuer ? { issuer: configuredIssuer } : {}),
      });
      expect(
        verified,
        "非对称模式下浏览器登录签发的门户令牌应能被 /.well-known/jwks.json 离线验签通过"
      ).not.toBeNull();
      expect(verified?.sub).toBeTruthy();
      expect(typeof verified?.ver).toBe("number");
      expect(verified?.ver).toBeGreaterThanOrEqual(1);
      expect(verified?.jti).toBeTruthy();
    }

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
