import { readFileSync } from "node:fs";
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
  users,
  userSessions,
} from "@account-system/shared/db/schema";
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
  getAdminSessionCookieName,
  signAdminSessionToken,
  verifyAdminSessionToken,
} from "@/server/auth/admin-jwt";
import { GET as healthGet } from "@/app/api/health/route";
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
import {
  GET as userDetailGet,
  PATCH as userDetailPatch,
} from "@/app/api/admin/users/[userId]/route";
import { PATCH as userStatusPatch } from "@/app/api/admin/users/[userId]/status/route";
import { POST as userResetPasswordPost } from "@/app/api/admin/users/[userId]/reset-password/route";
import { DELETE as userSessionDelete } from "@/app/api/admin/users/[userId]/sessions/[sessionId]/route";
import { POST as userRevokeAllSessionsPost } from "@/app/api/admin/users/[userId]/sessions/revoke-all/route";
import { GET as auditLogsGet } from "@/app/api/admin/audit-logs/route";
import {
  GET as adminsGet,
  POST as adminsPost,
} from "@/app/api/admin/admins/route";
import { PATCH as adminDetailPatch } from "@/app/api/admin/admins/[adminId]/route";
import { POST as adminResetPasswordPost } from "@/app/api/admin/admins/[adminId]/reset-password/route";
import { POST as adminRevokeSessionsPost } from "@/app/api/admin/admins/[adminId]/revoke-sessions/route";
import { GET as adminLogsGet } from "@/app/api/admin/admin-logs/route";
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

  it("8. OpenAPI 3.1.0（v2.0.0）契约文档完整覆盖全部 22 路径、413/429、响应头、AdminApiErrorCode 与次级 Schema", () => {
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
    expect(spec.info.version).toBe("2.0.0");
    const expectedPathMethods: Record<string, string[]> = {
      "/api/health": ["get"],
      "/api/admin/auth/login": ["post"],
      "/api/admin/auth/logout": ["post"],
      "/api/admin/me": ["get"],
      "/api/admin/me/change-password": ["post"],
      "/api/admin/me/sessions": ["get"],
      "/api/admin/me/sessions/{sessionId}": ["delete"],
      "/api/admin/overview": ["get"],
      "/api/admin/users": ["get", "post"],
      "/api/admin/users/{userId}": ["get", "patch"],
      "/api/admin/users/{userId}/status": ["patch"],
      "/api/admin/users/{userId}/reset-password": ["post"],
      "/api/admin/users/{userId}/sessions/{sessionId}": ["delete"],
      "/api/admin/users/{userId}/sessions/revoke-all": ["post"],
      "/api/admin/audit-logs": ["get"],
      "/api/admin/admins": ["get", "post"],
      "/api/admin/admins/{adminId}": ["patch"],
      "/api/admin/admins/{adminId}/reset-password": ["post"],
      "/api/admin/admins/{adminId}/revoke-sessions": ["post"],
      "/api/admin/admin-logs": ["get"],
      "/api/admin/system": ["get"],
      "/api/admin/system/cleanup": ["post"],
    };

    expect(Object.keys(spec.paths)).toHaveLength(22);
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

    // 校验全部 10 个 JSON 写入路由补齐 413 PAYLOAD_TOO_LARGE
    const jsonWriteRoutes: Array<[string, string]> = [
      ["/api/admin/auth/login", "post"],
      ["/api/admin/me/change-password", "post"],
      ["/api/admin/users", "post"],
      ["/api/admin/users/{userId}", "patch"],
      ["/api/admin/users/{userId}/status", "patch"],
      ["/api/admin/users/{userId}/reset-password", "post"],
      ["/api/admin/admins", "post"],
      ["/api/admin/admins/{adminId}", "patch"],
      ["/api/admin/admins/{adminId}/reset-password", "post"],
      ["/api/admin/system/cleanup", "post"],
    ];
    for (const [routePath, method] of jsonWriteRoutes) {
      expect(
        spec.paths[routePath][method].responses?.["413"]?.$ref,
        `${method.toUpperCase()} ${routePath} 缺少 413`
      ).toBe("#/components/responses/PayloadTooLargeError");
    }

    // 校验登录与自主改密 429 限流及 Set-Cookie 响应头声明
    expect(
      spec.paths["/api/admin/auth/login"].post.responses?.["429"]?.$ref
    ).toBe("#/components/responses/RateLimitedError");
    expect(
      spec.paths["/api/admin/me/change-password"].post.responses?.["429"]?.$ref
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

    // 校验强类型 AdminApiErrorCode 枚举与 ApiError.$ref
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

    // 校验关键错误码与次级 Schema 约束补全
    for (const paginatedPath of [
      "/api/admin/users",
      "/api/admin/audit-logs",
      "/api/admin/admins",
      "/api/admin/admin-logs",
    ]) {
      expect(spec.paths[paginatedPath].get.responses?.["400"]).toBeDefined();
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

    // 校验 getLocalizedPreflightMessage 覆盖全量 15 项预检码（含新增 ALLOWED_ORIGINS_INVALID）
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
});
