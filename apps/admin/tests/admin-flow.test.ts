import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  signSessionToken,
  verifySessionToken,
} from "@account-system/shared/auth/jwt";
import { verifyPassword } from "@account-system/shared/auth/password";
import {
  buildAdminCacheKey,
  buildAdminRevokedTokenKey,
  buildAdminSessionTouchKey,
  buildPortalProfileCacheKey,
  buildPortalRevokedTokenKey,
  cacheClient,
  clearMemoryCache,
} from "@account-system/shared/cache";
import { resetServerEnvCache } from "@account-system/shared/config";
import {
  closeDatabase,
  db,
  DEMO_ADMIN_SEED,
  DEMO_USER_SEED,
  ensureDatabaseReady,
} from "@account-system/shared/db";
import {
  adminAuditLogs,
  adminSessions,
  adminUsers,
  securityAuditLogs,
  userIdentities,
  users,
  userSessions,
  webhookDeliveries,
} from "@account-system/shared/db/schema";
import { UTF8_BOM } from "@account-system/shared/export";
import { encodeKeysetCursor } from "@account-system/shared/pagination";
import { verifyWebhookSignature } from "@account-system/shared/webhooks";
import {
  enDictionary,
  getLocalizedApiError,
  getLocalizedAuditDetail,
  getLocalizedPreflightMessage,
  zhDictionary,
  type PreflightCodeKey,
} from "@/lib/i18n";
import { middleware } from "@/middleware";
import {
  ADMIN_JWT_SECRET_PREVIOUS_ENV_KEY,
  getAdminSessionCookieName,
  signAdminSessionToken,
  verifyAdminSessionToken,
} from "@/server/auth/admin-jwt";
import { getAuthenticatedAdmin } from "@/server/services/admin-auth.service";
import { GET as healthGet } from "@/app/api/health/route";
import { GET as liveGet } from "@/app/api/live/route";
import { GET as readyGet } from "@/app/api/ready/route";
import { GET as metricsGet } from "@/app/api/metrics/route";
import { POST as loginPost } from "@/app/api/admin/auth/login/route";
import { POST as logoutPost } from "@/app/api/admin/auth/logout/route";
import { GET as meGet } from "@/app/api/admin/me/route";
import { POST as changePasswordPost } from "@/app/api/admin/me/change-password/route";
import { GET as meSessionsGet } from "@/app/api/admin/me/sessions/route";
import { DELETE as meSessionDelete } from "@/app/api/admin/me/sessions/[sessionId]/route";
import { GET as overviewGet } from "@/app/api/admin/overview/route";
import {
  GET as usersGet,
  POST as usersPost,
} from "@/app/api/admin/users/route";
import { POST as usersBatchStatusPost } from "@/app/api/admin/users/batch-status/route";
import { POST as usersBatchRevokePost } from "@/app/api/admin/users/batch-revoke-sessions/route";
import {
  GET as userDetailGet,
  PATCH as userDetailPatch,
} from "@/app/api/admin/users/[userId]/route";
import { PATCH as userStatusPatch } from "@/app/api/admin/users/[userId]/status/route";
import { POST as userResetPasswordPost } from "@/app/api/admin/users/[userId]/reset-password/route";
import { DELETE as userSessionDelete } from "@/app/api/admin/users/[userId]/sessions/[sessionId]/route";
import { POST as userRevokeAllSessionsPost } from "@/app/api/admin/users/[userId]/sessions/revoke-all/route";
import { GET as auditLogsGet } from "@/app/api/admin/audit-logs/route";
import { GET as auditLogsExportGet } from "@/app/api/admin/audit-logs/export/route";
import {
  GET as adminsGet,
  POST as adminsPost,
} from "@/app/api/admin/admins/route";
import { PATCH as adminDetailPatch } from "@/app/api/admin/admins/[adminId]/route";
import { POST as adminResetPasswordPost } from "@/app/api/admin/admins/[adminId]/reset-password/route";
import { POST as adminRevokeSessionsPost } from "@/app/api/admin/admins/[adminId]/revoke-sessions/route";
import { GET as adminLogsGet } from "@/app/api/admin/admin-logs/route";
import { GET as adminLogsExportGet } from "@/app/api/admin/admin-logs/export/route";
import {
  GET as webhooksGet,
  POST as webhooksPost,
} from "@/app/api/admin/webhooks/route";
import {
  DELETE as webhookDelete,
  PATCH as webhookPatch,
} from "@/app/api/admin/webhooks/[webhookId]/route";
import { POST as webhookRotateSecretPost } from "@/app/api/admin/webhooks/[webhookId]/rotate-secret/route";
import { POST as webhookTestPost } from "@/app/api/admin/webhooks/[webhookId]/test/route";
import { GET as webhookDeliveriesGet } from "@/app/api/admin/webhooks/[webhookId]/deliveries/route";
import { POST as webhookDeliveryRetryPost } from "@/app/api/admin/webhooks/deliveries/[deliveryId]/retry/route";
import { GET as systemGet } from "@/app/api/admin/system/route";
import { POST as systemCleanupPost } from "@/app/api/admin/system/cleanup/route";
import * as adminSdk from "@/server/sdk";

const TEST_PORTAL_JWT_SECRET =
  "test-portal-secret-key-for-isolation-check-1234567890";
const TEST_ADMIN_JWT_SECRET =
  "test-admin-secret-key-strictly-different-0987654321";

function collectLeafKeys(
  obj: Record<string, unknown>,
  prefix = ""
): Array<{ path: string; value: string }> {
  const results: Array<{ path: string; value: string }> = [];
  for (const [key, val] of Object.entries(obj)) {
    const fullPath = prefix ? `${prefix}.${key}` : key;
    if (typeof val === "string") {
      results.push({ path: fullPath, value: val });
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      results.push(
        ...collectLeafKeys(val as Record<string, unknown>, fullPath)
      );
    }
  }
  return results;
}

function createAdminRequest(
  urlPath: string,
  options?: {
    method?: string;
    body?: unknown;
    cookieToken?: string;
    cookieName?: string;
    ip?: string;
    userAgent?: string;
    origin?: string;
    authorization?: string;
    rawBody?: string;
  }
): NextRequest {
  const url = `http://localhost:3001${urlPath}`;
  const headers = new Headers();
  if (options?.ip) {
    headers.set("x-forwarded-for", options.ip);
  }
  if (options?.userAgent) {
    headers.set("user-agent", options.userAgent);
  }
  if (options?.origin) {
    headers.set("origin", options.origin);
  }
  if (options?.authorization) {
    headers.set("authorization", options.authorization);
  }
  if (options?.cookieToken) {
    const cookieName = options.cookieName ?? getAdminSessionCookieName();
    headers.set("cookie", `${cookieName}=${options.cookieToken}`);
  }

  let bodyStr: string | undefined;
  if (options?.rawBody !== undefined) {
    bodyStr = options.rawBody;
    headers.set("content-type", "application/json");
  } else if (options?.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    headers.set("content-type", "application/json");
  }

  return new NextRequest(url, {
    method: options?.method ?? "GET",
    headers,
    body: bodyStr,
  });
}

function extractCookieValue(
  response: Response,
  cookieName = getAdminSessionCookieName()
): string | null {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) return null;
  const regex = new RegExp(`${cookieName}=([^;]+)`);
  const match = regex.exec(setCookie);
  return match?.[1] ?? null;
}

async function loginAsAdmin(
  email: string,
  password: string,
  opts?: { ip?: string; userAgent?: string }
): Promise<{
  token: string;
  adminId: string;
  role: string;
  sessionVersion: number;
}> {
  const res = await loginPost(
    createAdminRequest("/api/admin/auth/login", {
      method: "POST",
      body: { email, password },
      ip: opts?.ip ?? "10.10.0.1",
      userAgent:
        opts?.userAgent ??
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/126.0.0.0",
    }),
    undefined
  );
  const json = await res.json();
  expect(res.status).toBe(200);
  expect(json.ok).toBe(true);
  const token = extractCookieValue(res);
  expect(token).toBeTruthy();
  return {
    token: token!,
    adminId: json.data.admin.id,
    role: json.data.admin.role,
    sessionVersion: json.data.admin.sessionVersion,
  };
}

describe("管理后台（@account-system/admin）全量后端与跨端治理测试", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = "pglite://memory";
    process.env.REDIS_URL = "memory";
    process.env.TRUST_PROXY = "true";
    process.env.JWT_SECRET = TEST_PORTAL_JWT_SECRET;
    process.env.ADMIN_JWT_SECRET = TEST_ADMIN_JWT_SECRET;
    process.env.ADMIN_SESSION_COOKIE_NAME = "admin_session";
    process.env.CACHE_KEY_PREFIX = "acct_admin_test";
    resetServerEnvCache();
    clearMemoryCache();
    await ensureDatabaseReady();
  });

  afterAll(async () => {
    clearMemoryCache();
    await closeDatabase();
  });

  beforeEach(() => {
    // 清理限流与黑名单内存态，确保用例间相互独立
    clearMemoryCache();
  });

  it("1. 门户 JWT 与管理后台 JWT 严格隔离（密钥 + aud + role 三重隔离）", async () => {
    const [demoUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, DEMO_USER_SEED.email))
      .limit(1);
    const [demoAdmin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, DEMO_ADMIN_SEED.email))
      .limit(1);

    expect(demoUser).toBeDefined();
    expect(demoAdmin).toBeDefined();

    // 门户签发的 Token 无法通过后台验签
    const portalSigned = await signSessionToken({
      userId: demoUser.id,
      sessionVersion: demoUser.sessionVersion,
    });
    expect(await verifyAdminSessionToken(portalSigned.token)).toBeNull();

    // 门户 Token 放入 admin_session Cookie 访问后台受保护接口必须返回 401
    const meRes = await meGet(
      createAdminRequest("/api/admin/me", {
        cookieToken: portalSigned.token,
      }),
      undefined
    );
    expect(meRes.status).toBe(401);
    const meJson = await meRes.json();
    expect(meJson.error.code).toBe("UNAUTHORIZED");

    // 即使临时将两套密钥设为相同值，门户 Token 因缺少 aud="admin" 与 role 仍必须被拒绝
    const backupSecret = process.env.ADMIN_JWT_SECRET;
    try {
      process.env.ADMIN_JWT_SECRET = TEST_PORTAL_JWT_SECRET;
      expect(await verifyAdminSessionToken(portalSigned.token)).toBeNull();
    } finally {
      process.env.ADMIN_JWT_SECRET = backupSecret;
    }

    // 后台签发的 Token 也无法通过门户 verifySessionToken 验签
    const adminSigned = await signAdminSessionToken({
      adminId: demoAdmin.id,
      role: "super_admin",
      sessionVersion: demoAdmin.sessionVersion,
    });
    expect(await verifySessionToken(adminSigned.token)).toBeNull();
    const verifiedAdmin = await verifyAdminSessionToken(adminSigned.token);
    expect(verifiedAdmin?.aud).toBe("admin");
    expect(verifiedAdmin?.role).toBe("super_admin");
  });

  it("2. Edge Middleware 路由守卫：未登录深层回跳、拒绝门户 Token、已登录跳 /overview 与 X-Request-Id", async () => {
    // 未登录访问 /overview -> 302 跳 /login（不附带冗余 ?next=/overview）
    const unauthOverview = await middleware(createAdminRequest("/overview"));
    expect(unauthOverview.status).toBe(302);
    expect(new URL(unauthOverview.headers.get("location")!).pathname).toBe(
      "/login"
    );
    expect(
      new URL(unauthOverview.headers.get("location")!).searchParams.get("next")
    ).toBeNull();
    expect(unauthOverview.headers.get("x-request-id")).toBeTruthy();

    // 未登录访问深层路径 -> 302 携带经净化的 ?next=...
    const unauthDeep = await middleware(
      createAdminRequest("/users/12345?status=disabled")
    );
    expect(unauthDeep.status).toBe(302);
    const deepLoc = new URL(unauthDeep.headers.get("location")!);
    expect(deepLoc.pathname).toBe("/login");
    expect(deepLoc.searchParams.get("next")).toBe(
      "/users/12345?status=disabled"
    );

    // 携带门户 Token 访问 /system -> 拦截 302 回 /login 并清理无效 Cookie
    const portalSigned = await signSessionToken({
      userId: uuidv7(),
      sessionVersion: 1,
    });
    const portalCookieRes = await middleware(
      createAdminRequest("/system", { cookieToken: portalSigned.token })
    );
    expect(portalCookieRes.status).toBe(302);
    expect(new URL(portalCookieRes.headers.get("location")!).pathname).toBe(
      "/login"
    );

    // 已登录管理员访问 /login -> 302 跳 /overview；访问 /users -> 放行
    const adminSigned = await signAdminSessionToken({
      adminId: uuidv7(),
      role: "auditor",
      sessionVersion: 1,
    });
    const loginRedirect = await middleware(
      createAdminRequest("/login", { cookieToken: adminSigned.token })
    );
    expect(loginRedirect.status).toBe(302);
    expect(new URL(loginRedirect.headers.get("location")!).pathname).toBe(
      "/overview"
    );

    const passUsers = await middleware(
      createAdminRequest("/users", { cookieToken: adminSigned.token })
    );
    expect(passUsers.status).toBe(200);
    expect(passUsers.headers.get("x-request-id")).toBeTruthy();

    // Standalone 跨 Host 302 防 CSP 违例回归：保留真实 Host 与可信代理 X-Forwarded-Proto/Host，拦截非法 Host 注入
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      process.env.TRUST_PROXY = "false";
      const ipHostReq = new NextRequest("http://localhost:3001/users", {
        headers: {
          host: "127.0.0.1:3001",
          "x-forwarded-host": "spoofed.evil.example",
          "x-forwarded-proto": "https",
        },
      });
      const ipHostRes = await middleware(ipHostReq);
      expect(ipHostRes.status).toBe(302);
      expect(ipHostRes.headers.get("location")).toBe(
        "http://127.0.0.1:3001/login?next=%2Fusers"
      );

      // 非法 Host 注入字符安全回退至 request.url
      const badHostReq = new NextRequest("http://localhost:3001/users", {
        headers: { host: "evil.example/path@inject" },
      });
      const badHostRes = await middleware(badHostReq);
      expect(badHostRes.status).toBe(302);
      expect(badHostRes.headers.get("location")).toBe(
        "http://localhost:3001/login?next=%2Fusers"
      );

      // TRUST_PROXY=true 时优先采信反代首项 X-Forwarded-Proto / X-Forwarded-Host
      process.env.TRUST_PROXY = "true";
      const proxyReq = new NextRequest("http://localhost:3001/login", {
        headers: {
          host: "127.0.0.1:3001",
          "x-forwarded-proto": "https, http",
          "x-forwarded-host": "admin.corp.example, internal.local",
          cookie: `${getAdminSessionCookieName()}=${adminSigned.token}`,
        },
      });
      const proxyRes = await middleware(proxyReq);
      expect(proxyRes.status).toBe(302);
      expect(proxyRes.headers.get("location")).toBe(
        "https://admin.corp.example/overview"
      );
    } finally {
      if (prevTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
    }
  });

  it("3. 健康探针、登录防枚举与双维度限流（429 Retry-After）", async () => {
    const healthRes = await healthGet(createAdminRequest("/api/health"), undefined);
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.status).toBe("ok");
    expect(healthJson.db).toBe("up");
    expect(healthJson.redis).toBe("up");
    expect(healthJson.mode).toEqual({ db: "pglite", redis: "memory" });

    // 未知邮箱与错密均返回 401 INVALID_CREDENTIALS，并在第 6 次触发邮箱维度限流 429
    const unknownEmail = "nobody-exists@corp.example";
    for (let i = 0; i < 5; i += 1) {
      const failRes = await loginPost(
        createAdminRequest("/api/admin/auth/login", {
          method: "POST",
          body: { email: unknownEmail, password: "WrongPassword123!" },
          ip: `10.20.0.${i + 1}`,
        }),
        undefined
      );
      expect(failRes.status).toBe(401);
      const failJson = await failRes.json();
      expect(failJson.error.code).toBe("INVALID_CREDENTIALS");
    }

    const rateLimitedRes = await loginPost(
      createAdminRequest("/api/admin/auth/login", {
        method: "POST",
        body: { email: unknownEmail, password: "WrongPassword123!" },
        ip: "10.20.0.99",
      }),
      undefined
    );
    expect(rateLimitedRes.status).toBe(429);
    expect(rateLimitedRes.headers.get("retry-after")).toBeTruthy();
    const rlJson = await rateLimitedRes.json();
    expect(rlJson.error.code).toBe("RATE_LIMITED");
  });

  it("4. 管理员多端会话管理、禁踢当前端、自主改密重签并踢出其他端、退出登出黑名单", async () => {
    const sessionA = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      {
        ip: "10.30.0.1",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/126.0",
      }
    );
    const sessionB = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      {
        ip: "10.30.0.2",
        userAgent: "Mozilla/5.0 (Windows NT 10.0) Edg/126.0",
      }
    );

    const listRes = await meSessionsGet(
      createAdminRequest("/api/admin/me/sessions", {
        cookieToken: sessionA.token,
      }),
      undefined
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.data.totalActive).toBeGreaterThanOrEqual(2);
    expect(listJson.data.sessions[0].isCurrent).toBe(true);

    const currentSessionId = listJson.data.sessions[0].id as string;
    const otherSessionId = listJson.data.sessions.find(
      (s: { isCurrent: boolean }) => !s.isCurrent
    ).id as string;

    // 禁止踢出当前端
    const selfRevokeRes = await meSessionDelete(
      createAdminRequest(`/api/admin/me/sessions/${currentSessionId}`, {
        method: "DELETE",
        cookieToken: sessionA.token,
      }),
      { params: Promise.resolve({ sessionId: currentSessionId }) }
    );
    expect(selfRevokeRes.status).toBe(400);
    expect((await selfRevokeRes.json()).error.code).toBe(
      "CANNOT_REVOKE_CURRENT_SESSION"
    );

    // 成功踢出另一端，且另一端立即 401
    const revokeOtherRes = await meSessionDelete(
      createAdminRequest(`/api/admin/me/sessions/${otherSessionId}`, {
        method: "DELETE",
        cookieToken: sessionA.token,
      }),
      { params: Promise.resolve({ sessionId: otherSessionId }) }
    );
    expect(revokeOtherRes.status).toBe(200);
    expect(
      await cacheClient.exists(buildAdminRevokedTokenKey(otherSessionId))
    ).toBe(true);

    const kickedMeRes = await meGet(
      createAdminRequest("/api/admin/me", { cookieToken: sessionB.token }),
      undefined
    );
    expect(kickedMeRes.status).toBe(401);

    // 重新登录一端 C，演示自主改密后重签当前端 A、踢出旧 A 与 C
    const sessionC = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.30.0.3" }
    );

    // 错旧密码返回 400
    const badChangeRes = await changePasswordPost(
      createAdminRequest("/api/admin/me/change-password", {
        method: "POST",
        cookieToken: sessionA.token,
        body: {
          currentPassword: "WrongOldPassword1!",
          newPassword: "NewAdminPass456!",
          confirmPassword: "NewAdminPass456!",
        },
      }),
      undefined
    );
    expect(badChangeRes.status).toBe(400);
    expect((await badChangeRes.json()).error.code).toBe(
      "INVALID_CURRENT_PASSWORD"
    );

    const newPwd = "NewAdminPass456!";
    const okChangeRes = await changePasswordPost(
      createAdminRequest("/api/admin/me/change-password", {
        method: "POST",
        cookieToken: sessionA.token,
        body: {
          currentPassword: DEMO_ADMIN_SEED.password,
          newPassword: newPwd,
          confirmPassword: newPwd,
        },
      }),
      undefined
    );
    expect(okChangeRes.status).toBe(200);
    const refreshedToken = extractCookieValue(okChangeRes);
    expect(refreshedToken).toBeTruthy();

    // 旧 A 与其他端 C 均立即失效；新 Cookie 正常访问且 sessionVersion 已递增
    expect(
      (
        await meGet(
          createAdminRequest("/api/admin/me", { cookieToken: sessionA.token }),
          undefined
        )
      ).status
    ).toBe(401);
    expect(
      (
        await meGet(
          createAdminRequest("/api/admin/me", { cookieToken: sessionC.token }),
          undefined
        )
      ).status
    ).toBe(401);

    const refreshedMeRes = await meGet(
      createAdminRequest("/api/admin/me", { cookieToken: refreshedToken! }),
      undefined
    );
    expect(refreshedMeRes.status).toBe(200);
    const refreshedMeJson = await refreshedMeRes.json();
    expect(refreshedMeJson.data.admin.sessionVersion).toBeGreaterThan(
      sessionA.sessionVersion
    );

    // 审计日志严禁泄露新旧密码原文
    const logsAfterChange = await db.select().from(adminAuditLogs);
    const serializedLogs = JSON.stringify(logsAfterChange);
    expect(serializedLogs).not.toContain(newPwd);
    expect(serializedLogs).not.toContain(DEMO_ADMIN_SEED.password);

    // 改回原始种子密码，方便后续测试复用
    const restoreRes = await changePasswordPost(
      createAdminRequest("/api/admin/me/change-password", {
        method: "POST",
        cookieToken: refreshedToken!,
        body: {
          currentPassword: newPwd,
          newPassword: DEMO_ADMIN_SEED.password,
          confirmPassword: DEMO_ADMIN_SEED.password,
        },
      }),
      undefined
    );
    expect(restoreRes.status).toBe(200);
    const restoredToken = extractCookieValue(restoreRes)!;

    // 退出登录：清除 Cookie + 原 Token 立即失效
    const logoutRes = await logoutPost(
      createAdminRequest("/api/admin/auth/logout", {
        method: "POST",
        cookieToken: restoredToken,
      }),
      undefined
    );
    expect(logoutRes.status).toBe(200);
    expect(
      (
        await meGet(
          createAdminRequest("/api/admin/me", { cookieToken: restoredToken }),
          undefined
        )
      ).status
    ).toBe(401);
  });

  it("5. 三级 RBAC 权限隔离（403 FORBIDDEN）+ 防自我降权与最后一位超管保护不变量", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.40.0.1" }
    );

    // 超级管理员创建运营管理员与审计员
    const createOpsRes = await adminsPost(
      createAdminRequest("/api/admin/admins", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          email: "ops.admin@portal.io",
          displayName: "运营管理员A",
          password: "OpsAdminPass123!",
          role: "admin",
        },
      }),
      undefined
    );
    expect(createOpsRes.status).toBe(201);
    const opsAdminId = (await createOpsRes.json()).data.admin.id as string;

    // 重复邮箱返回 409 EMAIL_ALREADY_EXISTS
    const dupAdminRes = await adminsPost(
      createAdminRequest("/api/admin/admins", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          email: "ops.admin@portal.io",
          displayName: "重复管理员",
          password: "OpsAdminPass123!",
          role: "admin",
        },
      }),
      undefined
    );
    expect(dupAdminRes.status).toBe(409);
    expect((await dupAdminRes.json()).error.code).toBe("EMAIL_ALREADY_EXISTS");

    const createAuditorRes = await adminsPost(
      createAdminRequest("/api/admin/admins", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          email: "sec.auditor@portal.io",
          displayName: "安全审计员B",
          password: "AuditorPass123!",
          role: "auditor",
        },
      }),
      undefined
    );
    expect(createAuditorRes.status).toBe(201);

    const opsSession = await loginAsAdmin(
      "ops.admin@portal.io",
      "OpsAdminPass123!",
      { ip: "10.40.0.2" }
    );
    const auditorSession = await loginAsAdmin(
      "sec.auditor@portal.io",
      "AuditorPass123!",
      { ip: "10.40.0.3" }
    );

    // auditor 可读所有监控/列表接口，但被拒绝一切写操作（403 FORBIDDEN）
    expect(
      (
        await overviewGet(
          createAdminRequest("/api/admin/overview", {
            cookieToken: auditorSession.token,
          }),
          undefined
        )
      ).status
    ).toBe(200);
    expect(
      (
        await adminsGet(
          createAdminRequest("/api/admin/admins", {
            cookieToken: auditorSession.token,
          }),
          undefined
        )
      ).status
    ).toBe(200);

    const auditorCreateUserRes = await usersPost(
      createAdminRequest("/api/admin/users", {
        method: "POST",
        cookieToken: auditorSession.token,
        body: {
          email: "blocked.by.auditor@corp.example",
          displayName: "禁止创建",
          password: "UserPass123!",
        },
      }),
      undefined
    );
    expect(auditorCreateUserRes.status).toBe(403);
    expect((await auditorCreateUserRes.json()).error.code).toBe("FORBIDDEN");

    const auditorCleanupRes = await systemCleanupPost(
      createAdminRequest("/api/admin/system/cleanup", {
        method: "POST",
        cookieToken: auditorSession.token,
        body: {},
      }),
      undefined
    );
    expect(auditorCleanupRes.status).toBe(403);

    // admin 不可操作管理员管理与系统清理（403 FORBIDDEN）
    const opsCreateAdminRes = await adminsPost(
      createAdminRequest("/api/admin/admins", {
        method: "POST",
        cookieToken: opsSession.token,
        body: {
          email: "blocked.admin@portal.io",
          displayName: "越权创建",
          password: "AdminPass123!",
          role: "auditor",
        },
      }),
      undefined
    );
    expect(opsCreateAdminRes.status).toBe(403);

    const opsCleanupRes = await systemCleanupPost(
      createAdminRequest("/api/admin/system/cleanup", {
        method: "POST",
        cookieToken: opsSession.token,
        body: {},
      }),
      undefined
    );
    expect(opsCleanupRes.status).toBe(403);

    // 防自锁不变量 1：禁止自我禁用或自我降权
    const selfDisableRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${superAdmin.adminId}`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: { status: "disabled" },
      }),
      { params: Promise.resolve({ adminId: superAdmin.adminId }) }
    );
    expect(selfDisableRes.status).toBe(400);
    expect((await selfDisableRes.json()).error.code).toBe(
      "CANNOT_MODIFY_SELF_PRIVILEGE"
    );

    const selfDemoteRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${superAdmin.adminId}`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: { role: "admin" },
      }),
      { params: Promise.resolve({ adminId: superAdmin.adminId }) }
    );
    expect(selfDemoteRes.status).toBe(400);
    expect((await selfDemoteRes.json()).error.code).toBe(
      "CANNOT_MODIFY_SELF_PRIVILEGE"
    );

    // 防自锁不变量 2：模拟外部超管试图停用最后一位活跃超管（先升第 2 位超管，停用后再试）
    // 先新建第二位超管 B，由 B 停用 A 后，再临时把 A 置回 active，或直接验证：
    // 若 A 是唯一活跃超管，即使通过其他超管身份（构造临时非自身 operator）或 B 停用自身都会被挡；
    // 真实场景验证：新增超管 B -> A 停用 B（此时 A 成为唯一活跃超管）-> 尝试降权最后一个超管需通过服务校验
    const secondSuperRes = await adminsPost(
      createAdminRequest("/api/admin/admins", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          email: "super2@portal.io",
          displayName: "超管二号",
          password: "SuperTwoPass123!",
          role: "super_admin",
        },
      }),
      undefined
    );
    expect(secondSuperRes.status).toBe(201);
    const secondSuperId = (await secondSuperRes.json()).data.admin.id as string;

    // A 降权 B 为 admin（允许，因为 A 仍是活跃超管），且 B 活跃会话被立即吊销
    const secondSuperSession = await loginAsAdmin(
      "super2@portal.io",
      "SuperTwoPass123!",
      { ip: "10.40.0.4" }
    );
    const demoteSecondRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${secondSuperId}`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: { role: "admin" },
      }),
      { params: Promise.resolve({ adminId: secondSuperId }) }
    );
    expect(demoteSecondRes.status).toBe(200);
    // B 的旧 Token 立即失效（sessionVersion 递增 + 黑名单）
    expect(
      (
        await meGet(
          createAdminRequest("/api/admin/me", {
            cookieToken: secondSuperSession.token,
          }),
          undefined
        )
      ).status
    ).toBe(401);

    // 验证当系统只剩 1 名活跃 super_admin 时，从外部非自身视角降权/停用也触发 LAST_SUPER_ADMIN_PROTECTED
    const { updateAdminAccount } = await import(
      "@/server/services/admin-management.service"
    );
    await expect(
      updateAdminAccount({
        operator: {
          id: secondSuperId,
          email: "super2@portal.io",
          displayName: "超管二号",
          role: "super_admin",
          status: "active",
          sessionVersion: 2,
          loginCount: 1,
          lastLoginAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          sessionId: uuidv7(),
        },
        targetAdminId: superAdmin.adminId,
        input: { status: "disabled" },
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "LAST_SUPER_ADMIN_PROTECTED",
    });

    // 超管重置 opsAdmin 密码 + 强踢会话，opsAdmin 立即 401
    const resetOpsRes = await adminResetPasswordPost(
      createAdminRequest(`/api/admin/admins/${opsAdminId}/reset-password`, {
        method: "POST",
        cookieToken: superAdmin.token,
        body: { newPassword: "OpsResetPass999!" },
      }),
      { params: Promise.resolve({ adminId: opsAdminId }) }
    );
    expect(resetOpsRes.status).toBe(200);
    expect((await resetOpsRes.json()).data.revokedSessionsCount).toBeGreaterThanOrEqual(
      1
    );
    expect(
      (
        await meGet(
          createAdminRequest("/api/admin/me", { cookieToken: opsSession.token }),
          undefined
        )
      ).status
    ).toBe(401);

    // opsAdmin 用新密码重登，然后被超管一键强踢并停用
    const opsRelogin = await loginAsAdmin(
      "ops.admin@portal.io",
      "OpsResetPass999!",
      { ip: "10.40.0.5" }
    );
    const revokeOpsRes = await adminRevokeSessionsPost(
      createAdminRequest(`/api/admin/admins/${opsAdminId}/revoke-sessions`, {
        method: "POST",
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ adminId: opsAdminId }) }
    );
    expect(revokeOpsRes.status).toBe(200);
    expect((await revokeOpsRes.json()).data.revokedCount).toBeGreaterThanOrEqual(
      1
    );
    expect(
      (
        await meGet(
          createAdminRequest("/api/admin/me", { cookieToken: opsRelogin.token }),
          undefined
        )
      ).status
    ).toBe(401);

    // 停用 opsAdmin 后再登录返回 403 ADMIN_DISABLED
    const disableOpsRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${opsAdminId}`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: { status: "disabled" },
      }),
      { params: Promise.resolve({ adminId: opsAdminId }) }
    );
    expect(disableOpsRes.status).toBe(200);

    const disabledLoginRes = await loginPost(
      createAdminRequest("/api/admin/auth/login", {
        method: "POST",
        body: { email: "ops.admin@portal.io", password: "OpsResetPass999!" },
        ip: "10.40.0.6",
      }),
      undefined
    );
    expect(disabledLoginRes.status).toBe(403);
    expect((await disabledLoginRes.json()).error.code).toBe("ADMIN_DISABLED");
  });

  it("6. 后台代建企业邮箱用户与跨端实时治理联动（资料缓存 DEL + 门户黑名单写入 + 双侧审计）", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.50.0.1" }
    );

    // 后台代建支持企业/自定义邮箱
    const corpEmail = "alice.chen@enterprise-corp.internal";
    const createUserRes = await usersPost(
      createAdminRequest("/api/admin/users", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          email: corpEmail,
          displayName: "陈雅莉",
          password: "CorpUserPass123!",
          timezone: "Asia/Shanghai",
          bio: "企业内部测试账号",
          status: "active",
        },
      }),
      undefined
    );
    expect(createUserRes.status).toBe(201);
    const createdUser = (await createUserRes.json()).data.user;
    const userId = createdUser.id as string;
    expect(createdUser.email).toBe(corpEmail);

    // 重复邮箱 409
    const dupUserRes = await usersPost(
      createAdminRequest("/api/admin/users", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          email: corpEmail.toUpperCase(),
          displayName: "重复账号",
          password: "CorpUserPass123!",
        },
      }),
      undefined
    );
    expect(dupUserRes.status).toBe(409);
    expect((await dupUserRes.json()).error.code).toBe("EMAIL_ALREADY_EXISTS");

    // 检索：UUID 精确匹配 + 大小写不敏感邮箱模糊检索
    const byUuidRes = await usersGet(
      createAdminRequest(`/api/admin/users?search=${userId}`, {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(byUuidRes.status).toBe(200);
    const byUuidJson = await byUuidRes.json();
    expect(byUuidJson.data.users.map((u: { id: string }) => u.id)).toContain(
      userId
    );

    const bySearchRes = await usersGet(
      createAdminRequest("/api/admin/users?search=ALICE.CHEN&status=active", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect((await bySearchRes.json()).data.users.length).toBe(1);

    // 模拟门户侧已写入资料缓存 + 两条活跃会话 s1, s2
    const profileCacheKey = buildPortalProfileCacheKey(userId);
    await cacheClient.set(profileCacheKey, JSON.stringify({ id: userId }), 900);
    expect(await cacheClient.exists(profileCacheKey)).toBe(true);

    const s1 = uuidv7();
    const s2 = uuidv7();
    const expiresAt = new Date(Date.now() + 3_600_000);
    await db.insert(userSessions).values([
      {
        id: s1,
        userId,
        sessionVersion: 1,
        ipAddress: "198.51.100.1",
        userAgent: "Chrome/126",
        deviceLabel: "Chrome · Windows",
        deviceType: "desktop",
        expiresAt,
      },
      {
        id: s2,
        userId,
        sessionVersion: 1,
        ipAddress: "198.51.100.2",
        userAgent: "Safari/17",
        deviceLabel: "Safari · iOS",
        deviceType: "mobile",
        expiresAt,
      },
    ]);

    // 6.1 编辑用户资料 -> 立即 DEL 门户资料缓存
    const patchProfileRes = await userDetailPatch(
      createAdminRequest(`/api/admin/users/${userId}`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: {
          displayName: "陈雅莉（已核验）",
          timezone: "Asia/Tokyo",
          bio: "后台客服协助更新资料",
          avatarUrl: null,
          reason: "工单 #10086",
        },
      }),
      { params: Promise.resolve({ userId }) }
    );
    expect(patchProfileRes.status).toBe(200);
    expect((await patchProfileRes.json()).data.user.displayName).toBe(
      "陈雅莉（已核验）"
    );
    expect(await cacheClient.exists(profileCacheKey)).toBe(false);

    // 6.2 强踢单条会话 s1 -> 写门户黑名单 + 双侧审计
    const kickS1Res = await userSessionDelete(
      createAdminRequest(`/api/admin/users/${userId}/sessions/${s1}`, {
        method: "DELETE",
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ userId, sessionId: s1 }) }
    );
    expect(kickS1Res.status).toBe(200);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s1))).toBe(true);

    // 6.3 后台重置用户密码 -> 重新置入缓存 -> 触发缓存 DEL、s2 写黑名单、哈希可验证且日志不含明文
    await cacheClient.set(profileCacheKey, JSON.stringify({ id: userId }), 900);
    const resetPwd = "AdminResetSecret789!";
    const resetRes = await userResetPasswordPost(
      createAdminRequest(`/api/admin/users/${userId}/reset-password`, {
        method: "POST",
        cookieToken: superAdmin.token,
        body: { newPassword: resetPwd, reason: "用户申请工单重置" },
      }),
      { params: Promise.resolve({ userId }) }
    );
    expect(resetRes.status).toBe(200);
    const resetJson = await resetRes.json();
    expect(resetJson.data.reset).toBe(true);
    expect(resetJson.data.revokedSessionsCount).toBe(1);
    expect(await cacheClient.exists(profileCacheKey)).toBe(false);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s2))).toBe(true);

    const [userAfterReset] = await db
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    expect(userAfterReset.sessionVersion).toBe(2);
    expect(await verifyPassword(userAfterReset.passwordHash, resetPwd)).toBe(
      true
    );

    // 严禁任何一侧审计日志出现密码原文
    const [portalLogsAfterReset, adminLogsAfterReset] = await Promise.all([
      db
        .select()
        .from(securityAuditLogs)
        .where(eq(securityAuditLogs.userId, userId)),
      db.select().from(adminAuditLogs),
    ]);
    expect(JSON.stringify(portalLogsAfterReset)).not.toContain(resetPwd);
    expect(JSON.stringify(adminLogsAfterReset)).not.toContain(resetPwd);

    // 6.4 停用用户 -> 写入新会话 s3 与缓存 -> 停用后 s3 进黑名单、缓存被删、版本递增、双侧审计
    const s3 = uuidv7();
    await db.insert(userSessions).values({
      id: s3,
      userId,
      sessionVersion: 2,
      ipAddress: "198.51.100.3",
      userAgent: "Firefox/128",
      deviceLabel: "Firefox · Linux",
      deviceType: "desktop",
      expiresAt,
    });
    await cacheClient.set(profileCacheKey, JSON.stringify({ id: userId }), 900);

    const disableRes = await userStatusPatch(
      createAdminRequest(`/api/admin/users/${userId}/status`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: { status: "disabled", reason: "风控临时封禁" },
      }),
      { params: Promise.resolve({ userId }) }
    );
    expect(disableRes.status).toBe(200);
    const disableJson = await disableRes.json();
    expect(disableJson.data.user.status).toBe("disabled");
    expect(disableJson.data.user.sessionVersion).toBe(3);
    expect(disableJson.data.revokedSessionsCount).toBe(1);
    expect(await cacheClient.exists(profileCacheKey)).toBe(false);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s3))).toBe(true);

    // 恢复启用 + 强踢全端会话
    const enableRes = await userStatusPatch(
      createAdminRequest(`/api/admin/users/${userId}/status`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: { status: "active", reason: "核验解封" },
      }),
      { params: Promise.resolve({ userId }) }
    );
    expect(enableRes.status).toBe(200);
    expect((await enableRes.json()).data.user.status).toBe("active");

    const s4 = uuidv7();
    await db.insert(userSessions).values({
      id: s4,
      userId,
      sessionVersion: 3,
      ipAddress: "198.51.100.4",
      userAgent: "Chrome/126",
      deviceLabel: "Chrome · macOS",
      deviceType: "desktop",
      expiresAt,
    });
    await cacheClient.set(profileCacheKey, JSON.stringify({ id: userId }), 900);

    const revokeAllRes = await userRevokeAllSessionsPost(
      createAdminRequest(`/api/admin/users/${userId}/sessions/revoke-all`, {
        method: "POST",
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ userId }) }
    );
    expect(revokeAllRes.status).toBe(200);
    const revokeAllJson = await revokeAllRes.json();
    expect(revokeAllJson.data.revokedCount).toBe(1);
    expect(revokeAllJson.data.sessionVersion).toBe(4);
    expect(await cacheClient.exists(profileCacheKey)).toBe(false);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s4))).toBe(true);

    // 查看用户详情：返回完整资料、0 条活跃会话与全部双侧写入的安全日志
    const detailRes = await userDetailGet(
      createAdminRequest(`/api/admin/users/${userId}`, {
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ userId }) }
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.data.activeSessions.length).toBe(0);
    expect(detailJson.data.recentAuditLogs.length).toBeGreaterThanOrEqual(4);
  });

  it("7. 运营概览 14 日趋势、双侧审计联查筛选、系统监控脱敏与历史数据分批清理", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.60.0.1" }
    );

    const [demoUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, DEMO_USER_SEED.email))
      .limit(1);

    // 写入一条 24h 内登录失败安全日志用于告警统计校验
    await db.insert(securityAuditLogs).values({
      id: uuidv7(),
      userId: demoUser.id,
      eventType: "login_failed",
      status: "failure",
      ipAddress: "203.0.113.88",
      deviceLabel: "Chrome · Windows",
      detail: "模拟 24h 登录失败告警",
      createdAt: new Date(),
    });

    // 7.1 概览趋势校验
    const overviewRes = await overviewGet(
      createAdminRequest("/api/admin/overview", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()).data;
    expect(overview.totalUsers).toBeGreaterThanOrEqual(2);
    expect(overview.totalAdmins).toBeGreaterThanOrEqual(1);
    expect(overview.failedLogins24h).toBeGreaterThanOrEqual(1);
    expect(overview.registrationTrend).toHaveLength(14);
    expect(overview.recentSecurityAlerts.length).toBeGreaterThanOrEqual(1);
    expect(overview.recentAdminActions.length).toBeGreaterThanOrEqual(1);

    // 7.2 全站安全审计联查筛选
    const secLogRes = await auditLogsGet(
      createAdminRequest(
        `/api/admin/audit-logs?category=auth&status=failure&search=${encodeURIComponent(DEMO_USER_SEED.email)}`,
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(secLogRes.status).toBe(200);
    const secLogJson = await secLogRes.json();
    expect(secLogJson.data.total).toBeGreaterThanOrEqual(1);
    expect(secLogJson.data.logs[0].userEmail).toBe(DEMO_USER_SEED.email);
    expect(secLogJson.data.logs[0].userDisplayName).toBe(
      DEMO_USER_SEED.displayName
    );

    // 7.3 管理员操作审计联查筛选
    const adminLogRes = await adminLogsGet(
      createAdminRequest(
        "/api/admin/admin-logs?action=user_created&targetType=user",
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(adminLogRes.status).toBe(200);
    const adminLogJson = await adminLogRes.json();
    expect(adminLogJson.data.total).toBeGreaterThanOrEqual(1);
    expect(adminLogJson.data.logs[0].adminEmail).toBe(DEMO_ADMIN_SEED.email);

    // 7.4 系统监控与脱敏校验（严禁泄露任何密钥或数据库密码；独立后台容器缺省无 JWT_SECRET 时不误报）
    const prevJwtSecret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    let sysText = "";
    try {
      const sysRes = await systemGet(
        createAdminRequest("/api/admin/system", {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(sysRes.status).toBe(200);
      sysText = await sysRes.text();
    } finally {
      process.env.JWT_SECRET = prevJwtSecret;
    }
    expect(sysText).not.toContain(TEST_ADMIN_JWT_SECRET);
    expect(sysText).not.toContain(TEST_PORTAL_JWT_SECRET);
    expect(sysText).not.toContain("passwordHash");
    const sysJson = JSON.parse(sysText);
    expect(sysJson.data.health.status).toBe("ok");
    expect(sysJson.data.tables.users).toBeGreaterThanOrEqual(2);
    expect(sysJson.data.tables.adminUsers).toBeGreaterThanOrEqual(1);
    expect(sysJson.data.runtime.cacheKeyPrefix).toBe("acct_admin_test");
    const preflightCodes = [
      ...sysJson.data.preflight.errors,
      ...sysJson.data.preflight.warnings,
    ].map((issue: { code: string }) => issue.code);
    expect(preflightCodes).not.toContain("JWT_SECRET_TOO_SHORT");
    expect(preflightCodes).not.toContain("JWT_SECRET_PLACEHOLDER");

    // 7.5 构造超期历史数据并触发手动分批清理
    const expiredDate = new Date(Date.now() - 400 * 86_400_000);
    await Promise.all([
      db.insert(userSessions).values({
        id: uuidv7(),
        userId: demoUser.id,
        sessionVersion: 1,
        ipAddress: "127.0.0.1",
        userAgent: "OldUA",
        deviceLabel: "旧设备",
        deviceType: "unknown",
        createdAt: expiredDate,
        lastActiveAt: expiredDate,
        expiresAt: expiredDate,
      }),
      db.insert(adminSessions).values({
        id: uuidv7(),
        adminId: superAdmin.adminId,
        sessionVersion: 1,
        ipAddress: "127.0.0.1",
        userAgent: "OldAdminUA",
        deviceLabel: "旧管理端",
        deviceType: "unknown",
        createdAt: expiredDate,
        lastActiveAt: expiredDate,
        expiresAt: expiredDate,
      }),
      db.insert(securityAuditLogs).values({
        id: uuidv7(),
        userId: demoUser.id,
        eventType: "login_success",
        status: "success",
        ipAddress: "127.0.0.1",
        deviceLabel: "旧设备",
        detail: "超期安全审计",
        createdAt: expiredDate,
      }),
      db.insert(adminAuditLogs).values({
        id: uuidv7(),
        adminId: superAdmin.adminId,
        action: "admin_login_success",
        targetType: "admin",
        targetId: superAdmin.adminId,
        status: "success",
        ipAddress: "127.0.0.1",
        deviceLabel: "旧管理端",
        detail: "超期管理员审计",
        createdAt: expiredDate,
      }),
    ]);

    const cleanupRes = await systemCleanupPost(
      createAdminRequest("/api/admin/system/cleanup", {
        method: "POST",
        cookieToken: superAdmin.token,
        rawBody: "",
      }),
      undefined
    );
    expect(cleanupRes.status).toBe(200);
    const cleanupJson = await cleanupRes.json();
    expect(cleanupJson.data.result.deletedSessions).toBeGreaterThanOrEqual(1);
    expect(cleanupJson.data.result.deletedAuditLogs).toBeGreaterThanOrEqual(1);
    expect(
      cleanupJson.data.result.deletedAdminSessions
    ).toBeGreaterThanOrEqual(1);
    expect(
      cleanupJson.data.result.deletedAdminAuditLogs
    ).toBeGreaterThanOrEqual(1);
  });

  it("8. OpenAPI 3.1.0（v3.0.0）契约文档完整覆盖全部 35 路径、15 项新增操作、413/429、响应头、nextCursor 与 AdminApiErrorCode", () => {
    const specPath = path.resolve(__dirname, "../docs/openapi-admin.json");
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as {
      openapi: string;
      info: { version: string };
      paths: Record<
        string,
        Record<
          string,
          {
            parameters?: Array<{ name: string; schema?: Record<string, unknown> }>;
            requestBody?: {
              content?: {
                "application/json"?: {
                  schema?: {
                    minProperties?: number;
                    properties?: Record<string, Record<string, unknown>>;
                  };
                };
              };
            };
            responses?: Record<
              string,
              {
                $ref?: string;
                headers?: Record<string, { $ref?: string }>;
              }
            >;
          }
        >
      >;
      components: {
        headers: Record<string, unknown>;
        responses: Record<
          string,
          { headers?: Record<string, { $ref?: string }> }
        >;
        schemas: Record<string, Record<string, unknown>>;
      };
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.version).toBe("3.0.0");
    const expectedPathMethods: Record<string, string[]> = {
      "/api/health": ["get"],
      "/api/live": ["get"],
      "/api/ready": ["get"],
      "/api/metrics": ["get"],
      "/api/admin/auth/login": ["post"],
      "/api/admin/auth/logout": ["post"],
      "/api/admin/me": ["get"],
      "/api/admin/me/change-password": ["post"],
      "/api/admin/me/sessions": ["get"],
      "/api/admin/me/sessions/{sessionId}": ["delete"],
      "/api/admin/overview": ["get"],
      "/api/admin/users": ["get", "post"],
      "/api/admin/users/batch-status": ["post"],
      "/api/admin/users/batch-revoke-sessions": ["post"],
      "/api/admin/users/{userId}": ["get", "patch"],
      "/api/admin/users/{userId}/status": ["patch"],
      "/api/admin/users/{userId}/reset-password": ["post"],
      "/api/admin/users/{userId}/sessions/{sessionId}": ["delete"],
      "/api/admin/users/{userId}/sessions/revoke-all": ["post"],
      "/api/admin/audit-logs": ["get"],
      "/api/admin/audit-logs/export": ["get"],
      "/api/admin/admins": ["get", "post"],
      "/api/admin/admins/{adminId}": ["patch"],
      "/api/admin/admins/{adminId}/reset-password": ["post"],
      "/api/admin/admins/{adminId}/revoke-sessions": ["post"],
      "/api/admin/admin-logs": ["get"],
      "/api/admin/admin-logs/export": ["get"],
      "/api/admin/webhooks": ["get", "post"],
      "/api/admin/webhooks/{webhookId}": ["patch", "delete"],
      "/api/admin/webhooks/{webhookId}/rotate-secret": ["post"],
      "/api/admin/webhooks/{webhookId}/test": ["post"],
      "/api/admin/webhooks/{webhookId}/deliveries": ["get"],
      "/api/admin/webhooks/deliveries/{deliveryId}/retry": ["post"],
      "/api/admin/system": ["get"],
      "/api/admin/system/cleanup": ["post"],
    };

    expect(Object.keys(spec.paths)).toHaveLength(35);
    for (const [p, methods] of Object.entries(expectedPathMethods)) {
      const pathItem = spec.paths[p];
      expect(pathItem, `缺少路径契约: ${p}`).toBeDefined();
      expect(Object.keys(pathItem).sort()).toEqual([...methods].sort());

      // 校验不再存在空壳 SimpleSuccess 响应引用，且每个成功响应均声明标准响应头
      for (const method of methods) {
        const op = pathItem[method];
        expect(JSON.stringify(op.responses)).not.toContain("SimpleSuccess");
        const successResp = op.responses?.["200"] ?? op.responses?.["201"];
        expect(successResp?.headers?.["X-Request-Id"]?.$ref).toBe(
          "#/components/headers/X-Request-Id"
        );
        expect(successResp?.headers?.["Cache-Control"]?.$ref).toBe(
          "#/components/headers/Cache-Control"
        );
      }
    }

    // 校验全部 14 个 JSON 写入路由补齐 413 PAYLOAD_TOO_LARGE
    const jsonWriteRoutes: Array<[string, string]> = [
      ["/api/admin/auth/login", "post"],
      ["/api/admin/me/change-password", "post"],
      ["/api/admin/users", "post"],
      ["/api/admin/users/batch-status", "post"],
      ["/api/admin/users/batch-revoke-sessions", "post"],
      ["/api/admin/users/{userId}", "patch"],
      ["/api/admin/users/{userId}/status", "patch"],
      ["/api/admin/users/{userId}/reset-password", "post"],
      ["/api/admin/admins", "post"],
      ["/api/admin/admins/{adminId}", "patch"],
      ["/api/admin/admins/{adminId}/reset-password", "post"],
      ["/api/admin/webhooks", "post"],
      ["/api/admin/webhooks/{webhookId}", "patch"],
      ["/api/admin/system/cleanup", "post"],
    ];
    for (const [routePath, method] of jsonWriteRoutes) {
      expect(
        spec.paths[routePath][method].responses?.["413"]?.$ref,
        `${method.toUpperCase()} ${routePath} 缺少 413`
      ).toBe("#/components/responses/PayloadTooLargeError");
    }

    // 校验登录、自主改密与日志导出 429 限流及 Set-Cookie 响应头声明
    expect(
      spec.paths["/api/admin/auth/login"].post.responses?.["429"]?.$ref
    ).toBe("#/components/responses/RateLimitedError");
    expect(
      spec.paths["/api/admin/me/change-password"].post.responses?.["429"]?.$ref
    ).toBe("#/components/responses/RateLimitedError");
    expect(
      spec.paths["/api/admin/audit-logs/export"].get.responses?.["429"]?.$ref
    ).toBe("#/components/responses/RateLimitedError");
    expect(
      spec.paths["/api/admin/admin-logs/export"].get.responses?.["429"]?.$ref
    ).toBe("#/components/responses/RateLimitedError");
    for (const cookieRoute of [
      "/api/admin/auth/login",
      "/api/admin/auth/logout",
      "/api/admin/me/change-password",
    ]) {
      expect(
        spec.paths[cookieRoute].post.responses?.["200"]?.headers?.["Set-Cookie"]
          ?.$ref
      ).toBe("#/components/headers/Set-Cookie");
    }
    expect(
      spec.paths["/api/admin/me"].get.responses?.["401"]?.$ref
    ).toBe("#/components/responses/UnauthorizedError");
    expect(
      spec.paths["/api/admin/auth/login"].post.responses?.["401"]?.$ref
    ).toBe("#/components/responses/LoginUnauthorizedError");

    // 校验 components.headers 与响应头复用
    expect(Object.keys(spec.components.headers).sort()).toEqual([
      "Cache-Control",
      "Content-Disposition",
      "Retry-After",
      "Set-Cookie",
      "X-Request-Id",
    ]);
    expect(
      spec.components.responses.UnauthorizedError.headers?.["Set-Cookie"]?.$ref
    ).toBe("#/components/headers/Set-Cookie");
    expect(
      spec.components.responses.RateLimitedError.headers?.["Retry-After"]?.$ref
    ).toBe("#/components/headers/Retry-After");

    // 校验强类型 AdminApiErrorCode 枚举与 ApiError.$ref（含 v3 新增错误码）
    const errorCodeEnum = spec.components.schemas.AdminApiErrorCode
      ?.enum as string[];
    expect(Array.isArray(errorCodeEnum)).toBe(true);
    expect(errorCodeEnum).toEqual(
      expect.arrayContaining([
        "VALIDATION_ERROR",
        "INVALID_JSON",
        "INVALID_ID",
        "PAYLOAD_TOO_LARGE",
        "INVALID_CREDENTIALS",
        "INVALID_CURRENT_PASSWORD",
        "UNAUTHORIZED",
        "FORBIDDEN",
        "CSRF_FORBIDDEN",
        "ADMIN_DISABLED",
        "USER_NOT_FOUND",
        "ADMIN_NOT_FOUND",
        "SESSION_NOT_FOUND",
        "EMAIL_ALREADY_EXISTS",
        "CANNOT_MODIFY_SELF_PRIVILEGE",
        "LAST_SUPER_ADMIN_PROTECTED",
        "CANNOT_REVOKE_CURRENT_SESSION",
        "CLEANUP_IN_PROGRESS",
        "INVALID_CURSOR",
        "WEBHOOK_URL_FORBIDDEN",
        "WEBHOOK_NOT_FOUND",
        "WEBHOOK_DELIVERY_NOT_FOUND",
        "WEBHOOK_PING_FAILED",
        "RATE_LIMITED",
        "LOGIN_UPDATE_FAILED",
        "PASSWORD_CHANGE_FAILED",
        "INTERNAL_ERROR",
      ])
    );
    const apiErrorProps = (
      spec.components.schemas.ApiError.properties as {
        error: { properties: { code: { $ref?: string } } };
      }
    ).error.properties;
    expect(apiErrorProps.code.$ref).toBe(
      "#/components/schemas/AdminApiErrorCode"
    );

    // 校验 5 个游标分页端点均声明 cursor 参数与 400 响应，响应体包含 nextCursor
    for (const paginatedPath of [
      "/api/admin/users",
      "/api/admin/audit-logs",
      "/api/admin/admins",
      "/api/admin/admin-logs",
      "/api/admin/webhooks/{webhookId}/deliveries",
    ]) {
      const op = spec.paths[paginatedPath].get;
      expect(op.responses?.["400"]).toBeDefined();
      expect(
        op.parameters?.some((param) => param.name === "cursor"),
        `${paginatedPath} 缺少 cursor 查询参数`
      ).toBe(true);
    }
    for (const listEnvelopeName of [
      "AdminUserListEnvelope",
      "AdminGlobalSecurityLogListEnvelope",
      "AdminAccountListEnvelope",
      "AdminAuditLogListEnvelope",
      "WebhookDeliveryListEnvelope",
    ]) {
      const dataProps = (
        spec.components.schemas[listEnvelopeName].properties as {
          data: { properties: Record<string, unknown> };
        }
      ).data.properties;
      expect(
        dataProps.nextCursor,
        `${listEnvelopeName} 缺少 nextCursor`
      ).toBeDefined();
    }

    expect(
      spec.paths["/api/admin/users/{userId}"].get.responses?.["403"]
    ).toBeDefined();
    expect(
      spec.paths["/api/admin/auth/logout"].post.responses?.["403"]
    ).toBeDefined();
    expect(
      spec.paths["/api/admin/me/change-password"].post.responses?.["403"]
    ).toBeDefined();
    expect(
      spec.paths["/api/admin/me/change-password"].post.responses?.["404"]
    ).toBeDefined();
    expect(
      spec.paths["/api/admin/system/cleanup"].post.responses?.["409"]
    ).toBeDefined();
    expect(
      spec.paths["/api/admin/admins/{adminId}"].patch.requestBody?.content?.[
        "application/json"
      ]?.schema?.minProperties
    ).toBe(1);
    expect(
      spec.paths["/api/admin/auth/login"].post.requestBody?.content?.[
        "application/json"
      ]?.schema?.properties?.email?.maxLength
    ).toBe(255);
    expect(
      spec.paths["/api/admin/users"].post.requestBody?.content?.[
        "application/json"
      ]?.schema?.properties?.timezone
    ).toMatchObject({ minLength: 1, maxLength: 64 });
    expect(
      spec.paths["/api/admin/users/{userId}"].patch.requestBody?.content?.[
        "application/json"
      ]?.schema?.properties?.avatarUrl?.maxLength
    ).toBe(512);

    const auditEventParam = spec.paths["/api/admin/audit-logs"].get.parameters?.find(
      (param) => param.name === "eventType"
    );
    expect(Array.isArray(auditEventParam?.schema?.enum)).toBe(true);
    expect(spec.components.schemas.AdminProfile.required).toContain(
      "lastLoginAt"
    );
    expect(
      (
        spec.components.schemas.HealthStatus.properties as {
          latencyMs: { required: string[] };
        }
      ).latencyMs.required
    ).toEqual(["db", "redis"]);
    expect(
      (
        spec.components.schemas.AuditLogItem.properties as {
          eventType: { enum: string[] };
        }
      ).eventType.enum
    ).toHaveLength(9);
    expect(
      (
        spec.components.schemas.AdminGlobalSecurityLogItem.properties as {
          eventType: { enum: string[] };
        }
      ).eventType.enum
    ).toHaveLength(9);
    expect(spec.components.schemas.AdminDashboardOverviewEnvelope).toBeDefined();
    expect(spec.components.schemas.AdminSystemStatusEnvelope).toBeDefined();
    expect(spec.components.schemas.CleanupResult).toBeDefined();
    expect(spec.components.schemas.LivenessStatus).toBeDefined();
    expect(spec.components.schemas.ReadinessStatus).toBeDefined();
    expect(spec.components.schemas.UserIdentityItem).toBeDefined();
    expect(spec.components.schemas.WebhookEndpointItem).toBeDefined();
    expect(spec.components.schemas.WebhookDeliveryItem).toBeDefined();
    expect(spec.components.schemas.AdminBatchUserStatusEnvelope).toBeDefined();
    expect(
      spec.components.schemas.AdminBatchRevokeSessionsEnvelope
    ).toBeDefined();
  });

  it("9. 安全护栏验证：CSRF 跨站拦截、16KB 载荷防 DoS、非法 UUID/404 与 5 分钟活跃时间写削峰", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.70.0.1" }
    );

    // CSRF 跨站 Origin 拦截（403 CSRF_FORBIDDEN）
    const csrfRes = await usersPost(
      createAdminRequest("/api/admin/users", {
        method: "POST",
        cookieToken: superAdmin.token,
        origin: "https://evil.example.com",
        body: {
          email: "csrf@corp.example",
          displayName: "跨站测试",
          password: "UserPass123!",
        },
      }),
      undefined
    );
    expect(csrfRes.status).toBe(403);
    expect((await csrfRes.json()).error.code).toBe("CSRF_FORBIDDEN");

    // 超过 16KB 载荷触发 413 PAYLOAD_TOO_LARGE
    const oversizedRes = await usersPost(
      createAdminRequest("/api/admin/users", {
        method: "POST",
        cookieToken: superAdmin.token,
        rawBody: JSON.stringify({
          email: "big@corp.example",
          displayName: "超大载荷",
          password: "UserPass123!",
          bio: "x".repeat(20_000),
        }),
      }),
      undefined
    );
    expect(oversizedRes.status).toBe(413);
    expect((await oversizedRes.json()).error.code).toBe("PAYLOAD_TOO_LARGE");

    // 非法 UUID 返回 400 INVALID_ID，不存在的合法 UUID 返回 404 USER_NOT_FOUND
    const badIdRes = await userDetailGet(
      createAdminRequest("/api/admin/users/not-a-uuid", {
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ userId: "not-a-uuid" }) }
    );
    expect(badIdRes.status).toBe(400);
    expect((await badIdRes.json()).error.code).toBe("INVALID_ID");

    const missingId = uuidv7();
    const notFoundRes = await userDetailGet(
      createAdminRequest(`/api/admin/users/${missingId}`, {
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ userId: missingId }) }
    );
    expect(notFoundRes.status).toBe(404);
    expect((await notFoundRes.json()).error.code).toBe("USER_NOT_FOUND");

    // 校验 5 分钟写削峰节流键已在鉴权过程中自动写入
    const verified = await verifyAdminSessionToken(superAdmin.token);
    expect(verified).not.toBeNull();
    // 稍作等待以便非阻断 touchSessionLastActive 完成缓存写入
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      await cacheClient.exists(buildAdminSessionTouchKey(verified!.jti))
    ).toBe(true);
  });

  it("10. 401 自动清除失效 admin_session Cookie、单端吊销抗 Redis 丢键与 /me/sessions 统一 INVALID_ID", async () => {
    const cookieName = getAdminSessionCookieName();

    // 10.1 携带无效 Cookie 访问受保护接口 -> 401 且下发 Max-Age=0 清除 Cookie；无 Cookie 不下发 Set-Cookie
    const staleCookieRes = await meGet(
      createAdminRequest("/api/admin/me", {
        cookieToken: "stale.invalid.admin-jwt",
      }),
      undefined
    );
    expect(staleCookieRes.status).toBe(401);
    const staleSetCookie = staleCookieRes.headers.get("set-cookie") ?? "";
    expect(staleSetCookie).toContain(`${cookieName}=;`);
    expect(staleSetCookie).toMatch(/Max-Age=0/i);

    const noCookieRes = await meGet(
      createAdminRequest("/api/admin/me"),
      undefined
    );
    expect(noCookieRes.status).toBe(401);
    expect(noCookieRes.headers.get("set-cookie")).toBeNull();

    // 10.2 管理员单端下线后即便清空 Redis 缓存（模拟重启/LRU 驱逐），单次联查 admin_sessions.revoked_at 仍必须拒绝并返回 401 + 清 Cookie
    const sessA = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.80.0.1" }
    );
    const sessB = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.80.0.2" }
    );
    const verifiedB = await verifyAdminSessionToken(sessB.token);
    expect(verifiedB).not.toBeNull();

    const kickRes = await meSessionDelete(
      createAdminRequest(`/api/admin/me/sessions/${verifiedB!.jti}`, {
        method: "DELETE",
        cookieToken: sessA.token,
      }),
      { params: Promise.resolve({ sessionId: verifiedB!.jti }) }
    );
    expect(kickRes.status).toBe(200);

    // 清空内存缓存，彻底丢失 admin:revoked:{jti} 黑名单键
    clearMemoryCache();
    expect(
      await cacheClient.exists(buildAdminRevokedTokenKey(verifiedB!.jti))
    ).toBe(false);

    const revivedCheckRes = await meGet(
      createAdminRequest("/api/admin/me", { cookieToken: sessB.token }),
      undefined
    );
    expect(revivedCheckRes.status).toBe(401);
    expect(revivedCheckRes.headers.get("set-cookie") ?? "").toMatch(
      /Max-Age=0/i
    );

    // 10.3 登出后清空 Redis 同样不可复活
    const sessC = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.80.0.3" }
    );
    const logoutRes = await logoutPost(
      createAdminRequest("/api/admin/auth/logout", {
        method: "POST",
        cookieToken: sessC.token,
      }),
      undefined
    );
    expect(logoutRes.status).toBe(200);
    clearMemoryCache();

    const afterFlushLogoutCheck = await meGet(
      createAdminRequest("/api/admin/me", { cookieToken: sessC.token }),
      undefined
    );
    expect(afterFlushLogoutCheck.status).toBe(401);

    // 10.4 /api/admin/me/sessions/[sessionId] 统一使用 parseUuidPathParam 返回 400 INVALID_ID
    const badSessIdRes = await meSessionDelete(
      createAdminRequest("/api/admin/me/sessions/not-a-uuid", {
        method: "DELETE",
        cookieToken: sessA.token,
      }),
      { params: Promise.resolve({ sessionId: "not-a-uuid" }) }
    );
    expect(badSessIdRes.status).toBe(400);
    expect((await badSessIdRes.json()).error.code).toBe("INVALID_ID");
  });

  it("11. 超管自重置密码/自踢全端拦截 + 反向排除中间件守护自定义下游业务路由", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.81.0.1" }
    );

    // 11.1 PATCH /admins/[selfId] 携带 password 必须被拦截
    const selfPatchPwdRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${superAdmin.adminId}`, {
        method: "PATCH",
        cookieToken: superAdmin.token,
        body: { password: "SelfResetBlocked123!" },
      }),
      { params: Promise.resolve({ adminId: superAdmin.adminId }) }
    );
    expect(selfPatchPwdRes.status).toBe(400);
    expect((await selfPatchPwdRes.json()).error.code).toBe(
      "CANNOT_MODIFY_SELF_PRIVILEGE"
    );

    // 11.2 POST /admins/[selfId]/reset-password 必须被拦截
    const selfResetPwdRes = await adminResetPasswordPost(
      createAdminRequest(
        `/api/admin/admins/${superAdmin.adminId}/reset-password`,
        {
          method: "POST",
          cookieToken: superAdmin.token,
          body: { newPassword: "SelfResetBlocked123!" },
        }
      ),
      { params: Promise.resolve({ adminId: superAdmin.adminId }) }
    );
    expect(selfResetPwdRes.status).toBe(400);
    expect((await selfResetPwdRes.json()).error.code).toBe(
      "CANNOT_MODIFY_SELF_PRIVILEGE"
    );

    // 11.3 POST /admins/[selfId]/revoke-sessions 必须被拦截
    const selfRevokeAllRes = await adminRevokeSessionsPost(
      createAdminRequest(
        `/api/admin/admins/${superAdmin.adminId}/revoke-sessions`,
        {
          method: "POST",
          cookieToken: superAdmin.token,
        }
      ),
      { params: Promise.resolve({ adminId: superAdmin.adminId }) }
    );
    expect(selfRevokeAllRes.status).toBe(400);
    expect((await selfRevokeAllRes.json()).error.code).toBe(
      "CANNOT_MODIFY_SELF_PRIVILEGE"
    );

    // 11.4 反向排除中间件自动守护下游项目新增的任意业务管理路由，并放行静态资源与 API
    const customOrdersRes = await middleware(
      createAdminRequest("/orders/ord-10086?tab=refund")
    );
    expect(customOrdersRes.status).toBe(302);
    const customOrdersLoc = new URL(customOrdersRes.headers.get("location")!);
    expect(customOrdersLoc.pathname).toBe("/login");
    expect(customOrdersLoc.searchParams.get("next")).toBe(
      "/orders/ord-10086?tab=refund"
    );

    const rootUnauthRes = await middleware(createAdminRequest("/"));
    expect(rootUnauthRes.status).toBe(302);
    expect(
      new URL(rootUnauthRes.headers.get("location")!).searchParams.get("next")
    ).toBeNull();

    const staticAssetRes = await middleware(createAdminRequest("/favicon.ico"));
    expect(staticAssetRes.status).toBe(200);
  });

  it("12. apps/admin/src/server/sdk.ts 稳定导出、自定义业务审计动作、短缓存失效与清理互斥锁/maxBatches 截断", async () => {
    // 12.1 校验 Admin SDK 全部核心导出齐备
    expect(typeof adminSdk.createAdminAuthApiHandler).toBe("function");
    expect(typeof adminSdk.createAdminPublicApiHandler).toBe("function");
    expect(typeof adminSdk.getOptionalCurrentAdmin).toBe("function");
    expect(typeof adminSdk.requireCurrentAdmin).toBe("function");
    expect(typeof adminSdk.requireAdminRole).toBe("function");
    expect(typeof adminSdk.hasAdminPermission).toBe("function");
    expect(adminSdk.CORE_ADMIN_PERMISSIONS["users:write"]).toEqual([
      "super_admin",
      "admin",
    ]);
    expect(typeof adminSdk.recordAdminAuditLog).toBe("function");
    expect(typeof adminSdk.buildAdminCacheKey).toBe("function");
    expect(typeof adminSdk.parseJsonBody).toBe("function");
    expect(typeof adminSdk.parseQueryParams).toBe("function");
    expect(typeof adminSdk.parseUuidPathParam).toBe("function");
    expect(typeof adminSdk.AdminServiceError).toBe("function");
    expect(adminSdk.ADMIN_BRAND.name.length).toBeGreaterThan(0);
    expect(typeof adminSdk.logger.info).toBe("function");
    expect(typeof adminSdk.dispatchAccountEvent).toBe("function");
    expect(typeof adminSdk.verifyWebhookSignature).toBe("function");
    expect(typeof adminSdk.encodeKeysetCursor).toBe("function");
    expect(typeof adminSdk.decodeKeysetCursor).toBe("function");
    expect(typeof adminSdk.createBatchedExportStream).toBe("function");
    expect(typeof adminSdk.escapeCsvCell).toBe("function");
    expect(typeof adminSdk.recordAuthEventMetric).toBe("function");

    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.82.0.1" }
    );

    // 12.2 校验 getOptionalCurrentAdmin / requireCurrentAdmin / requireAdminRole / permission 包装器
    const sdkReq = createAdminRequest("/api/admin/custom-orders", {
      cookieToken: superAdmin.token,
    });
    const currentAdmin = await adminSdk.getOptionalCurrentAdmin(sdkReq);
    expect(currentAdmin?.id).toBe(superAdmin.adminId);
    const requiredAdmin = await adminSdk.requireCurrentAdmin(
      sdkReq,
      "system:write"
    );
    expect(requiredAdmin.role).toBe("super_admin");
    expect(() =>
      adminSdk.requireAdminRole({ role: "auditor" }, "users:write")
    ).toThrow(adminSdk.AdminServiceError);

    const customPermissionHandler = adminSdk.createAdminAuthApiHandler(
      "test/custom-orders",
      async ({ admin, requestId }) =>
        adminSdk.apiSuccess({ operator: admin.email }, { requestId }),
      { permission: "users:write" }
    );
    const permOkRes = await customPermissionHandler(sdkReq, undefined);
    expect(permOkRes.status).toBe(200);

    // 12.3 自定义下游业务审计动作与目标实体写入及筛选（含 UUID 搜索短路）
    const orderUuid = uuidv7();
    await adminSdk.recordAdminAuditLog({
      adminId: superAdmin.adminId,
      action: "order_refunded",
      targetType: "order",
      targetId: orderUuid,
      status: "success",
      ipAddress: "10.82.0.1",
      detail: "下游订单模块退款审批通过",
    });

    const customAuditRes = await adminLogsGet(
      createAdminRequest(
        `/api/admin/admin-logs?action=order_refunded&targetType=order&search=${orderUuid}`,
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(customAuditRes.status).toBe(200);
    const customAuditJson = await customAuditRes.json();
    expect(customAuditJson.data.total).toBe(1);
    expect(customAuditJson.data.logs[0]).toMatchObject({
      action: "order_refunded",
      actionLabel: "order_refunded",
      targetType: "order",
      targetId: orderUuid,
    });

    // 12.4 概览与表统计 20s 短缓存命中及管理员写操作自动失效
    const ovKey = buildAdminCacheKey("overview");
    const tsKey = buildAdminCacheKey("table_stats");
    expect(await cacheClient.exists(ovKey)).toBe(false);
    expect(await cacheClient.exists(tsKey)).toBe(false);

    const ovRes = await overviewGet(
      createAdminRequest("/api/admin/overview", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(ovRes.status).toBe(200);
    const sysRes = await systemGet(
      createAdminRequest("/api/admin/system", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(sysRes.status).toBe(200);
    expect(await cacheClient.exists(ovKey)).toBe(true);
    expect(await cacheClient.exists(tsKey)).toBe(true);

    // 12.5 清理互斥锁（409 CLEANUP_IN_PROGRESS）与 maxBatches 截断
    const lockKey = buildAdminCacheKey("lock", "cleanup");
    await cacheClient.set(lockKey, "external-holder", 60);
    const lockedRes = await systemCleanupPost(
      createAdminRequest("/api/admin/system/cleanup", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: { batchSize: 1, maxBatches: 1 },
      }),
      undefined
    );
    expect(lockedRes.status).toBe(409);
    expect((await lockedRes.json()).error.code).toBe("CLEANUP_IN_PROGRESS");

    await cacheClient.del(lockKey);

    const veryOldDate = new Date(Date.now() - 500 * 86_400_000);
    await db.insert(adminSessions).values(
      Array.from({ length: 3 }, () => ({
        id: uuidv7(),
        adminId: superAdmin.adminId,
        sessionVersion: 1,
        ipAddress: "127.0.0.1",
        userAgent: "CleanupBatchUA",
        deviceLabel: "旧管理端",
        deviceType: "unknown" as const,
        createdAt: veryOldDate,
        lastActiveAt: veryOldDate,
        expiresAt: veryOldDate,
      }))
    );

    const truncatedRes = await systemCleanupPost(
      createAdminRequest("/api/admin/system/cleanup", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: { batchSize: 1, maxBatches: 1 },
      }),
      undefined
    );
    expect(truncatedRes.status).toBe(200);
    const truncatedJson = await truncatedRes.json();
    expect(truncatedJson.data.result.deletedAdminSessions).toBe(1);
    expect(truncatedJson.data.result.truncated).toBe(true);
    // 清理任务完成后自动释放锁并删除统计短缓存
    expect(await cacheClient.exists(lockKey)).toBe(false);
    expect(await cacheClient.exists(ovKey)).toBe(false);
    expect(await cacheClient.exists(tsKey)).toBe(false);

    const finishRes = await systemCleanupPost(
      createAdminRequest("/api/admin/system/cleanup", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: { batchSize: 10, maxBatches: 5 },
      }),
      undefined
    );
    expect(finishRes.status).toBe(200);
    const finishJson = await finishRes.json();
    expect(finishJson.data.result.deletedAdminSessions).toBeGreaterThanOrEqual(2);
    expect(finishJson.data.result.truncated).toBe(false);
  });

  it("13. 双语词典 100% 对称、英文零 CJK 泄露、全量 AdminApiErrorCode / 预检码与审计详情过滤", () => {
    const zhLeaves = collectLeafKeys(
      zhDictionary as unknown as Record<string, unknown>
    );
    const enLeaves = collectLeafKeys(
      enDictionary as unknown as Record<string, unknown>
    );

    expect(zhLeaves.length).toBeGreaterThan(200);
    expect(zhLeaves.map((item) => item.path).sort()).toEqual(
      enLeaves.map((item) => item.path).sort()
    );

    for (const item of zhLeaves) {
      expect(item.value.trim().length, `zh 空白词条: ${item.path}`).toBeGreaterThan(
        0
      );
    }
    for (const item of enLeaves) {
      expect(item.value.trim().length, `en 空白词条: ${item.path}`).toBeGreaterThan(
        0
      );
      if (
        item.path !== "common.languageToggleShort" &&
        item.path !== "common.languageToggleTitle"
      ) {
        expect(
          /[\u4e00-\u9fa5]/.test(item.value),
          `英文词典泄露 CJK: ${item.path}`
        ).toBe(false);
      }
    }

    // 校验 getLocalizedApiError 覆盖 OpenAPI AdminApiErrorCode 全部真实错误码
    const specPath = path.resolve(__dirname, "../docs/openapi-admin.json");
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as {
      components: { schemas: { AdminApiErrorCode: { enum: string[] } } };
    };
    for (const code of spec.components.schemas.AdminApiErrorCode.enum) {
      const zhMsg = getLocalizedApiError(code, "__raw_fallback__", "zh");
      const enMsg = getLocalizedApiError(code, "__raw_fallback__", "en");
      expect(zhMsg, `zh 缺失错误码映射: ${code}`).not.toBe("__raw_fallback__");
      expect(enMsg, `en 缺失错误码映射: ${code}`).not.toBe("__raw_fallback__");
      expect(
        /[\u4e00-\u9fa5]/.test(enMsg),
        `en 错误码文案含中文: ${code}`
      ).toBe(false);
    }
    // 未知错误码在英文态遇到中文回退消息时应兜底为英文 INTERNAL_ERROR，不泄露中文
    expect(
      getLocalizedApiError("UNKNOWN_CUSTOM_CODE", "后端中文异常信息", "en")
    ).toBe(enDictionary.errors.apiCodes.INTERNAL_ERROR);
    expect(
      getLocalizedApiError("UNKNOWN_CUSTOM_CODE", "Safe English fallback", "en")
    ).toBe("Safe English fallback");

    // 校验 getLocalizedPreflightMessage 覆盖全量 20 项预检码（含新增运维与弱口令告警预检码）
    const allPreflightCodes: readonly PreflightCodeKey[] = [
      "JWT_SECRET_TOO_SHORT",
      "JWT_SECRET_PLACEHOLDER",
      "ADMIN_JWT_SECRET_TOO_SHORT",
      "ADMIN_JWT_SECRET_PLACEHOLDER",
      "ADMIN_JWT_SECRET_SAME_AS_USER",
      "DATABASE_URL_MISSING",
      "PRODUCTION_PGLITE_FORBIDDEN",
      "DATABASE_URL_INVALID",
      "REDIS_MEMORY_MODE",
      "SESSION_COOKIE_NAME_CONFLICT",
      "SERVER_ENV_INVALID",
      "ALLOWED_ORIGINS_INVALID",
      "DEMO_MODE_ENABLED_IN_PRODUCTION",
      "ADMIN_DEMO_MODE_ENABLED_IN_PRODUCTION",
      "SMTP_PASS_PLACEHOLDER",
      "WEBHOOK_ALLOW_PRIVATE_URLS_IN_PRODUCTION",
      "WEBHOOK_ENCRYPTION_KEY_WEAK",
      "METRICS_BEARER_TOKEN_WEAK",
      "HTTPS_WITHOUT_TRUST_PROXY",
      "ADMIN_INIT_PASSWORD_DEFAULT",
    ];
    for (const code of allPreflightCodes) {
      const zhMsg = getLocalizedPreflightMessage(code, "__raw__", "zh");
      const enMsg = getLocalizedPreflightMessage(code, "__raw__", "en");
      expect(zhMsg, `zh 缺失预检码映射: ${code}`).not.toBe("__raw__");
      expect(enMsg, `en 缺失预检码映射: ${code}`).not.toBe("__raw__");
      expect(enMsg).not.toBe(enDictionary.system.preflightUnknownIssue);
      expect(
        /[\u4e00-\u9fa5]/.test(enMsg),
        `en 预检文案含中文: ${code}`
      ).toBe(false);
    }
    expect(
      getLocalizedPreflightMessage("UNKNOWN_PREFLIGHT", "未翻译中文告警", "en")
    ).toBe(enDictionary.system.preflightUnknownIssue);

    // 校验 getLocalizedAuditDetail 英文态 CJK 过滤
    expect(getLocalizedAuditDetail("管理员停用账户", "zh")).toBe(
      "管理员停用账户"
    );
    expect(getLocalizedAuditDetail("管理员停用账户", "en")).toBeNull();
    expect(getLocalizedAuditDetail("Disabled account via ticket #9", "en")).toBe(
      "Disabled account via ticket #9"
    );
    expect(getLocalizedAuditDetail("   ", "zh")).toBeNull();
  });

  it("14. 并发超管 FOR UPDATE 竞态实测：双超管互禁/互降权零自锁 + 3+ 超管操作者失活拒绝", async () => {
    const superA = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.90.0.1" }
    );

    const createSuperBRes = await adminsPost(
      createAdminRequest("/api/admin/admins", {
        method: "POST",
        cookieToken: superA.token,
        body: {
          email: "race.super.b@portal.io",
          displayName: "竞态超管B",
          password: "RaceSuperBPass123!",
          role: "super_admin",
        },
      }),
      undefined
    );
    expect(createSuperBRes.status).toBe(201);
    const superBId = (await createSuperBRes.json()).data.admin.id as string;

    const superB = await loginAsAdmin(
      "race.super.b@portal.io",
      "RaceSuperBPass123!",
      { ip: "10.90.0.2" }
    );

    const countActiveSuperAdminsInDb = async (): Promise<number> => {
      const rows = await db
        .select({ id: adminUsers.id })
        .from(adminUsers)
        .where(
          and(
            eq(adminUsers.role, "super_admin"),
            eq(adminUsers.status, "active")
          )
        );
      return rows.length;
    };

    expect(await countActiveSuperAdminsInDb()).toBe(2);

    // 14.1 HTTP 路由层双活跃超管经 Promise.all 并发互相禁用：恰好 1 成功，另 1 被拦截（400 LAST_SUPER_ADMIN_PROTECTED 或 401 UNAUTHORIZED），活跃超管数永不归零
    const [disableBRes, disableARes] = await Promise.all([
      adminDetailPatch(
        createAdminRequest(`/api/admin/admins/${superBId}`, {
          method: "PATCH",
          cookieToken: superA.token,
          body: { status: "disabled" },
        }),
        { params: Promise.resolve({ adminId: superBId }) }
      ),
      adminDetailPatch(
        createAdminRequest(`/api/admin/admins/${superA.adminId}`, {
          method: "PATCH",
          cookieToken: superB.token,
          body: { status: "disabled" },
        }),
        { params: Promise.resolve({ adminId: superA.adminId }) }
      ),
    ]);

    const httpStatuses = [disableBRes.status, disableARes.status];
    expect(httpStatuses.filter((s) => s === 200)).toHaveLength(1);
    const blockedHttpRes =
      disableBRes.status === 200 ? disableARes : disableBRes;
    expect([400, 401]).toContain(blockedHttpRes.status);
    const blockedHttpJson = await blockedHttpRes.json();
    expect(
      blockedHttpRes.status === 400
        ? blockedHttpJson.error.code === "LAST_SUPER_ADMIN_PROTECTED"
        : blockedHttpJson.error.code === "UNAUTHORIZED"
    ).toBe(true);
    expect(await countActiveSuperAdminsInDb()).toBe(1);

    // 由胜出方恢复被停用方为活跃超管，再验证双超管均通过鉴权后直入事务层 FOR UPDATE 并发互禁与互降权
    const winnerAfterDisable =
      disableBRes.status === 200
        ? { token: superA.token, disabledId: superBId }
        : { token: superB.token, disabledId: superA.adminId };
    const restoreAfterDisableRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${winnerAfterDisable.disabledId}`, {
        method: "PATCH",
        cookieToken: winnerAfterDisable.token,
        body: { status: "active" },
      }),
      { params: Promise.resolve({ adminId: winnerAfterDisable.disabledId }) }
    );
    expect(restoreAfterDisableRes.status).toBe(200);
    expect(await countActiveSuperAdminsInDb()).toBe(2);

    const { updateAdminAccount } = await import(
      "@/server/services/admin-management.service"
    );
    const superA2 = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.90.0.3" }
    );
    const superB2 = await loginAsAdmin(
      "race.super.b@portal.io",
      "RaceSuperBPass123!",
      { ip: "10.90.0.4" }
    );
    const operatorA = await adminSdk.getOptionalCurrentAdmin(
      createAdminRequest("/api/admin/me", { cookieToken: superA2.token })
    );
    const operatorB = await adminSdk.getOptionalCurrentAdmin(
      createAdminRequest("/api/admin/me", { cookieToken: superB2.token })
    );
    expect(operatorA).not.toBeNull();
    expect(operatorB).not.toBeNull();

    // 14.2 事务层并发互降权实测（模拟双超管同时通过鉴权进入 db.transaction + ORDER BY id ASC FOR UPDATE；
    // 注：PGlite 单连接串行化事务，但完整验证双向锁定与主键排序防死锁不变量：必恰有 1 成功、1 返回 400 LAST_SUPER_ADMIN_PROTECTED）
    const [demoteBOutcome, demoteAOutcome] = await Promise.allSettled([
      updateAdminAccount({
        operator: operatorA!,
        targetAdminId: superBId,
        input: { role: "admin" },
      }),
      updateAdminAccount({
        operator: operatorB!,
        targetAdminId: superA2.adminId,
        input: { role: "admin" },
      }),
    ]);

    const demoteOutcomes = [demoteBOutcome, demoteAOutcome];
    expect(
      demoteOutcomes.filter((item) => item.status === "fulfilled")
    ).toHaveLength(1);
    const rejectedDemote = demoteOutcomes.find(
      (item): item is PromiseRejectedResult => item.status === "rejected"
    );
    expect(rejectedDemote?.reason).toMatchObject({
      status: 400,
      code: "LAST_SUPER_ADMIN_PROTECTED",
    });
    expect(await countActiveSuperAdminsInDb()).toBe(1);

    // 恢复双方均为 super_admin，并创建第 3 位超管 C 验证 3+ 超管操作者失活拦截
    const winnerAfterDemote =
      demoteBOutcome.status === "fulfilled"
        ? { token: superA2.token, demotedId: superBId }
        : { token: superB2.token, demotedId: superA2.adminId };
    const promoteBackRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${winnerAfterDemote.demotedId}`, {
        method: "PATCH",
        cookieToken: winnerAfterDemote.token,
        body: { role: "super_admin" },
      }),
      { params: Promise.resolve({ adminId: winnerAfterDemote.demotedId }) }
    );
    expect(promoteBackRes.status).toBe(200);

    const superA3 = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.90.0.5" }
    );
    const superB3 = await loginAsAdmin(
      "race.super.b@portal.io",
      "RaceSuperBPass123!",
      { ip: "10.90.0.6" }
    );

    const createSuperCRes = await adminsPost(
      createAdminRequest("/api/admin/admins", {
        method: "POST",
        cookieToken: superA3.token,
        body: {
          email: "race.super.c@portal.io",
          displayName: "竞态超管C",
          password: "RaceSuperCPass123!",
          role: "super_admin",
        },
      }),
      undefined
    );
    expect(createSuperCRes.status).toBe(201);
    const superCId = (await createSuperCRes.json()).data.admin.id as string;
    expect(await countActiveSuperAdminsInDb()).toBe(3);

    // 14.3 3+ 超管场景：B 先停用 A（此时活跃超管剩 B、C 共 2 位 > 1），模拟 A 排队中的事务唤醒后试图停用 C -> 必须被操作者活跃校验拦截 403 FORBIDDEN
    const disableAByBRes = await adminDetailPatch(
      createAdminRequest(`/api/admin/admins/${superA3.adminId}`, {
        method: "PATCH",
        cookieToken: superB3.token,
        body: { status: "disabled" },
      }),
      { params: Promise.resolve({ adminId: superA3.adminId }) }
    );
    expect(disableAByBRes.status).toBe(200);
    expect(await countActiveSuperAdminsInDb()).toBe(2);

    await expect(
      updateAdminAccount({
        operator: {
          id: superA3.adminId,
          email: DEMO_ADMIN_SEED.email,
          displayName: DEMO_ADMIN_SEED.displayName,
          role: "super_admin",
          status: "active",
          sessionVersion: superA3.sessionVersion,
          loginCount: 1,
          lastLoginAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          sessionId: uuidv7(),
        },
        targetAdminId: superCId,
        input: { status: "disabled" },
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });

    // 确认 C 完好未受影响，并恢复初始超管 A 为活跃状态、清理临时超管 B/C
    const [superCRow] = await db
      .select({ status: adminUsers.status, role: adminUsers.role })
      .from(adminUsers)
      .where(eq(adminUsers.id, superCId))
      .limit(1);
    expect(superCRow).toEqual({ status: "active", role: "super_admin" });

    expect(
      (
        await adminDetailPatch(
          createAdminRequest(`/api/admin/admins/${superA3.adminId}`, {
            method: "PATCH",
            cookieToken: superB3.token,
            body: { status: "active" },
          }),
          { params: Promise.resolve({ adminId: superA3.adminId }) }
        )
      ).status
    ).toBe(200);
    const superAFinal = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.90.0.7" }
    );
    for (const tempId of [superBId, superCId]) {
      expect(
        (
          await adminDetailPatch(
            createAdminRequest(`/api/admin/admins/${tempId}`, {
              method: "PATCH",
              cookieToken: superAFinal.token,
              body: { status: "disabled" },
            }),
            { params: Promise.resolve({ adminId: tempId }) }
          )
        ).status
      ).toBe(200);
    }
  });

  it("15. 边界与细分支全覆盖：游离 JWT 401、4 列表 offset 边界、UUID 短路、排序/筛选/404、/me/sessions 与改密限流 429", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.95.0.1" }
    );

    // 15.1 仅签发合法 JWT 但未在 admin_sessions 落库会话行 -> getAuthenticatedAdmin 严格拒绝返回 401 + Max-Age=0
    const orphanJwt = await signAdminSessionToken({
      adminId: superAdmin.adminId,
      role: "super_admin",
      sessionVersion: superAdmin.sessionVersion,
    });
    const orphanRes = await meGet(
      createAdminRequest("/api/admin/me", { cookieToken: orphanJwt.token }),
      undefined
    );
    expect(orphanRes.status).toBe(401);
    expect((await orphanRes.json()).error.code).toBe("UNAUTHORIZED");
    expect(orphanRes.headers.get("set-cookie") ?? "").toMatch(/Max-Age=0/i);

    // 15.2 四个分页列表端点的 offset=10000 (200) 与 offset=10001 (400 VALIDATION_ERROR) 边界校验
    const paginatedHandlers = [
      { path: "/api/admin/users", handler: usersGet },
      { path: "/api/admin/audit-logs", handler: auditLogsGet },
      { path: "/api/admin/admins", handler: adminsGet },
      { path: "/api/admin/admin-logs", handler: adminLogsGet },
    ] as const;

    for (const endpoint of paginatedHandlers) {
      const okOffsetRes = await endpoint.handler(
        createAdminRequest(`${endpoint.path}?limit=10&offset=10000`, {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(okOffsetRes.status, `${endpoint.path} offset=10000`).toBe(200);

      const badOffsetRes = await endpoint.handler(
        createAdminRequest(`${endpoint.path}?limit=10&offset=10001`, {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(badOffsetRes.status, `${endpoint.path} offset=10001`).toBe(400);
      expect((await badOffsetRes.json()).error.code).toBe("VALIDATION_ERROR");
    }

    // 15.3 UUID 精确检索短路：/api/admin/admins?search={uuid} 与 /api/admin/audit-logs?search={uuid}
    const adminByUuidRes = await adminsGet(
      createAdminRequest(`/api/admin/admins?search=${superAdmin.adminId}`, {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(adminByUuidRes.status).toBe(200);
    const adminByUuidJson = await adminByUuidRes.json();
    expect(adminByUuidJson.data.total).toBe(1);
    expect(adminByUuidJson.data.admins[0].id).toBe(superAdmin.adminId);

    const [demoUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, DEMO_USER_SEED.email))
      .limit(1);
    const targetedLogId = uuidv7();
    await db.insert(securityAuditLogs).values({
      id: targetedLogId,
      userId: demoUser.id,
      eventType: "login_success",
      status: "success",
      ipAddress: "198.51.100.77",
      deviceLabel: "Chrome · Linux",
      detail: "UUID exact lookup verification",
      createdAt: new Date(),
    });

    const auditByLogUuidRes = await auditLogsGet(
      createAdminRequest(`/api/admin/audit-logs?search=${targetedLogId}`, {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(auditByLogUuidRes.status).toBe(200);
    const auditByLogUuidJson = await auditByLogUuidRes.json();
    expect(auditByLogUuidJson.data.total).toBe(1);
    expect(auditByLogUuidJson.data.logs[0].id).toBe(targetedLogId);

    const auditByUserUuidRes = await auditLogsGet(
      createAdminRequest(`/api/admin/audit-logs?search=${demoUser.id}`, {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(auditByUserUuidRes.status).toBe(200);
    expect((await auditByUserUuidRes.json()).data.total).toBeGreaterThanOrEqual(
      1
    );

    // 15.4 /api/admin/users 的 sortBy=loginCount|lastLoginAt（含 NULLS LAST）+ sortOrder=asc + status=disabled + 缺失 404
    const createSortUser = async (
      email: string,
      displayName: string,
      status: "active" | "disabled"
    ) => {
      const res = await usersPost(
        createAdminRequest("/api/admin/users", {
          method: "POST",
          cookieToken: superAdmin.token,
          body: {
            email,
            displayName,
            password: "SortTestPass123!",
            status,
          },
        }),
        undefined
      );
      expect(res.status).toBe(201);
      return (await res.json()).data.user.id as string;
    };

    const highLoginUserId = await createSortUser(
      "sort.high@corp.example",
      "高频登录用户",
      "active"
    );
    const midLoginUserId = await createSortUser(
      "sort.mid@corp.example",
      "中频禁用用户",
      "disabled"
    );
    const neverLoginUserId = await createSortUser(
      "sort.never@corp.example",
      "从未登录用户",
      "active"
    );

    const olderLoginAt = new Date(Date.now() - 86_400_000);
    const newerLoginAt = new Date(Date.now() - 3_600_000);
    await Promise.all([
      db
        .update(users)
        .set({ loginCount: 42, lastLoginAt: newerLoginAt })
        .where(eq(users.id, highLoginUserId)),
      db
        .update(users)
        .set({ loginCount: 7, lastLoginAt: olderLoginAt })
        .where(eq(users.id, midLoginUserId)),
      db
        .update(users)
        .set({ loginCount: 0, lastLoginAt: null })
        .where(eq(users.id, neverLoginUserId)),
    ]);

    const sortLoginAscRes = await usersGet(
      createAdminRequest(
        "/api/admin/users?search=sort.&sortBy=loginCount&sortOrder=asc&limit=10",
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(sortLoginAscRes.status).toBe(200);
    const ascLoginCounts = (await sortLoginAscRes.json()).data.users.map(
      (u: { loginCount: number }) => u.loginCount
    );
    expect(ascLoginCounts).toEqual([0, 7, 42]);

    const sortLastLoginAscRes = await usersGet(
      createAdminRequest(
        "/api/admin/users?search=sort.&sortBy=lastLoginAt&sortOrder=asc&limit=10",
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(sortLastLoginAscRes.status).toBe(200);
    const ascLastLoginIds = (await sortLastLoginAscRes.json()).data.users.map(
      (u: { id: string }) => u.id
    );
    // ASC 与 DESC 均确保 NULLS LAST
    expect(ascLastLoginIds).toEqual([
      midLoginUserId,
      highLoginUserId,
      neverLoginUserId,
    ]);

    const sortLastLoginDescRes = await usersGet(
      createAdminRequest(
        "/api/admin/users?search=sort.&sortBy=lastLoginAt&sortOrder=desc&limit=10",
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(sortLastLoginDescRes.status).toBe(200);
    const descLastLoginIds = (await sortLastLoginDescRes.json()).data.users.map(
      (u: { id: string }) => u.id
    );
    expect(descLastLoginIds).toEqual([
      highLoginUserId,
      midLoginUserId,
      neverLoginUserId,
    ]);

    const disabledOnlyRes = await usersGet(
      createAdminRequest("/api/admin/users?status=disabled&limit=50", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(disabledOnlyRes.status).toBe(200);
    const disabledUsers = (await disabledOnlyRes.json()).data.users as Array<{
      id: string;
      status: string;
    }>;
    expect(disabledUsers.length).toBeGreaterThanOrEqual(1);
    expect(disabledUsers.every((u) => u.status === "disabled")).toBe(true);
    expect(disabledUsers.map((u) => u.id)).toContain(midLoginUserId);

    // 缺失用户 / 会话 404 分支
    const missingUuid = uuidv7();
    const missingSessUuid = uuidv7();
    expect(
      (
        await userDetailPatch(
          createAdminRequest(`/api/admin/users/${missingUuid}`, {
            method: "PATCH",
            cookieToken: superAdmin.token,
            body: { displayName: "不存在", timezone: "UTC", bio: "" },
          }),
          { params: Promise.resolve({ userId: missingUuid }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await userStatusPatch(
          createAdminRequest(`/api/admin/users/${missingUuid}/status`, {
            method: "PATCH",
            cookieToken: superAdmin.token,
            body: { status: "disabled" },
          }),
          { params: Promise.resolve({ userId: missingUuid }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await userResetPasswordPost(
          createAdminRequest(`/api/admin/users/${missingUuid}/reset-password`, {
            method: "POST",
            cookieToken: superAdmin.token,
            body: { newPassword: "ValidResetPass123!" },
          }),
          { params: Promise.resolve({ userId: missingUuid }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await userRevokeAllSessionsPost(
          createAdminRequest(
            `/api/admin/users/${missingUuid}/sessions/revoke-all`,
            {
              method: "POST",
              cookieToken: superAdmin.token,
            }
          ),
          { params: Promise.resolve({ userId: missingUuid }) }
        )
      ).status
    ).toBe(404);
    const missingUserSessRes = await userSessionDelete(
      createAdminRequest(
        `/api/admin/users/${highLoginUserId}/sessions/${missingSessUuid}`,
        {
          method: "DELETE",
          cookieToken: superAdmin.token,
        }
      ),
      { params: Promise.resolve({ userId: highLoginUserId, sessionId: missingSessUuid }) }
    );
    expect(missingUserSessRes.status).toBe(404);
    expect((await missingUserSessRes.json()).error.code).toBe(
      "SESSION_NOT_FOUND"
    );

    // 15.5 /api/admin/me/sessions 缺失/他人/已吊销会话 404（防越权 IDOR）
    const auditorOther = await loginAsAdmin(
      "sec.auditor@portal.io",
      "AuditorPass123!",
      { ip: "10.95.0.2" }
    );
    const auditorPayload = await verifyAdminSessionToken(auditorOther.token);
    expect(auditorPayload).not.toBeNull();

    const revokeMissingMeSess = await meSessionDelete(
      createAdminRequest(`/api/admin/me/sessions/${missingSessUuid}`, {
        method: "DELETE",
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ sessionId: missingSessUuid }) }
    );
    expect(revokeMissingMeSess.status).toBe(404);
    expect((await revokeMissingMeSess.json()).error.code).toBe(
      "SESSION_NOT_FOUND"
    );

    // 尝试删除其他管理员的活跃会话 ID -> 404 SESSION_NOT_FOUND（不泄露存在性）
    const revokeOtherAdminSess = await meSessionDelete(
      createAdminRequest(`/api/admin/me/sessions/${auditorPayload!.jti}`, {
        method: "DELETE",
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ sessionId: auditorPayload!.jti }) }
    );
    expect(revokeOtherAdminSess.status).toBe(404);
    expect((await revokeOtherAdminSess.json()).error.code).toBe(
      "SESSION_NOT_FOUND"
    );

    // 重复删除本人已吊销会话 -> 404 SESSION_NOT_FOUND
    const extraOwnSession = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.95.0.3" }
    );
    const extraOwnPayload = await verifyAdminSessionToken(extraOwnSession.token);
    expect(
      (
        await meSessionDelete(
          createAdminRequest(`/api/admin/me/sessions/${extraOwnPayload!.jti}`, {
            method: "DELETE",
            cookieToken: superAdmin.token,
          }),
          { params: Promise.resolve({ sessionId: extraOwnPayload!.jti }) }
        )
      ).status
    ).toBe(200);
    const revokeAlreadyRevoked = await meSessionDelete(
      createAdminRequest(`/api/admin/me/sessions/${extraOwnPayload!.jti}`, {
        method: "DELETE",
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ sessionId: extraOwnPayload!.jti }) }
    );
    expect(revokeAlreadyRevoked.status).toBe(404);
    expect((await revokeAlreadyRevoked.json()).error.code).toBe(
      "SESSION_NOT_FOUND"
    );

    // 15.6 POST /api/admin/me/change-password 同密码 400、确认不匹配 400 与双维度限流 429
    const samePwdRes = await changePasswordPost(
      createAdminRequest("/api/admin/me/change-password", {
        method: "POST",
        cookieToken: superAdmin.token,
        ip: "10.95.0.10",
        body: {
          currentPassword: DEMO_ADMIN_SEED.password,
          newPassword: DEMO_ADMIN_SEED.password,
          confirmPassword: DEMO_ADMIN_SEED.password,
        },
      }),
      undefined
    );
    expect(samePwdRes.status).toBe(400);
    const samePwdJson = await samePwdRes.json();
    expect(samePwdJson.error.code).toBe("VALIDATION_ERROR");
    expect(samePwdJson.error.fieldErrors?.newPassword).toBeTruthy();

    const mismatchPwdRes = await changePasswordPost(
      createAdminRequest("/api/admin/me/change-password", {
        method: "POST",
        cookieToken: superAdmin.token,
        ip: "10.95.0.10",
        body: {
          currentPassword: DEMO_ADMIN_SEED.password,
          newPassword: "DifferentPass123!",
          confirmPassword: "OtherConfirmPass123!",
        },
      }),
      undefined
    );
    expect(mismatchPwdRes.status).toBe(400);
    const mismatchPwdJson = await mismatchPwdRes.json();
    expect(mismatchPwdJson.error.code).toBe("VALIDATION_ERROR");
    expect(mismatchPwdJson.error.fieldErrors?.confirmPassword).toBeTruthy();

    // 连续 5 次携带错误当前密码请求改密触发主体维度 5 次/300s 滑动窗口上限，第 6 次返回 429 RATE_LIMITED + Retry-After
    clearMemoryCache();
    for (let i = 0; i < 5; i += 1) {
      const attemptRes = await changePasswordPost(
        createAdminRequest("/api/admin/me/change-password", {
          method: "POST",
          cookieToken: superAdmin.token,
          ip: `10.95.1.${i + 1}`,
          body: {
            currentPassword: "WrongCurrentPass999!",
            newPassword: "NextStrongPass123!",
            confirmPassword: "NextStrongPass123!",
          },
        }),
        undefined
      );
      expect(attemptRes.status).toBe(400);
      expect((await attemptRes.json()).error.code).toBe(
        "INVALID_CURRENT_PASSWORD"
      );
    }

    const changePwdRateLimitedRes = await changePasswordPost(
      createAdminRequest("/api/admin/me/change-password", {
        method: "POST",
        cookieToken: superAdmin.token,
        ip: "10.95.1.99",
        body: {
          currentPassword: "WrongCurrentPass999!",
          newPassword: "NextStrongPass123!",
          confirmPassword: "NextStrongPass123!",
        },
      }),
      undefined
    );
    expect(changePwdRateLimitedRes.status).toBe(429);
    expect(changePwdRateLimitedRes.headers.get("retry-after")).toBeTruthy();
    expect((await changePwdRateLimitedRes.json()).error.code).toBe(
      "RATE_LIMITED"
    );
  });

  it("16. 四列表 Keyset 游标分页无重无漏（含 users.lastLoginAt NULLS LAST 边界）与非法/失配游标 400 INVALID_CURSOR", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.96.0.1" }
    );

    // 创建 5 名带不同 loginCount / lastLoginAt（含 2 名从未登录 NULL）的专属游标测试用户
    const cursorTag = "keyset.v3";
    const createdIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await usersPost(
        createAdminRequest("/api/admin/users", {
          method: "POST",
          cookieToken: superAdmin.token,
          body: {
            email: `${cursorTag}.u${i}@corp.example`,
            displayName: `游标测试用户${i}`,
            password: "KeysetPass123!",
            status: "active",
          },
        }),
        undefined
      );
      expect(res.status).toBe(201);
      createdIds.push((await res.json()).data.user.id as string);
    }

    const baseTime = Date.now() - 10_000_000;
    await Promise.all([
      db
        .update(users)
        .set({ loginCount: 5, lastLoginAt: new Date(baseTime + 1_000) })
        .where(eq(users.id, createdIds[0])),
      db
        .update(users)
        .set({ loginCount: 5, lastLoginAt: new Date(baseTime + 2_000) })
        .where(eq(users.id, createdIds[1])),
      db
        .update(users)
        .set({ loginCount: 12, lastLoginAt: new Date(baseTime + 3_000) })
        .where(eq(users.id, createdIds[2])),
      db
        .update(users)
        .set({ loginCount: 0, lastLoginAt: null })
        .where(eq(users.id, createdIds[3])),
      db
        .update(users)
        .set({ loginCount: 0, lastLoginAt: null })
        .where(eq(users.id, createdIds[4])),
    ]);

    const collectAllUserPages = async (
      sortBy: "createdAt" | "lastLoginAt" | "loginCount",
      sortOrder: "asc" | "desc"
    ): Promise<string[]> => {
      const ids: string[] = [];
      let cursor: string | null = null;
      let guard = 0;
      while (guard < 20) {
        guard += 1;
        const qs = new URLSearchParams({
          search: cursorTag,
          sortBy,
          sortOrder,
          limit: "2",
        });
        if (cursor) {
          qs.set("cursor", cursor);
        }
        const res = await usersGet(
          createAdminRequest(`/api/admin/users?${qs.toString()}`, {
            cookieToken: superAdmin.token,
          }),
          undefined
        );
        expect(res.status).toBe(200);
        const json = await res.json();
        const pageUsers = json.data.users as Array<{ id: string }>;
        ids.push(...pageUsers.map((u) => u.id));
        if (!json.data.hasMore) {
          expect(json.data.nextCursor).toBeNull();
          break;
        }
        expect(typeof json.data.nextCursor).toBe("string");
        cursor = json.data.nextCursor as string;
      }
      return ids;
    };

    // 校验 4 种排序组合（特别是 lastLoginAt ASC/DESC 跨非 NULL 与多个 NULL 分区）100% 无重无漏且与全量顺序完全一致
    for (const [sortBy, sortOrder] of [
      ["createdAt", "desc"],
      ["loginCount", "asc"],
      ["lastLoginAt", "desc"],
      ["lastLoginAt", "asc"],
    ] as const) {
      const fullRes = await usersGet(
        createAdminRequest(
          `/api/admin/users?search=${cursorTag}&sortBy=${sortBy}&sortOrder=${sortOrder}&limit=50`,
          { cookieToken: superAdmin.token }
        ),
        undefined
      );
      const expectedIds = (
        (await fullRes.json()).data.users as Array<{ id: string }>
      ).map((u) => u.id);
      expect(expectedIds).toHaveLength(5);

      const keysetIds = await collectAllUserPages(sortBy, sortOrder);
      expect(keysetIds).toEqual(expectedIds);
      expect(new Set(keysetIds).size).toBe(5);
    }

    // 校验其他 3 个列表（audit-logs / admin-logs / admins）游标分页完整无重无漏
    const walkTimestampCursor = async (
      endpointPath: string,
      handler: typeof auditLogsGet | typeof adminLogsGet | typeof adminsGet,
      listField: "logs" | "admins"
    ) => {
      const fullRes = await handler(
        createAdminRequest(`${endpointPath}?limit=100`, {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(fullRes.status).toBe(200);
      const fullJson = await fullRes.json();
      const expectedIds = (
        fullJson.data[listField] as Array<{ id: string }>
      ).map((row) => row.id);
      expect(expectedIds.length).toBeGreaterThanOrEqual(3);

      const collected: string[] = [];
      let cursor: string | null = null;
      let rounds = 0;
      while (rounds < 50 && collected.length < expectedIds.length) {
        rounds += 1;
        const qs = new URLSearchParams({ limit: "2" });
        if (cursor) qs.set("cursor", cursor);
        const pageRes = await handler(
          createAdminRequest(`${endpointPath}?${qs.toString()}`, {
            cookieToken: superAdmin.token,
          }),
          undefined
        );
        expect(pageRes.status).toBe(200);
        const pageJson = await pageRes.json();
        const items = pageJson.data[listField] as Array<{ id: string }>;
        collected.push(...items.map((item) => item.id));
        if (!pageJson.data.hasMore) {
          expect(pageJson.data.nextCursor).toBeNull();
          break;
        }
        cursor = pageJson.data.nextCursor as string;
      }

      expect(collected.slice(0, expectedIds.length)).toEqual(expectedIds);
      expect(new Set(collected).size).toBe(collected.length);
    };

    await walkTimestampCursor("/api/admin/audit-logs", auditLogsGet, "logs");
    await walkTimestampCursor("/api/admin/admin-logs", adminLogsGet, "logs");
    await walkTimestampCursor("/api/admin/admins", adminsGet, "admins");

    // 校验非法游标与排序上下文失配游标统一返回 400 INVALID_CURSOR
    const badCursorRes = await usersGet(
      createAdminRequest("/api/admin/users?cursor=!!!not-base64!!!", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(badCursorRes.status).toBe(400);
    expect((await badCursorRes.json()).error.code).toBe("INVALID_CURSOR");

    const mismatchedCursor = encodeKeysetCursor({
      sortBy: "createdAt",
      sortOrder: "desc",
      value: new Date(),
      id: createdIds[0],
    });
    const mismatchRes = await usersGet(
      createAdminRequest(
        `/api/admin/users?sortBy=loginCount&sortOrder=asc&cursor=${encodeURIComponent(mismatchedCursor)}`,
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(mismatchRes.status).toBe(400);
    expect((await mismatchRes.json()).error.code).toBe("INVALID_CURSOR");

    for (const [ep, fn] of [
      ["/api/admin/audit-logs", auditLogsGet],
      ["/api/admin/admin-logs", adminLogsGet],
      ["/api/admin/admins", adminsGet],
    ] as const) {
      const invalidRes = await fn(
        createAdminRequest(`${ep}?cursor=corrupted_cursor_token`, {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(invalidRes.status, ep).toBe(400);
      expect((await invalidRes.json()).error.code).toBe("INVALID_CURSOR");
    }
  });

  it("17. 安全与操作审计日志流式导出（UTF-8 BOM + CSV 公式注入防线 + JSONL + 独立导出限流 429 + 审计留痕）", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.97.0.1" }
    );

    // 写入含 OWASP CSV 公式注入载荷的安全日志与管理员操作日志
    const [demoUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, DEMO_USER_SEED.email))
      .limit(1);

    const formulaTag = "EXPORT_CSV_FORMULA_GUARD";
    await db.insert(securityAuditLogs).values([
      {
        id: uuidv7(),
        userId: demoUser.id,
        eventType: "login_failed",
        status: "failure",
        ipAddress: "198.51.100.201",
        deviceLabel: "+1+1 Browser",
        detail: `=CMD|' /C calc'!A0 ${formulaTag}`,
        createdAt: new Date(),
      },
      {
        id: uuidv7(),
        userId: demoUser.id,
        eventType: "profile_updated",
        status: "success",
        ipAddress: "198.51.100.202",
        deviceLabel: "@SUM(1,2)",
        detail: `+1+1,${formulaTag}`,
        createdAt: new Date(),
      },
    ]);

    await adminAuditRepositoryRecordForTest(
      superAdmin.adminId,
      `=HYPERLINK("http://evil.example","${formulaTag}")`
    );

    // 17.1 非法 format 校验返回 400 VALIDATION_ERROR
    const badFormatRes = await auditLogsExportGet(
      createAdminRequest("/api/admin/audit-logs/export?format=xlsx", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(badFormatRes.status).toBe(400);
    expect((await badFormatRes.json()).error.code).toBe("VALIDATION_ERROR");

    // 17.2 安全日志 CSV 流式导出：UTF-8 BOM 原始字节（0xEF 0xBB 0xBF）+ 响应头 + 公式注入前置单引号中和
    const secCsvRes = await auditLogsExportGet(
      createAdminRequest(
        `/api/admin/audit-logs/export?format=csv&search=${formulaTag}`,
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(secCsvRes.status).toBe(200);
    expect(secCsvRes.headers.get("content-type")).toBe(
      "text/csv; charset=utf-8"
    );
    expect(secCsvRes.headers.get("content-disposition")).toMatch(
      /^attachment; filename="security-audit-logs-\d{4}-\d{2}-\d{2}\.csv"$/
    );
    expect(secCsvRes.headers.get("x-request-id")).toBeTruthy();
    expect(secCsvRes.headers.get("cache-control")).toBe("no-store");

    // Fetch Response.text() 按 WHATWG 规范会自动剥离前导 BOM，须直接检验原始字节流
    const secCsvBuf = Buffer.from(await secCsvRes.arrayBuffer());
    expect(Array.from(secCsvBuf.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const secCsvText = secCsvBuf.toString("utf8");
    expect(secCsvText.startsWith(UTF8_BOM)).toBe(true);
    expect(secCsvText).toContain("'=CMD|' /C calc'!A0");
    expect(secCsvText).toContain("'+1+1 Browser");
    expect(secCsvText).toContain("'@SUM(1,2)");
    expect(secCsvText).toContain(`"'+1+1,${formulaTag}"`);

    // 17.3 安全日志 JSONL 流式导出：每行均为合法 JSON 对象
    const secJsonlRes = await auditLogsExportGet(
      createAdminRequest(
        `/api/admin/audit-logs/export?format=jsonl&search=${formulaTag}`,
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(secJsonlRes.status).toBe(200);
    expect(secJsonlRes.headers.get("content-type")).toBe(
      "application/x-ndjson; charset=utf-8"
    );
    const secJsonlLines = (await secJsonlRes.text())
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(secJsonlLines).toHaveLength(2);
    const parsedSecLines = secJsonlLines.map((line) => JSON.parse(line));
    expect(parsedSecLines.every((item) => typeof item.id === "string")).toBe(
      true
    );

    // 17.4 管理员操作日志 CSV & JSONL 流式导出
    const adminCsvRes = await adminLogsExportGet(
      createAdminRequest(
        `/api/admin/admin-logs/export?format=csv&search=${formulaTag}`,
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(adminCsvRes.status).toBe(200);
    expect(adminCsvRes.headers.get("content-disposition")).toMatch(
      /^attachment; filename="admin-audit-logs-\d{4}-\d{2}-\d{2}\.csv"$/
    );
    const adminCsvBuf = Buffer.from(await adminCsvRes.arrayBuffer());
    expect(Array.from(adminCsvBuf.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const adminCsvText = adminCsvBuf.toString("utf8");
    expect(adminCsvText.startsWith(UTF8_BOM)).toBe(true);
    expect(adminCsvText).toContain(`"'=HYPERLINK(""http://evil.example"",""${formulaTag}"")"`);

    const adminJsonlRes = await adminLogsExportGet(
      createAdminRequest(
        `/api/admin/admin-logs/export?format=jsonl&search=${formulaTag}`,
        { cookieToken: superAdmin.token }
      ),
      undefined
    );
    expect(adminJsonlRes.status).toBe(200);
    const adminJsonlLines = (await adminJsonlRes.text())
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(adminJsonlLines).toHaveLength(1);
    expect(JSON.parse(adminJsonlLines[0]).action).toBe("user_profile_updated");

    // 确认已自动写入 audit_logs_exported 管理员操作审计日志
    const exportLogsRes = await adminLogsGet(
      createAdminRequest("/api/admin/admin-logs?action=audit_logs_exported", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(exportLogsRes.status).toBe(200);
    expect((await exportLogsRes.json()).data.total).toBeGreaterThanOrEqual(4);

    // 17.5 独立导出限流校验：每管理员 5 分钟最多 10 次，第 11 次触发 429 RATE_LIMITED + Retry-After
    clearMemoryCache();
    for (let i = 0; i < 10; i += 1) {
      const okExportRes = await auditLogsExportGet(
        createAdminRequest(
          `/api/admin/audit-logs/export?format=jsonl&search=${formulaTag}`,
          { cookieToken: superAdmin.token }
        ),
        undefined
      );
      expect(okExportRes.status, `第 ${i + 1} 次导出应放行`).toBe(200);
      await okExportRes.text();
    }

    const blockedExportRes = await auditLogsExportGet(
      createAdminRequest("/api/admin/audit-logs/export?format=csv", {
        cookieToken: superAdmin.token,
      }),
      undefined
    );
    expect(blockedExportRes.status).toBe(429);
    expect(blockedExportRes.headers.get("retry-after")).toBeTruthy();
    expect((await blockedExportRes.json()).error.code).toBe("RATE_LIMITED");
  });

  it("18. 后台用户批量治理（batch-status / batch-revoke-sessions 单事务 + 跨端缓存与黑名单联动）+ 外部身份详情 linkedIdentities", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.98.0.1" }
    );
    const auditorSession = await loginAsAdmin(
      "sec.auditor@portal.io",
      "AuditorPass123!",
      { ip: "10.98.0.2" }
    );

    const createBulkUser = async (
      email: string,
      status: "active" | "disabled"
    ) => {
      const res = await usersPost(
        createAdminRequest("/api/admin/users", {
          method: "POST",
          cookieToken: superAdmin.token,
          body: {
            email,
            displayName: email.split("@")[0],
            password: "BulkUserPass123!",
            status,
          },
        }),
        undefined
      );
      expect(res.status).toBe(201);
      return (await res.json()).data.user.id as string;
    };

    const activeUser1 = await createBulkUser("bulk.a1@corp.example", "active");
    const activeUser2 = await createBulkUser("bulk.a2@corp.example", "active");
    const alreadyDisabled = await createBulkUser(
      "bulk.d1@corp.example",
      "disabled"
    );
    const missingUserId = uuidv7();

    // 预置门户资料缓存与活跃会话
    const s1 = uuidv7();
    const s2 = uuidv7();
    const expiresAt = new Date(Date.now() + 3_600_000);
    await db.insert(userSessions).values([
      {
        id: s1,
        userId: activeUser1,
        sessionVersion: 1,
        ipAddress: "198.51.100.11",
        userAgent: "Chrome/126",
        deviceLabel: "Chrome · Windows",
        deviceType: "desktop",
        expiresAt,
      },
      {
        id: s2,
        userId: activeUser2,
        sessionVersion: 1,
        ipAddress: "198.51.100.12",
        userAgent: "Safari/17",
        deviceLabel: "Safari · macOS",
        deviceType: "desktop",
        expiresAt,
      },
    ]);
    await Promise.all([
      cacheClient.set(buildPortalProfileCacheKey(activeUser1), "cached", 600),
      cacheClient.set(buildPortalProfileCacheKey(activeUser2), "cached", 600),
    ]);

    // 18.1 auditor 无权调用批量写接口 -> 403 FORBIDDEN
    expect(
      (
        await usersBatchStatusPost(
          createAdminRequest("/api/admin/users/batch-status", {
            method: "POST",
            cookieToken: auditorSession.token,
            body: { userIds: [activeUser1], status: "disabled" },
          }),
          undefined
        )
      ).status
    ).toBe(403);
    expect(
      (
        await usersBatchRevokePost(
          createAdminRequest("/api/admin/users/batch-revoke-sessions", {
            method: "POST",
            cookieToken: auditorSession.token,
            body: { userIds: [activeUser1] },
          }),
          undefined
        )
      ).status
    ).toBe(403);

    // 18.2 批量禁用：2 更新、1 跳过、1 缺失，同步清缓存、写黑名单、递增版本并双侧留痕
    const batchDisableRes = await usersBatchStatusPost(
      createAdminRequest("/api/admin/users/batch-status", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          userIds: [
            activeUser1,
            activeUser2,
            activeUser1, // 测试自动去重
            alreadyDisabled,
            missingUserId,
          ],
          status: "disabled",
          reason: "批量风控封禁演练",
        },
      }),
      undefined
    );
    expect(batchDisableRes.status).toBe(200);
    const batchDisableJson = (await batchDisableRes.json()).data;
    expect(batchDisableJson.requestedCount).toBe(4);
    expect(batchDisableJson.updatedCount).toBe(2);
    expect(batchDisableJson.skippedCount).toBe(1);
    expect(batchDisableJson.status).toBe("disabled");
    expect(batchDisableJson.failures).toEqual([
      expect.objectContaining({
        userId: missingUserId,
        code: "USER_NOT_FOUND",
      }),
    ]);

    expect(
      await cacheClient.exists(buildPortalProfileCacheKey(activeUser1))
    ).toBe(false);
    expect(
      await cacheClient.exists(buildPortalProfileCacheKey(activeUser2))
    ).toBe(false);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s1))).toBe(true);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s2))).toBe(true);

    // 18.3 批量恢复启用
    const batchEnableRes = await usersBatchStatusPost(
      createAdminRequest("/api/admin/users/batch-status", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          userIds: [activeUser1, activeUser2],
          status: "active",
        },
      }),
      undefined
    );
    expect(batchEnableRes.status).toBe(200);
    expect((await batchEnableRes.json()).data.updatedCount).toBe(2);

    // 18.4 批量强制下线会话
    const s3 = uuidv7();
    const s4 = uuidv7();
    await db.insert(userSessions).values([
      {
        id: s3,
        userId: activeUser1,
        sessionVersion: 2,
        ipAddress: "198.51.100.13",
        userAgent: "Firefox/128",
        deviceLabel: "Firefox · Linux",
        deviceType: "desktop",
        expiresAt,
      },
      {
        id: s4,
        userId: activeUser2,
        sessionVersion: 2,
        ipAddress: "198.51.100.14",
        userAgent: "Edge/126",
        deviceLabel: "Edge · Windows",
        deviceType: "desktop",
        expiresAt,
      },
    ]);
    await cacheClient.set(buildPortalProfileCacheKey(activeUser1), "cached", 600);

    const batchRevokeRes = await usersBatchRevokePost(
      createAdminRequest("/api/admin/users/batch-revoke-sessions", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          userIds: [activeUser1, activeUser2, missingUserId],
          reason: "批量应急会话重置",
        },
      }),
      undefined
    );
    expect(batchRevokeRes.status).toBe(200);
    const batchRevokeJson = (await batchRevokeRes.json()).data;
    expect(batchRevokeJson.requestedCount).toBe(3);
    expect(batchRevokeJson.affectedUserCount).toBe(2);
    expect(batchRevokeJson.revokedSessionCount).toBe(2);
    expect(batchRevokeJson.failures).toHaveLength(1);
    expect(
      await cacheClient.exists(buildPortalProfileCacheKey(activeUser1))
    ).toBe(false);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s3))).toBe(true);
    expect(await cacheClient.exists(buildPortalRevokedTokenKey(s4))).toBe(true);

    // 18.5 GET /api/admin/users/[userId] 联查 user_identities 返回 linkedIdentities
    await db.insert(userIdentities).values([
      {
        id: uuidv7(),
        userId: activeUser1,
        provider: "github",
        providerAccountId: "gh-987654",
        providerEmail: "bulk.a1@github.example",
        emailVerified: true,
        displayName: "Bulk A1 GitHub",
        avatarUrl: "https://avatars.example.com/u/987654",
      },
      {
        id: uuidv7(),
        userId: activeUser1,
        provider: "oidc",
        providerAccountId: "oidc-sub-001",
        providerEmail: "bulk.a1@corp.example",
        emailVerified: false,
        displayName: "Corp SSO",
        avatarUrl: null,
      },
    ]);

    const detailRes = await userDetailGet(
      createAdminRequest(`/api/admin/users/${activeUser1}`, {
        cookieToken: superAdmin.token,
      }),
      { params: Promise.resolve({ userId: activeUser1 }) }
    );
    expect(detailRes.status).toBe(200);
    const detailData = (await detailRes.json()).data;
    expect(detailData.linkedIdentities).toHaveLength(2);
    expect(
      detailData.linkedIdentities.map((item: { provider: string }) => item.provider).sort()
    ).toEqual(["github", "oidc"]);
    expect(detailData.user.sessionVersion).toBe(3);
  });

  it("19. Webhook 完整 CRUD、RBAC、SSRF 拦截、本地 Mock Server 真实 HMAC-SHA256 验签、事件分发、密钥轮换与死信重投", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.99.0.1" }
    );
    const auditorSession = await loginAsAdmin(
      "sec.auditor@portal.io",
      "AuditorPass123!",
      { ip: "10.99.0.2" }
    );

    // 19.1 SSRF 拦截校验（默认未开启 WEBHOOK_ALLOW_PRIVATE_URLS 时严拒 HTTP/回环/云元数据地址）
    const prevAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE_URLS;
    delete process.env.WEBHOOK_ALLOW_PRIVATE_URLS;
    resetServerEnvCache();

    const ssrfLoopbackRes = await webhooksPost(
      createAdminRequest("/api/admin/webhooks", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          name: "SSRF 回环测试",
          url: "http://127.0.0.1:9999/hook",
          events: ["*"],
        },
      }),
      undefined
    );
    expect(ssrfLoopbackRes.status).toBe(400);
    expect((await ssrfLoopbackRes.json()).error.code).toBe(
      "WEBHOOK_URL_FORBIDDEN"
    );

    const ssrfMetadataRes = await webhooksPost(
      createAdminRequest("/api/admin/webhooks", {
        method: "POST",
        cookieToken: superAdmin.token,
        body: {
          name: "SSRF 元数据测试",
          url: "https://169.254.169.254/latest/meta-data",
          events: ["user.created"],
        },
      }),
      undefined
    );
    expect(ssrfMetadataRes.status).toBe(400);
    expect((await ssrfMetadataRes.json()).error.code).toBe(
      "WEBHOOK_URL_FORBIDDEN"
    );

    // 19.2 启动本地真实 Node HTTP 接收器，验证真实 POST 请求与 HMAC-SHA256 签名
    interface ReceivedWebhookRequest {
      event: string;
      deliveryId: string;
      timestamp: string;
      signature: string;
      rawBody: string;
    }
    const receivedRequests: ReceivedWebhookRequest[] = [];
    let mockResponseStatus = 200;

    const mockServer = createServer(
      (req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const rawBody = Buffer.concat(chunks).toString("utf8");
          receivedRequests.push({
            event: String(req.headers["x-webhook-event"] ?? ""),
            deliveryId: String(req.headers["x-webhook-id"] ?? ""),
            timestamp: String(req.headers["x-webhook-timestamp"] ?? ""),
            signature: String(req.headers["x-webhook-signature"] ?? ""),
            rawBody,
          });
          res.statusCode = mockResponseStatus;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ received: mockResponseStatus === 200 }));
        });
      }
    );

    await new Promise<void>((resolve) => {
      mockServer.listen(0, "127.0.0.1", () => resolve());
    });
    const address = mockServer.address() as AddressInfo;
    const mockHookUrl = `http://127.0.0.1:${address.port}/webhook-sink`;

    let createdWebhookId = "";
    try {
      process.env.WEBHOOK_ALLOW_PRIVATE_URLS = "true";
      resetServerEnvCache();

      // auditor 仅可读，写接口返回 403
      expect(
        (
          await webhooksGet(
            createAdminRequest("/api/admin/webhooks", {
              cookieToken: auditorSession.token,
            }),
            undefined
          )
        ).status
      ).toBe(200);
      expect(
        (
          await webhooksPost(
            createAdminRequest("/api/admin/webhooks", {
              method: "POST",
              cookieToken: auditorSession.token,
              body: {
                name: "越权创建",
                url: mockHookUrl,
                events: ["*"],
              },
            }),
            undefined
          )
        ).status
      ).toBe(403);

      // 创建 Webhook 端点 -> 201 一次性返回明文 secret
      const createWhRes = await webhooksPost(
        createAdminRequest("/api/admin/webhooks", {
          method: "POST",
          cookieToken: superAdmin.token,
          body: {
            name: "本地签名验收端",
            url: mockHookUrl,
            events: ["user.created", "user.disabled", "user.sessions_revoked"],
            description: "v3 自动化测试接收端",
            timeoutMs: 3000,
            maxRetries: 2,
          },
        }),
        undefined
      );
      expect(createWhRes.status).toBe(201);
      const createWhJson = (await createWhRes.json()).data;
      createdWebhookId = createWhJson.endpoint.id as string;
      const initialSecret = createWhJson.secret as string;
      expect(initialSecret.startsWith("whsec_")).toBe(true);
      expect(createWhJson.endpoint.secretPrefix).toBe(
        initialSecret.slice(0, 14)
      );

      // 列表查询绝不泄露明文 secret 或 secretEncrypted
      const listWhRes = await webhooksGet(
        createAdminRequest("/api/admin/webhooks", {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(listWhRes.status).toBe(200);
      const listWhText = await listWhRes.text();
      expect(listWhText).not.toContain(initialSecret);
      expect(listWhText).not.toContain("secretEncrypted");

      // 即时测试 Ping -> 200 delivered，且本地接收端真实收到带有效 HMAC-SHA256 签名请求
      const pingRes = await webhookTestPost(
        createAdminRequest(`/api/admin/webhooks/${createdWebhookId}/test`, {
          method: "POST",
          cookieToken: superAdmin.token,
        }),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(pingRes.status).toBe(200);
      const pingData = (await pingRes.json()).data;
      expect(pingData.status).toBe("delivered");
      expect(pingData.httpStatus).toBe(200);
      expect(receivedRequests.length).toBe(1);
      expect(receivedRequests[0].event).toBe("webhook.ping");
      expect(
        verifyWebhookSignature({
          rawBody: receivedRequests[0].rawBody,
          signatureHeader: receivedRequests[0].signature,
          secret: initialSecret,
        })
      ).toMatchObject({ valid: true });

      // 后台代建用户自动非阻断触发 user.created Webhook 并通过签名校验
      const whUserRes = await usersPost(
        createAdminRequest("/api/admin/users", {
          method: "POST",
          cookieToken: superAdmin.token,
          body: {
            email: "webhook.trigger@corp.example",
            displayName: "Webhook触发用户",
            password: "WhTriggerPass123!",
          },
        }),
        undefined
      );
      expect(whUserRes.status).toBe(201);

      // 等待异步非阻断首次投递抵达本地 mock server（最长 2s）
      for (let wait = 0; wait < 40 && receivedRequests.length < 2; wait += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const userCreatedHook = receivedRequests.find(
        (r) => r.event === "user.created"
      );
      expect(userCreatedHook).toBeDefined();
      expect(
        verifyWebhookSignature({
          rawBody: userCreatedHook!.rawBody,
          signatureHeader: userCreatedHook!.signature,
          secret: initialSecret,
        })
      ).toMatchObject({ valid: true });

      // 轮换签名密钥 -> 旧密钥失效、新密钥验签通过
      const rotateRes = await webhookRotateSecretPost(
        createAdminRequest(
          `/api/admin/webhooks/${createdWebhookId}/rotate-secret`,
          {
            method: "POST",
            cookieToken: superAdmin.token,
          }
        ),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(rotateRes.status).toBe(200);
      const rotatedData = (await rotateRes.json()).data;
      const rotatedSecret = rotatedData.secret as string;
      expect(rotatedSecret).not.toBe(initialSecret);
      expect(rotatedData.endpoint.secretPrefix).toBe(
        rotatedSecret.slice(0, 14)
      );

      const pingAfterRotate = await webhookTestPost(
        createAdminRequest(`/api/admin/webhooks/${createdWebhookId}/test`, {
          method: "POST",
          cookieToken: superAdmin.token,
        }),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(pingAfterRotate.status).toBe(200);
      const lastHook = receivedRequests[receivedRequests.length - 1];
      expect(
        verifyWebhookSignature({
          rawBody: lastHook.rawBody,
          signatureHeader: lastHook.signature,
          secret: rotatedSecret,
        })
      ).toMatchObject({ valid: true });
      expect(
        verifyWebhookSignature({
          rawBody: lastHook.rawBody,
          signatureHeader: lastHook.signature,
          secret: initialSecret,
        }).valid
      ).toBe(false);

      // 模拟下游 500 失败落入 dead_letter，随后恢复 200 并通过 retry 接口手动重投成功
      mockResponseStatus = 500;
      const failPingRes = await webhookTestPost(
        createAdminRequest(`/api/admin/webhooks/${createdWebhookId}/test`, {
          method: "POST",
          cookieToken: superAdmin.token,
        }),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(failPingRes.status).toBe(200);
      const failPingData = (await failPingRes.json()).data;
      expect(failPingData.status).toBe("dead_letter");
      expect(failPingData.httpStatus).toBe(500);
      const failedDeliveryId = failPingData.deliveryId as string;

      // 投递记录筛选 + 游标分页校验
      const deadListRes = await webhookDeliveriesGet(
        createAdminRequest(
          `/api/admin/webhooks/${createdWebhookId}/deliveries?status=dead_letter&limit=10`,
          { cookieToken: auditorSession.token }
        ),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(deadListRes.status).toBe(200);
      const deadListData = (await deadListRes.json()).data;
      expect(deadListData.total).toBe(1);
      expect(deadListData.deliveries[0].id).toBe(failedDeliveryId);

      const allDeliveriesPage1 = await webhookDeliveriesGet(
        createAdminRequest(
          `/api/admin/webhooks/${createdWebhookId}/deliveries?limit=2`,
          { cookieToken: superAdmin.token }
        ),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      const p1Json = (await allDeliveriesPage1.json()).data;
      expect(p1Json.hasMore).toBe(true);
      expect(typeof p1Json.nextCursor).toBe("string");
      const allDeliveriesPage2 = await webhookDeliveriesGet(
        createAdminRequest(
          `/api/admin/webhooks/${createdWebhookId}/deliveries?limit=2&cursor=${encodeURIComponent(p1Json.nextCursor)}`,
          { cookieToken: superAdmin.token }
        ),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(allDeliveriesPage2.status).toBe(200);
      const p2Ids = (await allDeliveriesPage2.json()).data.deliveries.map(
        (d: { id: string }) => d.id
      );
      expect(p2Ids).not.toContain(p1Json.deliveries[0].id);

      // 恢复下游 200 并手动重投 dead_letter 记录
      mockResponseStatus = 200;
      const retryRes = await webhookDeliveryRetryPost(
        createAdminRequest(
          `/api/admin/webhooks/deliveries/${failedDeliveryId}/retry`,
          {
            method: "POST",
            cookieToken: superAdmin.token,
          }
        ),
        { params: Promise.resolve({ deliveryId: failedDeliveryId }) }
      );
      expect(retryRes.status).toBe(200);
      const retriedDelivery = (await retryRes.json()).data.delivery;
      expect(retriedDelivery.status).toBe("delivered");
      expect(retriedDelivery.httpStatus ?? retriedDelivery.lastHttpStatus).toBe(
        200
      );
      expect(retriedDelivery.attemptCount).toBe(2);

      // PATCH 更新端点信息 + 审计日志严禁含明文密钥
      const patchWhRes = await webhookPatch(
        createAdminRequest(`/api/admin/webhooks/${createdWebhookId}`, {
          method: "PATCH",
          cookieToken: superAdmin.token,
          body: {
            name: "本地签名验收端（已停用）",
            status: "disabled",
            events: ["*"],
          },
        }),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(patchWhRes.status).toBe(200);
      expect((await patchWhRes.json()).data.endpoint).toMatchObject({
        name: "本地签名验收端（已停用）",
        status: "disabled",
        events: ["*"],
      });

      const auditText = JSON.stringify(await db.select().from(adminAuditLogs));
      expect(auditText).not.toContain(initialSecret);
      expect(auditText).not.toContain(rotatedSecret);

      // DELETE 级联删除端点及投递记录，重复删除返回 404 WEBHOOK_NOT_FOUND
      const deleteWhRes = await webhookDelete(
        createAdminRequest(`/api/admin/webhooks/${createdWebhookId}`, {
          method: "DELETE",
          cookieToken: superAdmin.token,
        }),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(deleteWhRes.status).toBe(200);
      expect((await deleteWhRes.json()).data.deletedId).toBe(createdWebhookId);

      const remainingDeliveries = await db
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.endpointId, createdWebhookId));
      expect(remainingDeliveries).toHaveLength(0);

      const missingRetryRes = await webhookDeliveryRetryPost(
        createAdminRequest(
          `/api/admin/webhooks/deliveries/${failedDeliveryId}/retry`,
          {
            method: "POST",
            cookieToken: superAdmin.token,
          }
        ),
        { params: Promise.resolve({ deliveryId: failedDeliveryId }) }
      );
      expect(missingRetryRes.status).toBe(404);
      expect((await missingRetryRes.json()).error.code).toBe(
        "WEBHOOK_DELIVERY_NOT_FOUND"
      );

      const deleteAgainRes = await webhookDelete(
        createAdminRequest(`/api/admin/webhooks/${createdWebhookId}`, {
          method: "DELETE",
          cookieToken: superAdmin.token,
        }),
        { params: Promise.resolve({ webhookId: createdWebhookId }) }
      );
      expect(deleteAgainRes.status).toBe(404);
      expect((await deleteAgainRes.json()).error.code).toBe("WEBHOOK_NOT_FOUND");
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
      if (prevAllowPrivate === undefined) {
        delete process.env.WEBHOOK_ALLOW_PRIVATE_URLS;
      } else {
        process.env.WEBHOOK_ALLOW_PRIVATE_URLS = prevAllowPrivate;
      }
      resetServerEnvCache();
    }
  });

  it("20. 云原生探针（/api/live、/api/ready）、Bearer 鉴权 Prometheus /api/metrics 与 /api/admin/system v3 扩展监控", async () => {
    const superAdmin = await loginAsAdmin(
      DEMO_ADMIN_SEED.email,
      DEMO_ADMIN_SEED.password,
      { ip: "10.100.0.1" }
    );

    // 20.1 K8s 存活探针 /api/live
    const liveRes = await liveGet(createAdminRequest("/api/live"));
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("x-request-id")).toBeTruthy();
    expect(liveRes.headers.get("cache-control")).toBe("no-store");
    const liveJson = await liveRes.json();
    expect(liveJson.status).toBe("alive");
    expect(liveJson.app).toBe("admin");

    // 20.2 K8s 就绪探针 /api/ready
    const readyRes = await readyGet(createAdminRequest("/api/ready"));
    expect(readyRes.status).toBe(200);
    const readyJson = await readyRes.json();
    expect(readyJson.status).toBe("ready");
    expect(readyJson.app).toBe("admin");
    expect(readyJson.db).toBe("up");
    expect(readyJson.redis).toBe("up");

    // 20.3 /api/metrics 默认未配置 METRICS_BEARER_TOKEN 时返回 404 METRICS_DISABLED
    const prevMetricsToken = process.env.METRICS_BEARER_TOKEN;
    try {
      delete process.env.METRICS_BEARER_TOKEN;
      resetServerEnvCache();
      clearMemoryCache();

      const disabledMetricsRes = await metricsGet(
        createAdminRequest("/api/metrics")
      );
      expect(disabledMetricsRes.status).toBe(404);
      expect((await disabledMetricsRes.json()).error.code).toBe(
        "METRICS_DISABLED"
      );

      const sysDisabledRes = await systemGet(
        createAdminRequest("/api/admin/system", {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(sysDisabledRes.status).toBe(200);
      const sysDisabledData = (await sysDisabledRes.json()).data;
      expect(sysDisabledData.runtime.metricsEnabled).toBe(false);
      expect(typeof sysDisabledData.runtime.webhookDeliveryRetentionDays).toBe(
        "number"
      );
      expect(typeof sysDisabledData.tables.userIdentities).toBe("number");
      expect(typeof sysDisabledData.tables.webhookEndpoints).toBe("number");
      expect(typeof sysDisabledData.tables.webhookDeliveries).toBe("number");
      expect(typeof sysDisabledData.tables.deadLetterWebhookDeliveries).toBe(
        "number"
      );

      // 配置 METRICS_BEARER_TOKEN 后：缺/错令牌 401，正确令牌 200 暴露 Prometheus 文本指标，且 /api/admin/system 绝不泄露令牌值
      const metricsToken = "v3-admin-metrics-secret-token-2026";
      process.env.METRICS_BEARER_TOKEN = metricsToken;
      resetServerEnvCache();
      clearMemoryCache();

      const unauthMetricsRes = await metricsGet(
        createAdminRequest("/api/metrics")
      );
      expect(unauthMetricsRes.status).toBe(401);
      expect(unauthMetricsRes.headers.get("www-authenticate")).toContain(
        "Bearer"
      );

      const wrongMetricsRes = await metricsGet(
        createAdminRequest("/api/metrics", {
          authorization: "Bearer wrong-token",
        })
      );
      expect(wrongMetricsRes.status).toBe(401);

      const okMetricsRes = await metricsGet(
        createAdminRequest("/api/metrics", {
          authorization: `Bearer ${metricsToken}`,
        })
      );
      expect(okMetricsRes.status).toBe(200);
      expect(okMetricsRes.headers.get("content-type")).toContain("text/plain");
      const metricsText = await okMetricsRes.text();
      expect(metricsText).toContain("http_requests_total");
      expect(metricsText).toContain("auth_events_total");

      const sysEnabledRes = await systemGet(
        createAdminRequest("/api/admin/system", {
          cookieToken: superAdmin.token,
        }),
        undefined
      );
      expect(sysEnabledRes.status).toBe(200);
      const sysEnabledText = await sysEnabledRes.text();
      expect(sysEnabledText).not.toContain(metricsToken);
      const sysEnabledJson = JSON.parse(sysEnabledText);
      expect(sysEnabledJson.data.runtime.metricsEnabled).toBe(true);
    } finally {
      if (prevMetricsToken === undefined) {
        delete process.env.METRICS_BEARER_TOKEN;
      } else {
        process.env.METRICS_BEARER_TOKEN = prevMetricsToken;
      }
      resetServerEnvCache();
    }
  });

  it("Redis 异常导致黑名单校验失败时，getAuthenticatedAdmin 应优雅降级直连 DB 核验并拦截已吊销会话", async () => {
    const adminRow = await db
      .select({ id: adminUsers.id, role: adminUsers.role, sessionVersion: adminUsers.sessionVersion })
      .from(adminUsers)
      .where(eq(adminUsers.email, DEMO_ADMIN_SEED.email))
      .limit(1);
    const superAdmin = adminRow[0];
    expect(superAdmin).toBeTruthy();

    const signed = await signAdminSessionToken({
      adminId: superAdmin.id,
      sessionVersion: superAdmin.sessionVersion,
      role: superAdmin.role,
    });
    await db.insert(adminSessions).values({
      id: signed.jti,
      adminId: superAdmin.id,
      sessionVersion: superAdmin.sessionVersion,
      ipAddress: "127.0.0.1",
      userAgent: "Vitest",
      deviceLabel: "Vitest Runner",
      deviceType: "desktop",
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const existsSpy = vi
      .spyOn(cacheClient, "exists")
      .mockRejectedValue(new Error("Redis unavailable"));

    try {
      const authed = await getAuthenticatedAdmin(signed.token);
      expect(authed?.id).toBe(superAdmin.id);
      expect(authed?.sessionId).toBe(signed.jti);

      await db
        .update(adminSessions)
        .set({ revokedAt: new Date() })
        .where(eq(adminSessions.id, signed.jti));

      await expect(getAuthenticatedAdmin(signed.token)).resolves.toBeNull();
    } finally {
      existsSpy.mockRestore();
    }
  });

  it("21. 管理员 JWT 零停机双密钥与逗号分隔多旧密钥轮换、撤除失效及门户密钥隔离回归", async () => {
    expect(ADMIN_JWT_SECRET_PREVIOUS_ENV_KEY).toBe("ADMIN_JWT_SECRET_PREVIOUS");

    const prevAdminJwtSecret = process.env.ADMIN_JWT_SECRET;
    const prevAdminJwtSecretPrevious = process.env.ADMIN_JWT_SECRET_PREVIOUS;
    const prevPortalJwtSecret = process.env.JWT_SECRET;
    const prevPortalJwtSecretPrevious = process.env.JWT_SECRET_PREVIOUS;

    const adminSecretV1 =
      "test-admin-rotation-secret-v1-high-entropy-key-111111111111";
    const adminSecretV2 =
      "test-admin-rotation-secret-v2-high-entropy-key-222222222222";
    const adminSecretV3 =
      "test-admin-rotation-secret-v3-high-entropy-key-333333333333";
    const portalSecretOld =
      "test-portal-rotation-secret-old-high-entropy-key-aaaaaaaaaaaa";
    const portalSecretCurrent =
      "test-portal-rotation-secret-new-high-entropy-key-bbbbbbbbbbbb";

    try {
      // 1. 使用初始主密钥 V1 登录签发管理员会话令牌
      process.env.ADMIN_JWT_SECRET = adminSecretV1;
      delete process.env.ADMIN_JWT_SECRET_PREVIOUS;
      resetServerEnvCache();

      const sessionV1 = await loginAsAdmin(
        DEMO_ADMIN_SEED.email,
        DEMO_ADMIN_SEED.password,
        { ip: "10.101.0.1" }
      );
      expect((await verifyAdminSessionToken(sessionV1.token))?.aud).toBe(
        "admin"
      );

      // 2. 首次轮换至 V2 并将 V1 移入 ADMIN_JWT_SECRET_PREVIOUS，旧令牌平滑通过且新登录使用 V2
      process.env.ADMIN_JWT_SECRET = adminSecretV2;
      process.env.ADMIN_JWT_SECRET_PREVIOUS = adminSecretV1;
      resetServerEnvCache();

      const mwV1Single = await middleware(
        createAdminRequest("/users", { cookieToken: sessionV1.token })
      );
      expect(mwV1Single.status).toBe(200);
      const meV1Single = await meGet(
        createAdminRequest("/api/admin/me", { cookieToken: sessionV1.token }),
        undefined
      );
      expect(meV1Single.status).toBe(200);
      expect((await meV1Single.json()).data.admin.id).toBe(sessionV1.adminId);

      const sessionV2 = await loginAsAdmin(
        DEMO_ADMIN_SEED.email,
        DEMO_ADMIN_SEED.password,
        { ip: "10.101.0.2" }
      );

      // 3. 二次轮换至 V3，配置逗号分隔多旧密钥（含空白与重复项），V1/V2 均须通过 Edge middleware 与 /api/admin/me
      process.env.ADMIN_JWT_SECRET = adminSecretV3;
      process.env.ADMIN_JWT_SECRET_PREVIOUS = ` ${adminSecretV2} , ${adminSecretV1} , ${adminSecretV2} `;
      resetServerEnvCache();

      for (const oldSession of [sessionV1, sessionV2]) {
        const verified = await verifyAdminSessionToken(oldSession.token);
        expect(verified?.sub).toBe(oldSession.adminId);
        expect(verified?.aud).toBe("admin");
        expect(verified?.role).toBe("super_admin");

        const mwUsers = await middleware(
          createAdminRequest("/users", { cookieToken: oldSession.token })
        );
        expect(mwUsers.status).toBe(200);

        const mwLogin = await middleware(
          createAdminRequest("/login", { cookieToken: oldSession.token })
        );
        expect(mwLogin.status).toBe(302);
        expect(new URL(mwLogin.headers.get("location")!).pathname).toBe(
          "/overview"
        );

        const meRes = await meGet(
          createAdminRequest("/api/admin/me", {
            cookieToken: oldSession.token,
          }),
          undefined
        );
        expect(meRes.status).toBe(200);
        expect((await meRes.json()).data.admin.id).toBe(oldSession.adminId);
      }

      // 4. 在新主密钥 V3 下重新登录，验证新令牌由主密钥 V3 签发并通过鉴权
      const sessionV3 = await loginAsAdmin(
        DEMO_ADMIN_SEED.email,
        DEMO_ADMIN_SEED.password,
        { ip: "10.101.0.3" }
      );
      expect(
        (
          await middleware(
            createAdminRequest("/users", { cookieToken: sessionV3.token })
          )
        ).status
      ).toBe(200);
      expect(
        (
          await meGet(
            createAdminRequest("/api/admin/me", {
              cookieToken: sessionV3.token,
            }),
            undefined
          )
        ).status
      ).toBe(200);

      // 5. 撤除 ADMIN_JWT_SECRET_PREVIOUS 后：V1/V2 旧令牌立即失效（401 / 跳回 /login），V3 新主密钥令牌仍正常通过
      delete process.env.ADMIN_JWT_SECRET_PREVIOUS;
      resetServerEnvCache();

      for (const expiredSession of [sessionV1, sessionV2]) {
        expect(await verifyAdminSessionToken(expiredSession.token)).toBeNull();

        const meFail = await meGet(
          createAdminRequest("/api/admin/me", {
            cookieToken: expiredSession.token,
          }),
          undefined
        );
        expect(meFail.status).toBe(401);
        expect((await meFail.json()).error.code).toBe("UNAUTHORIZED");

        const mwFail = await middleware(
          createAdminRequest("/users", { cookieToken: expiredSession.token })
        );
        expect(mwFail.status).toBe(302);
        const failLoc = new URL(mwFail.headers.get("location")!);
        expect(failLoc.pathname).toBe("/login");
        expect(failLoc.searchParams.get("next")).toBe("/users");
      }

      expect((await verifyAdminSessionToken(sessionV3.token))?.sub).toBe(
        sessionV3.adminId
      );
      expect(
        (
          await middleware(
            createAdminRequest("/users", { cookieToken: sessionV3.token })
          )
        ).status
      ).toBe(200);
      const meV3OnlyPrimary = await meGet(
        createAdminRequest("/api/admin/me", { cookieToken: sessionV3.token }),
        undefined
      );
      expect(meV3OnlyPrimary.status).toBe(200);
      expect((await meV3OnlyPrimary.json()).data.admin.id).toBe(
        sessionV3.adminId
      );

      // 6. 门户 JWT_SECRET 与 JWT_SECRET_PREVIOUS 签发的令牌严禁通过管理后台验签（含极端错配同密钥场景）
      const [demoUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, DEMO_USER_SEED.email))
        .limit(1);
      expect(demoUser).toBeDefined();

      process.env.JWT_SECRET = portalSecretOld;
      delete process.env.JWT_SECRET_PREVIOUS;
      const portalPrevSigned = await signSessionToken({
        userId: demoUser.id,
        sessionVersion: demoUser.sessionVersion,
      });

      process.env.JWT_SECRET = portalSecretCurrent;
      process.env.JWT_SECRET_PREVIOUS = portalSecretOld;
      const portalCurrentSigned = await signSessionToken({
        userId: demoUser.id,
        sessionVersion: demoUser.sessionVersion,
      });

      // 确认两张令牌在门户侧均为有效令牌，而在管理后台侧必须被彻底拦截
      expect(await verifySessionToken(portalPrevSigned.token)).not.toBeNull();
      expect(
        await verifySessionToken(portalCurrentSigned.token)
      ).not.toBeNull();
      expect(await verifySessionToken(sessionV3.token)).toBeNull();

      for (const portalToken of [
        portalCurrentSigned.token,
        portalPrevSigned.token,
      ]) {
        expect(await verifyAdminSessionToken(portalToken)).toBeNull();

        const mwBlocked = await middleware(
          createAdminRequest("/users", { cookieToken: portalToken })
        );
        expect(mwBlocked.status).toBe(302);
        expect(new URL(mwBlocked.headers.get("location")!).pathname).toBe(
          "/login"
        );

        const meBlocked = await meGet(
          createAdminRequest("/api/admin/me", { cookieToken: portalToken }),
          undefined
        );
        expect(meBlocked.status).toBe(401);
        expect((await meBlocked.json()).error.code).toBe("UNAUTHORIZED");
      }

      // 即使 ADMIN_JWT_SECRET_PREVIOUS 被人为误配为门户密钥，aud="admin" 与 role 双重校验仍必须拦截门户令牌
      process.env.ADMIN_JWT_SECRET_PREVIOUS = `${portalSecretCurrent}, ${portalSecretOld}`;
      for (const portalToken of [
        portalCurrentSigned.token,
        portalPrevSigned.token,
      ]) {
        expect(await verifyAdminSessionToken(portalToken)).toBeNull();
        const meStillBlocked = await meGet(
          createAdminRequest("/api/admin/me", { cookieToken: portalToken }),
          undefined
        );
        expect(meStillBlocked.status).toBe(401);
      }
    } finally {
      if (prevAdminJwtSecret === undefined) {
        delete process.env.ADMIN_JWT_SECRET;
      } else {
        process.env.ADMIN_JWT_SECRET = prevAdminJwtSecret;
      }
      if (prevAdminJwtSecretPrevious === undefined) {
        delete process.env.ADMIN_JWT_SECRET_PREVIOUS;
      } else {
        process.env.ADMIN_JWT_SECRET_PREVIOUS = prevAdminJwtSecretPrevious;
      }
      if (prevPortalJwtSecret === undefined) {
        delete process.env.JWT_SECRET;
      } else {
        process.env.JWT_SECRET = prevPortalJwtSecret;
      }
      if (prevPortalJwtSecretPrevious === undefined) {
        delete process.env.JWT_SECRET_PREVIOUS;
      } else {
        process.env.JWT_SECRET_PREVIOUS = prevPortalJwtSecretPrevious;
      }
      resetServerEnvCache();
      clearMemoryCache();
    }
  });
});

async function adminAuditRepositoryRecordForTest(
  adminId: string,
  detail: string
): Promise<void> {
  await db.insert(adminAuditLogs).values({
    id: uuidv7(),
    adminId,
    action: "user_profile_updated",
    targetType: "user",
    targetId: uuidv7(),
    status: "success",
    ipAddress: "10.97.0.1",
    deviceLabel: "Test Runner",
    detail,
    createdAt: new Date(),
  });
}
