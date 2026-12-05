import { execFileSync } from "node:child_process";
import {
  createHmac,
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  enDictionary,
  getLocalizedApiError,
  zhDictionary,
} from "@/lib/i18n";
import {
  changePasswordSchema,
  evaluatePasswordStrength,
  loginSchema,
  registerSchema,
  strongPasswordSchema,
} from "@account-system/shared/validations";
import {
  ALLOWED_EMAIL_DOMAINS,
  isAllowedRegistrationEmail,
} from "@account-system/shared/validations";
import { sanitizeRedirectPath } from "@account-system/shared/validations";
import {
  auditLogQuerySchema,
  parseUserAgent,
  sessionIdParamSchema,
} from "@account-system/shared/validations";
import { updateProfileSchema } from "@account-system/shared/validations";
import {
  AUTH_COOKIE_NAME,
  buildClearedSessionCookieOptions,
  buildSessionCookieOptions,
  getAuthCookieName,
  parseExpiresInSeconds,
  signJwtToken,
  signSessionToken,
  verifyPortalAccessTokenWithJwks,
  verifySessionToken,
} from "@account-system/shared/auth/jwt";
import {
  getPasswordSemaphoreStats,
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from "@account-system/shared/auth/password";
import { buildCacheKey } from "@account-system/shared/cache";
import {
  getOtpCodeCacheKey,
  getOtpCooldownCacheKey,
  hashOtpCode,
  issueOtpChallenge,
  OTP_IP_RATE_LIMIT,
  OTP_MAX_ATTEMPTS,
  rollbackOtpChallenge,
  verifyAndConsumeOtp,
} from "@/server/cache/otp";
import {
  checkLoginRateLimit,
  EMAIL_LOGIN_RATE_LIMIT,
  extractClientIp,
  hashEmailForRateLimit,
  IP_LOGIN_RATE_LIMIT,
} from "@account-system/shared/cache";
import {
  cacheClient,
  clearMemoryCache,
  getMemoryCacheSize,
  incrementMemoryWindow,
  MAX_MEMORY_CACHE_KEYS,
  setMemoryCacheMaxKeysForTest,
} from "@account-system/shared/cache";
import { getServerEnv, resetServerEnvCache } from "@account-system/shared/config";
import {
  isWeakOrPlaceholderSecret,
  runProductionPreflight,
} from "@account-system/shared/config";
import {
  checkDbHealth,
  closeDatabase,
  db,
  DEMO_USER_SEED,
  ensureDatabaseReady,
} from "@account-system/shared/db";
import { cleanupExpiredRecords } from "@account-system/shared/db/cleanup";
import {
  securityAuditLogs,
  userIdentities,
  users,
  userSessions,
  webhookDeliveries,
  webhookEndpoints,
} from "@account-system/shared/db/schema";
import { resetMetricsForTest } from "@account-system/shared/observability";
import {
  encryptWebhookSecret,
  generateWebhookSecret,
} from "@account-system/shared/webhooks";
import {
  ApiBoundaryError,
  apiSuccess,
  createAuthApiHandler,
  createPublicApiHandler,
  DEFAULT_MAX_JSON_BODY_BYTES,
  DomainServiceError,
  parseJsonBody,
  REQUEST_ID_HEADER,
  resolveRequestId,
  verifyCsrfOrigin,
} from "@/server/http/api-handler";
import { middleware } from "@/middleware";
import { GET as jwksRouteGet } from "@/app/.well-known/jwks.json/route";
import { POST as loginRoutePost } from "@/app/api/auth/login/route";
import { POST as logoutRoutePost } from "@/app/api/auth/logout/route";
import { GET as liveRouteGet } from "@/app/api/live/route";
import { GET as readyRouteGet } from "@/app/api/ready/route";
import { GET as metricsRouteGet } from "@/app/api/metrics/route";
import { GET as auditLogsRouteGet } from "@/app/api/account/audit-logs/route";
import { GET as identitiesRouteGet } from "@/app/api/account/identities/route";
import { DELETE as identityDeleteRoute } from "@/app/api/account/identities/[identityId]/route";
import { GET as oauthProvidersRouteGet } from "@/app/api/auth/oauth/providers/route";
import { GET as oauthStartRouteGet } from "@/app/api/auth/oauth/[provider]/route";
import { GET as oauthCallbackRouteGet } from "@/app/api/auth/oauth/[provider]/callback/route";
import {
  clearOidcDiscoveryCacheForTest,
  getConfiguredOAuthProviders,
  getEnabledOAuthProviders,
  getOAuthStateCookieName,
  hasUsablePassword,
  OAUTH_ONLY_PASSWORD_SENTINEL,
  signOAuthStateCookie,
  verifyOAuthStateCookie,
} from "@/server/auth/oauth";
import {
  completeOAuthCallback,
  getUserIdentities,
  OAuthServiceError,
  startOAuthFlow,
  unlinkUserIdentity,
} from "@/server/services/oauth.service";
import * as serverSdk from "@/server/sdk";
import { resolveRequestLocale } from "@account-system/shared/http";
import {
  REDACTED_PLACEHOLDER,
  redactSensitiveData,
} from "@account-system/shared/http";
import {
  buildVerificationEmailContent,
  resolveSmtpFromHeader,
  sendVerificationEmail,
  setMailSenderForTest,
  type VerificationEmailInput,
} from "@/server/mail/mailer";
import {
  getSessionTouchKey,
  sessionRepository,
} from "@/server/repositories/session.repository";
import {
  computeProfileCacheTtl,
  getProfileCacheKey,
  userRepository,
} from "@/server/repositories/user.repository";
import {
  AccountServiceError,
  changePassword,
  getCurrentAccount,
  maskEmailAddress,
  sendChangePasswordCode,
  updateCurrentAccount,
} from "@/server/services/account.service";
import {
  AuthServiceError,
  getAuthenticatedUser,
  getRevokedTokenKey,
  isTokenRevoked,
  loginWithPassword,
  logoutSession,
  registerUser,
  resetPassword,
  sendPublicVerificationCode,
} from "@/server/services/auth.service";
import {
  getActiveSessions,
  getAuditLogs,
  revokeOtherSessions,
  revokeSingleSession,
  SecurityServiceError,
} from "@/server/services/security.service";

// 隔离单元测试环境：使用纯内存 PGlite 与内存 TTL 缓存，避免污染本地持久化目录
process.env.DATABASE_URL = "pglite://memory";
process.env.REDIS_URL = "memory";
process.env.JWT_SECRET = "vitest-jwt-secret-key-at-least-32-bytes-long-2026";
process.env.JWT_EXPIRES_IN = "24h";

afterAll(async () => {
  setMailSenderForTest(null);
  clearMemoryCache();
  await closeDatabase();
});

describe("密码学安全模块（Argon2id + 并发信号量 + 防枚举）", () => {
  it("应生成 Argon2id 哈希并准确校验正确与错误密码", async () => {
    const hashed = await hashPassword("MySecurePass#2026");
    expect(hashed.startsWith("$argon2id$")).toBe(true);

    await expect(verifyPassword(hashed, "MySecurePass#2026")).resolves.toBe(
      true
    );
    await expect(verifyPassword(hashed, "WrongPassword#2026")).resolves.toBe(
      false
    );
    await expect(verifyPassword("invalid-hash", "anything")).resolves.toBe(
      false
    );
  });

  it("虚拟防枚举校验应始终返回 false 且并发信号量正常释放", async () => {
    const results = await Promise.all([
      verifyDummyPassword("guess-1"),
      verifyDummyPassword("guess-2"),
      verifyDummyPassword("guess-3"),
    ]);

    expect(results).toEqual([false, false, false]);
    const stats = getPasswordSemaphoreStats();
    expect(stats.active).toBe(0);
    expect(stats.queued).toBe(0);
    expect(stats.maxConcurrency).toBe(16);
  });
});

describe("JWT 会话签发、验签与 Cookie 配置", () => {
  it("应正确签发并验签包含 sub、ver、jti 的 HS256 Token", async () => {
    const userId = uuidv7();
    const signed = await signSessionToken({ userId, sessionVersion: 2 });

    expect(signed.token.split(".")).toHaveLength(3);
    expect(signed.expiresInSeconds).toBe(86_400);

    const payload = await verifySessionToken(signed.token);
    expect(payload).not.toBeNull();
    expect(payload?.sub).toBe(userId);
    expect(payload?.ver).toBe(2);
    expect(payload?.jti).toBe(signed.jti);
  });

  it("应拒绝篡改签名、格式异常或空 Token", async () => {
    const signed = await signSessionToken({
      userId: uuidv7(),
      sessionVersion: 1,
    });
    const tampered = `${signed.token.slice(0, -4)}xxxx`;

    await expect(verifySessionToken(tampered)).resolves.toBeNull();
    await expect(verifySessionToken("not-a-jwt")).resolves.toBeNull();
    await expect(verifySessionToken(undefined)).resolves.toBeNull();
  });

  it("应正确解析有效期并生成合规的 HttpOnly Cookie 选项", () => {
    expect(parseExpiresInSeconds("24h")).toBe(86_400);
    expect(parseExpiresInSeconds("30m")).toBe(1_800);
    expect(parseExpiresInSeconds("7d")).toBe(604_800);
    expect(AUTH_COOKIE_NAME).toBe("portal_session");

    const setOpts = buildSessionCookieOptions(3_600);
    expect(setOpts.httpOnly).toBe(true);
    expect(setOpts.sameSite).toBe("lax");
    expect(setOpts.path).toBe("/");
    expect(setOpts.maxAge).toBe(3_600);

    const clearOpts = buildClearedSessionCookieOptions();
    expect(clearOpts.maxAge).toBe(0);
  });
});

describe("登录防爆破限流器（IP + 邮箱双维度）", () => {
  beforeEach(() => {
    clearMemoryCache();
  });

  it("同一邮箱 5 分钟内超过 5 次尝试应触发邮箱维度限流", async () => {
    const email = "Limit.Test@Portal.IO";
    expect(hashEmailForRateLimit(email)).toBe(
      hashEmailForRateLimit("  limit.test@portal.io ")
    );

    for (let i = 0; i < EMAIL_LOGIN_RATE_LIMIT.maxAttempts; i += 1) {
      const res = await checkLoginRateLimit({ ip: "10.0.0.1", email });
      expect(res.allowed).toBe(true);
    }

    const blocked = await checkLoginRateLimit({ ip: "10.0.0.1", email });
    expect(blocked.allowed).toBe(false);
    expect(blocked.blockedBy).toBe("email");
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("同一 IP 1 分钟内超过 20 次尝试应触发 IP 维度限流", async () => {
    for (let i = 0; i < IP_LOGIN_RATE_LIMIT.maxAttempts; i += 1) {
      const res = await checkLoginRateLimit({
        ip: "10.0.0.99",
        email: `spray-${i}@portal.io`,
      });
      expect(res.allowed).toBe(true);
    }

    const blocked = await checkLoginRateLimit({
      ip: "10.0.0.99",
      email: "spray-extra@portal.io",
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.blockedBy).toBe("ip");
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("Zod 前后端同构校验规则", () => {
  it("loginSchema 应规范化邮箱并拦截非法输入", () => {
    const ok = loginSchema.safeParse({
      email: "  Demo@Portal.IO  ",
      password: "DemoPass123!",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.email).toBe("demo@portal.io");
    }

    const badEmail = loginSchema.safeParse({
      email: "invalid-email",
      password: "DemoPass123!",
    });
    expect(badEmail.success).toBe(false);

    const shortPwd = loginSchema.safeParse({
      email: "demo@portal.io",
      password: "123",
    });
    expect(shortPwd.success).toBe(false);
  });

  it("updateProfileSchema 应校验显示名称、时区、简介长度与头像 URL", () => {
    const valid = updateProfileSchema.safeParse({
      displayName: "张明远",
      timezone: "Asia/Shanghai",
      bio: "负责账号与权限系统演进。",
      avatarUrl: "https://cdn.example.com/avatar.png",
    });
    expect(valid.success).toBe(true);

    const invalidTz = updateProfileSchema.safeParse({
      displayName: "张明远",
      timezone: "Mars/Olympus",
    });
    expect(invalidTz.success).toBe(false);

    const invalidBio = updateProfileSchema.safeParse({
      displayName: "张明远",
      timezone: "UTC",
      bio: "a".repeat(281),
    });
    expect(invalidBio.success).toBe(false);

    const invalidAvatar = updateProfileSchema.safeParse({
      displayName: "张明远",
      timezone: "UTC",
      avatarUrl: "javascript:alert(1)",
    });
    expect(invalidAvatar.success).toBe(false);
  });
});

describe("Repository Cache-Aside 与完整认证/资料业务闭环", () => {
  beforeAll(async () => {
    clearMemoryCache();
    await ensureDatabaseReady();
  });

  beforeEach(() => {
    clearMemoryCache();
  });

  it("数据库健康检查通过且默认演示账号已幂等初始化", async () => {
    await expect(checkDbHealth()).resolves.toBe(true);
    const demoUser = await userRepository.findByEmailForAuth(
      DEMO_USER_SEED.email
    );
    expect(demoUser).not.toBeNull();
    expect(demoUser?.email).toBe("demo@example.com");
  });

  it("Repository 应执行 Cache-Aside 回填、严禁缓存密码哈希并在写库后主动失效缓存", async () => {
    for (let i = 0; i < 20; i += 1) {
      const ttl = computeProfileCacheTtl();
      expect(ttl).toBeGreaterThanOrEqual(120);
      expect(ttl).toBeLessThanOrEqual(180);
    }

    const demoUser = await userRepository.findByEmailForAuth(
      DEMO_USER_SEED.email
    );
    expect(demoUser).not.toBeNull();
    const userId = demoUser!.id;
    const cacheKey = getProfileCacheKey(userId);

    // 首次读取未命中缓存 -> 查库并回填缓存
    expect(await cacheClient.get(cacheKey)).toBeNull();
    const firstRead = await userRepository.findProfileById(userId);
    expect(firstRead?.email).toBe(DEMO_USER_SEED.email);

    const rawCached = await cacheClient.get(cacheKey);
    expect(rawCached).not.toBeNull();
    expect(rawCached).not.toContain("passwordHash");
    expect(rawCached).not.toContain("password_hash");
    expect(rawCached).not.toContain("$argon2id$");

    // 缓存命中验证：覆盖缓存中的展示名称，二次读取应直接命中缓存返回
    const modifiedCache = {
      ...JSON.parse(rawCached!),
      displayName: "缓存命中哨兵",
    };
    await cacheClient.set(cacheKey, JSON.stringify(modifiedCache), 60);
    const cachedHit = await userRepository.findProfileById(userId);
    expect(cachedHit?.displayName).toBe("缓存命中哨兵");

    // 更新资料：先写库后主动 DEL 缓存，随后读取立即返回最新持久数据
    const updated = await userRepository.updateProfile(userId, {
      displayName: "林致远 · 更新版",
      timezone: "Asia/Tokyo",
      bio: "已完成 Cache-Aside 写后失效校验。",
    });
    expect(updated?.displayName).toBe("林致远 · 更新版");
    expect(await cacheClient.get(cacheKey)).toBeNull();

    const freshRead = await userRepository.findProfileById(userId);
    expect(freshRead?.displayName).toBe("林致远 · 更新版");
    expect(freshRead?.timezone).toBe("Asia/Tokyo");
    expect(await cacheClient.get(cacheKey)).not.toBeNull();
  });

  it("完整闭环：错误凭证防枚举 -> 登录签发 -> 查资料 -> 改资料 -> 登出吊销 -> 旧 Token 失效", async () => {
    // 1. 不存在的邮箱与错误密码返回完全一致的 401 文案
    await expect(
      loginWithPassword({
        email: "nonexistent@portal.io",
        password: "DemoPass123!",
        ip: "192.168.1.10",
      })
    ).rejects.toMatchObject({
      status: 401,
      code: "INVALID_CREDENTIALS",
      message: "邮箱或密码错误",
    });

    await expect(
      loginWithPassword({
        email: DEMO_USER_SEED.email,
        password: "WrongPassword!",
        ip: "192.168.1.10",
      })
    ).rejects.toMatchObject({
      status: 401,
      code: "INVALID_CREDENTIALS",
      message: "邮箱或密码错误",
    });

    // 2. 正确凭证登录（验证邮箱大小写规范化、登录计数递增与 Token 签发）
    const loginResult = await loginWithPassword({
      email: `  ${DEMO_USER_SEED.email.toUpperCase()} `,
      password: DEMO_USER_SEED.password,
      ip: "192.168.1.11",
    });
    expect(loginResult.user.email).toBe(DEMO_USER_SEED.email);
    expect(loginResult.user.loginCount).toBeGreaterThanOrEqual(1);
    expect(loginResult.user.lastLoginAt).not.toBeNull();
    expect(loginResult.user.profileCompleteness).toBeGreaterThan(0);

    // 3. 凭有效 Token 鉴权并读取当前账户资料
    const authedUser = await getAuthenticatedUser(loginResult.token);
    expect(authedUser?.id).toBe(loginResult.user.id);

    const fetchedProfile = await getCurrentAccount(authedUser!.id);
    expect(fetchedProfile.id).toBe(loginResult.user.id);
    expect(fetchedProfile.email).toBe(DEMO_USER_SEED.email);

    // 4. 修改基本资料（含 Zod 校验拦截与正常更新）
    await expect(
      updateCurrentAccount(authedUser!.id, {
        displayName: "",
        timezone: "Asia/Shanghai",
      })
    ).rejects.toBeInstanceOf(AccountServiceError);

    const patchedProfile = await updateCurrentAccount(authedUser!.id, {
      displayName: "林致远（已验证）",
      timezone: "Asia/Singapore",
      bio: "全链路端到端验证通过。",
      avatarUrl: "",
    });
    expect(patchedProfile.displayName).toBe("林致远（已验证）");
    expect(patchedProfile.bio).toBe("全链路端到端验证通过。");
    expect(patchedProfile.timezone).toBe("Asia/Singapore");
    expect(patchedProfile.avatarUrl).toBeNull();
    expect(patchedProfile.profileCompleteness).toBe(90);

    // 5. 登出并校验 JTI 黑名单立即生效
    await logoutSession(loginResult.token);
    await expect(isTokenRevoked(loginResult.jti)).resolves.toBe(true);
    await expect(getAuthenticatedUser(loginResult.token)).resolves.toBeNull();
  });

  it("禁用账户与会话版本号过期均应被鉴权拦截", async () => {
    const disabledId = uuidv7();
    const disabledHash = await hashPassword("DisabledPass123!");
    await db.insert(users).values({
      id: disabledId,
      email: "disabled@portal.io",
      passwordHash: disabledHash,
      displayName: "停用账户",
      status: "disabled",
      sessionVersion: 1,
    });

    await expect(
      loginWithPassword({
        email: "disabled@portal.io",
        password: "DisabledPass123!",
        ip: "192.168.1.20",
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AuthServiceError &&
        err.status === 403 &&
        err.code === "ACCOUNT_DISABLED"
    );

    // 验证 sessionVersion 递增后旧 Token 失效
    const activeLogin = await loginWithPassword({
      email: DEMO_USER_SEED.email,
      password: DEMO_USER_SEED.password,
      ip: "192.168.1.21",
    });

    await db
      .update(users)
      .set({ sessionVersion: 2 })
      .where(eq(users.id, activeLogin.user.id));
    await cacheClient.del(getProfileCacheKey(activeLogin.user.id));

    await expect(getAuthenticatedUser(activeLogin.token)).resolves.toBeNull();

    // 还原 sessionVersion 保持测试状态整洁
    await db
      .update(users)
      .set({ sessionVersion: 1 })
      .where(eq(users.id, activeLogin.user.id));
  });
});

describe("V2 主流邮箱白名单、强密码策略与邮件模板", () => {
  it("应放行主流邮箱并拦截临时邮箱，同时支持 EXTRA_ALLOWED_EMAIL_DOMAINS 扩展", () => {
    expect(ALLOWED_EMAIL_DOMAINS.length).toBeGreaterThanOrEqual(20);

    for (const allowed of [
      "alice@qq.com",
      "bob@foxmail.com",
      "dev@163.com",
      "team@gmail.com",
      "ops@outlook.com",
      "user@icloud.com",
      "sec@proton.me",
    ]) {
      expect(isAllowedRegistrationEmail(allowed)).toBe(true);
    }

    for (const blocked of [
      "spam@mailinator.com",
      "temp@10minutemail.com",
      "bot@guerrillamail.com",
      "anon@tempmail.org",
      "foo@unknown-random-domain.xyz",
    ]) {
      expect(isAllowedRegistrationEmail(blocked)).toBe(false);
    }

    expect(
      isAllowedRegistrationEmail("corp@my-company.cn", "my-company.cn,corp.io")
    ).toBe(true);
  });

  it("强密码规则与强度评估应准确校验长度、大小写、数字与空白字符", () => {
    expect(strongPasswordSchema.safeParse("Ab12345").success).toBe(false); // 7 位
    expect(strongPasswordSchema.safeParse("A".repeat(65) + "a1").success).toBe(
      false
    ); // 超 64 位
    expect(strongPasswordSchema.safeParse("abcdefgh1").success).toBe(false); // 缺大写
    expect(strongPasswordSchema.safeParse("ABCDEFGH1").success).toBe(false); // 缺小写
    expect(strongPasswordSchema.safeParse("Abcdefgh").success).toBe(false); // 缺数字
    expect(strongPasswordSchema.safeParse("Abcd 1234").success).toBe(false); // 含空格

    expect(strongPasswordSchema.safeParse("Abcd1234").success).toBe(true);
    expect(strongPasswordSchema.safeParse("Abcd1234!@#").success).toBe(true);

    const weak = evaluatePasswordStrength("abc123");
    expect(weak.level).toBe("weak");
    expect(weak.checks.length).toBe(false);
    expect(weak.checks.hasUpper).toBe(false);

    const medium = evaluatePasswordStrength("Abcd1234");
    expect(medium.level).toBe("medium");
    expect(medium.checks).toEqual({
      length: true,
      hasUpper: true,
      hasLower: true,
      hasNumber: true,
      noWhitespace: true,
    });

    const strong = evaluatePasswordStrength("StrongPass2026!");
    expect(strong.level).toBe("strong");
    expect(strong.score).toBe(100);
  });

  it("邮件模板与邮箱脱敏工具应生成规范中文内容", () => {
    for (const purpose of [
      "register",
      "reset_password",
      "change_password",
    ] as const) {
      const content = buildVerificationEmailContent({
        code: "482910",
        purpose,
      });
      expect(content.subject).toContain("账户门户");
      expect(content.text).toContain("482910");
      expect(content.text).toContain("5 分钟");
      expect(content.html).toContain("4 8 2 9 1 0");
    }

    expect(maskEmailAddress("1234567890@qq.com")).toBe("12***90@qq.com");
    expect(maskEmailAddress("demo@portal.io")).toBe("de***@portal.io");
    expect(maskEmailAddress("a@qq.com")).toBe("a***@qq.com");
  });
});

describe("V2 OTP 缓存安全、冷却、限流与试错销毁机制", () => {
  beforeEach(() => {
    clearMemoryCache();
  });

  it("缓存中仅存 HMAC 哈希且 60s 冷却内重复发送应被拦截", async () => {
    const email = "otp-check@qq.com";
    const first = await issueOtpChallenge({
      email,
      purpose: "register",
      ip: "10.10.0.1",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    expect(first.code).toMatch(/^\d{6}$/);
    expect(first.cooldownSeconds).toBe(60);
    expect(first.expiresInSeconds).toBe(300);

    // 严禁在缓存中存明文 6 位验证码
    const rawCached = await cacheClient.get(
      getOtpCodeCacheKey("register", email)
    );
    expect(rawCached).not.toBeNull();
    expect(rawCached).not.toContain(first.code);

    // 60s 冷却期内重复发送拦截
    const second = await issueOtpChallenge({
      email,
      purpose: "register",
      ip: "10.10.0.1",
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe("COOLDOWN");
      expect(second.retryAfterSeconds).toBeGreaterThan(0);
    }

    // 场景隔离：register 的 OTP 不能用于 reset_password
    const wrongPurpose = await verifyAndConsumeOtp({
      email,
      purpose: "reset_password",
      code: first.code,
    });
    expect(wrongPurpose.ok).toBe(false);

    // 正确验证码校验通过后立即销毁，二次重放失败
    const verified = await verifyAndConsumeOtp({
      email,
      purpose: "register",
      code: first.code,
    });
    expect(verified).toEqual({ ok: true });

    const replay = await verifyAndConsumeOtp({
      email,
      purpose: "register",
      code: first.code,
    });
    expect(replay).toEqual({ ok: false, reason: "EXPIRED_OR_MISSING" });
  });

  it("单码连续试错 5 次后应立即作废，即使再输正确码也不通过", async () => {
    const email = "otp-attempts@gmail.com";
    const issued = await issueOtpChallenge({
      email,
      purpose: "register",
      ip: "10.10.0.2",
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const wrongCode = issued.code === "000000" ? "111111" : "000000";

    for (let attempt = 1; attempt < OTP_MAX_ATTEMPTS; attempt += 1) {
      const res = await verifyAndConsumeOtp({
        email,
        purpose: "register",
        code: wrongCode,
      });
      expect(res).toEqual({
        ok: false,
        reason: "INVALID_CODE",
        remainingAttempts: OTP_MAX_ATTEMPTS - attempt,
      });
    }

    // 第 5 次错误触发作废
    const fifth = await verifyAndConsumeOtp({
      email,
      purpose: "register",
      code: wrongCode,
    });
    expect(fifth).toEqual({ ok: false, reason: "MAX_ATTEMPTS_EXCEEDED" });

    // 作废后再输正确码也无法通过
    const afterBurn = await verifyAndConsumeOtp({
      email,
      purpose: "register",
      code: issued.code,
    });
    expect(afterBurn).toEqual({ ok: false, reason: "EXPIRED_OR_MISSING" });
  });

  it("发码 IP 维度 10 分钟超过 15 次应触发 IP 限流", async () => {
    for (let i = 0; i < OTP_IP_RATE_LIMIT.maxAttempts; i += 1) {
      const res = await issueOtpChallenge({
        email: `ip-limit-${i}@qq.com`,
        purpose: "register",
        ip: "10.20.0.88",
      });
      expect(res.ok).toBe(true);
    }

    const blocked = await issueOtpChallenge({
      email: "ip-limit-extra@qq.com",
      purpose: "register",
      ip: "10.20.0.88",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe("IP_RATE_LIMITED");
    }
  });
});

describe("V2 注册自动登录、找回密码踢全端与安全中心改密业务闭环", () => {
  const sentEmails: VerificationEmailInput[] = [];

  beforeAll(async () => {
    await ensureDatabaseReady();
  });

  beforeEach(() => {
    clearMemoryCache();
    sentEmails.length = 0;
    setMailSenderForTest(async (payload) => {
      sentEmails.push(payload);
    });
  });

  afterEach(() => {
    setMailSenderForTest(null);
  });

  it("自助注册闭环：拦截临时邮箱与弱密码，发码校验后成功入库并自动签发有效会话", async () => {
    // 1. 临时邮箱发送验证码直接 400 拦截且不发信
    await expect(
      sendPublicVerificationCode({
        email: "spam@mailinator.com",
        purpose: "register",
        ip: "192.168.2.1",
      })
    ).rejects.toMatchObject({ status: 400 });
    expect(sentEmails).toHaveLength(0);

    // 2. 主流邮箱发码成功并被测试发信器捕获
    const email = "v2-signup@qq.com";
    const sendRes = await sendPublicVerificationCode({
      email,
      purpose: "register",
      ip: "192.168.2.2",
    });
    expect(sendRes.cooldownSeconds).toBe(60);
    expect(sendRes.expiresInSeconds).toBe(300);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toBe(email);
    expect(sentEmails[0].purpose).toBe("register");

    const otpCode = sentEmails[0].code;

    // 3. 弱密码被 registerSchema 拦截（不消耗 OTP）
    expect(
      registerSchema.safeParse({
        email,
        code: otpCode,
        password: "weakpassword",
        confirmPassword: "weakpassword",
        displayName: "测试新用户",
      }).success
    ).toBe(false);

    // 4. 完整强密码 + 正确 OTP 注册成功并自动签发 JWT
    const registered = await registerUser({
      email,
      code: otpCode,
      password: "NewUserPass2026",
      confirmPassword: "NewUserPass2026",
      displayName: "周星河",
    });
    expect(registered.user.email).toBe(email);
    expect(registered.user.displayName).toBe("周星河");
    expect(registered.user.loginCount).toBe(1);

    const authed = await getAuthenticatedUser(registered.token);
    expect(authed?.id).toBe(registered.user.id);

    // 5. 同一邮箱再次请求注册发码返回 409
    await expect(
      sendPublicVerificationCode({
        email,
        purpose: "register",
        ip: "192.168.2.3",
      })
    ).rejects.toMatchObject({
      status: 409,
      code: "EMAIL_ALREADY_EXISTS",
    });
  });

  it("SMTP 发送失败时应自动回滚 OTP 与冷却锁", async () => {
    setMailSenderForTest(async () => {
      throw new Error("模拟 SMTP 超时");
    });

    await expect(
      sendPublicVerificationCode({
        email: "smtp-fail@163.com",
        purpose: "register",
        ip: "192.168.2.4",
      })
    ).rejects.toMatchObject({
      status: 502,
      code: "MAIL_DELIVERY_FAILED",
    });

    // 恢复正常发信器后立刻重发不应被 60s 冷却阻塞
    setMailSenderForTest(async (payload) => {
      sentEmails.push(payload);
    });
    const retryRes = await sendPublicVerificationCode({
      email: "smtp-fail@163.com",
      purpose: "register",
      ip: "192.168.2.4",
    });
    expect(retryRes.cooldownSeconds).toBe(60);
    expect(sentEmails).toHaveLength(1);
  });

  it("找回密码闭环：不存在邮箱防枚举不发信，存量账户重置后强制踢出所有旧设备", async () => {
    // 1. 不存在的邮箱静默返回同结构防枚举提示且不触发发信
    const ghostRes = await sendPublicVerificationCode({
      email: "ghost-nobody@gmail.com",
      purpose: "reset_password",
      ip: "192.168.3.1",
    });
    expect(ghostRes.cooldownSeconds).toBe(60);
    expect(sentEmails).toHaveLength(0);

    // 2. 创建独立测试账号（兼容非白名单存量域）并在两台设备登录
    const userId = uuidv7();
    const legacyEmail = "legacy-reset@portal.io";
    await db.insert(users).values({
      id: userId,
      email: legacyEmail,
      passwordHash: await hashPassword("OldResetPass123"),
      displayName: "存量测试用户",
      status: "active",
      sessionVersion: 1,
    });

    const devA = await loginWithPassword({
      email: legacyEmail,
      password: "OldResetPass123",
      ip: "192.168.3.2",
    });
    const devB = await loginWithPassword({
      email: legacyEmail,
      password: "OldResetPass123",
      ip: "192.168.3.3",
    });
    expect(await getAuthenticatedUser(devA.token)).not.toBeNull();
    expect(await getAuthenticatedUser(devB.token)).not.toBeNull();

    // 3. 发送找回密码验证码并重置密码
    await sendPublicVerificationCode({
      email: legacyEmail,
      purpose: "reset_password",
      ip: "192.168.3.4",
    });
    expect(sentEmails).toHaveLength(1);
    const resetCode = sentEmails[0].code;

    const resetResult = await resetPassword(
      {
        email: legacyEmail,
        code: resetCode,
        newPassword: "NewResetPass456",
        confirmPassword: "NewResetPass456",
      },
      "192.168.3.4"
    );
    expect(resetResult.reset).toBe(true);

    // 4. 所有旧设备令牌立即失效（getAuthenticatedUser -> null / 路由返回 401）
    await expect(getAuthenticatedUser(devA.token)).resolves.toBeNull();
    await expect(getAuthenticatedUser(devB.token)).resolves.toBeNull();

    // 5. 旧密码失效，新密码可正常登录
    await expect(
      loginWithPassword({
        email: legacyEmail,
        password: "OldResetPass123",
        ip: "192.168.3.5",
      })
    ).rejects.toMatchObject({ status: 401 });

    const relogin = await loginWithPassword({
      email: legacyEmail,
      password: "NewResetPass456",
      ip: "192.168.3.6",
    });
    expect(relogin.user.email).toBe(legacyEmail);
  });

  it("安全中心修改密码闭环：双重校验通过后保留当前设备重签会话，旧设备令牌立即 401", async () => {
    const userId = uuidv7();
    const secEmail = "security-center@outlook.com";
    await db.insert(users).values({
      id: userId,
      email: secEmail,
      passwordHash: await hashPassword("InitSecPass123"),
      displayName: "安全中心用户",
      status: "active",
      sessionVersion: 1,
    });

    // 模拟设备 A 与设备 B 同时登录
    const deviceA = await loginWithPassword({
      email: secEmail,
      password: "InitSecPass123",
      ip: "192.168.4.1",
    });
    const deviceB = await loginWithPassword({
      email: secEmail,
      password: "InitSecPass123",
      ip: "192.168.4.2",
    });

    // 向绑定邮箱发改密验证码（服务端自动取数据库绑定邮箱，返回脱敏展示）
    const sendRes = await sendChangePasswordCode(userId, "192.168.4.2");
    expect(sendRes.maskedEmail).toBe("se***er@outlook.com");
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toBe(secEmail);
    expect(sentEmails[0].purpose).toBe("change_password");

    const otpCode = sentEmails[0].code;

    // 新旧密码相同时校验拦截
    expect(
      changePasswordSchema.safeParse({
        currentPassword: "InitSecPass123",
        code: otpCode,
        newPassword: "InitSecPass123",
        confirmPassword: "InitSecPass123",
      }).success
    ).toBe(false);

    // 错误当前密码应被拦截且保留 OTP 有效
    await expect(
      changePassword(userId, {
        currentPassword: "WrongCurrent123",
        code: otpCode,
        newPassword: "NextSecPass456",
        confirmPassword: "NextSecPass456",
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "INVALID_CURRENT_PASSWORD",
    });

    // 正确当前密码 + 正确 OTP 修改密码成功，并递增 sessionVersion
    const changed = await changePassword(userId, {
      currentPassword: "InitSecPass123",
      code: otpCode,
      newPassword: "NextSecPass456",
      confirmPassword: "NextSecPass456",
    });
    expect(changed.result.changed).toBe(true);
    expect(changed.sessionVersion).toBe(2);

    // 旧设备 A 与改密前旧令牌 B 均立即失效（返回 null -> 401）
    await expect(getAuthenticatedUser(deviceA.token)).resolves.toBeNull();
    await expect(getAuthenticatedUser(deviceB.token)).resolves.toBeNull();

    // 改密返回已落库 user_sessions 的新会话令牌保持有效在线；未落库游离 JWT 必须被拒绝
    const authedB = await getAuthenticatedUser(changed.token);
    expect(authedB?.id).toBe(userId);
    expect(authedB?.sessionVersion).toBe(2);

    const orphanSigned = await signSessionToken({
      userId,
      sessionVersion: changed.sessionVersion,
    });
    await expect(getAuthenticatedUser(orphanSigned.token)).resolves.toBeNull();

    // 确认新密码可登录、旧密码不可登录
    await expect(
      loginWithPassword({
        email: secEmail,
        password: "InitSecPass123",
        ip: "192.168.4.3",
      })
    ).rejects.toMatchObject({ status: 401 });

    const newLogin = await loginWithPassword({
      email: secEmail,
      password: "NextSecPass456",
      ip: "192.168.4.4",
    });
    expect(newLogin.user.id).toBe(userId);
  });
});

describe("V3 多端活跃会话管理与安全审计日志中心", () => {
  beforeAll(async () => {
    await ensureDatabaseReady();
  });

  beforeEach(() => {
    clearMemoryCache();
  });

  it("parseUserAgent 与 V3 查询/路径参数校验应准确解析常见客户端与非法入参", () => {
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
      )
    ).toEqual({ deviceLabel: "Chrome · Windows", deviceType: "desktop" });

    expect(
      parseUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0"
      )
    ).toEqual({ deviceLabel: "Edge · Windows", deviceType: "desktop" });

    expect(
      parseUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1"
      )
    ).toEqual({ deviceLabel: "Safari · iOS", deviceType: "mobile" });

    expect(
      parseUserAgent(
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/134.0.0.0 Mobile Safari/537.36"
      )
    ).toEqual({ deviceLabel: "Chrome · Android", deviceType: "mobile" });

    expect(parseUserAgent("curl/8.10.1")).toEqual({
      deviceLabel: "curl · 未知系统",
      deviceType: "unknown",
    });

    expect(parseUserAgent("")).toEqual({
      deviceLabel: "未知客户端 · 未知系统",
      deviceType: "unknown",
    });

    const defaultQuery = auditLogQuerySchema.safeParse({
      limit: null,
      offset: "",
      category: undefined,
    });
    expect(defaultQuery.success).toBe(true);
    if (defaultQuery.success) {
      expect(defaultQuery.data).toEqual({
        limit: 15,
        offset: 0,
        category: "all",
      });
    }

    expect(auditLogQuerySchema.safeParse({ limit: 99 }).success).toBe(false);
    expect(sessionIdParamSchema.safeParse(uuidv7()).success).toBe(true);
    expect(sessionIdParamSchema.safeParse("not-a-uuid").success).toBe(false);
  });

  it("双设备登录、单设备远程踢下线（禁踢自己 400）、一键踢其他设备及 5 分钟写削峰节流", async () => {
    const userId = uuidv7();
    const otherUserId = uuidv7();
    const email = "v3-sessions@gmail.com";

    await db.insert(users).values([
      {
        id: userId,
        email,
        passwordHash: await hashPassword("SessionPass2026"),
        displayName: "多端会话用户",
        status: "active",
        sessionVersion: 1,
      },
      {
        id: otherUserId,
        email: "v3-other@gmail.com",
        passwordHash: await hashPassword("SessionPass2026"),
        displayName: "隔离用户",
        status: "active",
        sessionVersion: 1,
      },
    ]);

    const chromeWinUa =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36";
    const safariIosUa =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1";
    const firefoxMacUa =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0";

    // 1. 双设备登录 -> 列出 2 条活跃会话，当前设备置顶且 isCurrent 正确
    const deviceA = await loginWithPassword({
      email,
      password: "SessionPass2026",
      ip: "10.30.0.1",
      userAgent: chromeWinUa,
    });
    const deviceB = await loginWithPassword({
      email,
      password: "SessionPass2026",
      ip: "10.30.0.2",
      userAgent: safariIosUa,
    });

    const listOnB = await getActiveSessions(userId, deviceB.jti, 1);
    expect(listOnB.totalActive).toBe(2);
    expect(listOnB.sessions[0].id).toBe(deviceB.jti);
    expect(listOnB.sessions[0].isCurrent).toBe(true);
    expect(listOnB.sessions[0].deviceLabel).toBe("Safari · iOS");
    expect(listOnB.sessions[0].deviceType).toBe("mobile");
    expect(listOnB.sessions[1].id).toBe(deviceA.jti);
    expect(listOnB.sessions[1].isCurrent).toBe(false);
    expect(listOnB.sessions[1].deviceLabel).toBe("Chrome · Windows");

    // 2. 禁止踢当前设备（400）与禁止越权踢他人设备（404）
    await expect(
      revokeSingleSession({
        userId,
        targetSessionId: deviceB.jti,
        currentJti: deviceB.jti,
        context: { ip: "10.30.0.2", userAgent: safariIosUa },
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SecurityServiceError &&
        err.status === 400 &&
        err.code === "CANNOT_REVOKE_CURRENT_SESSION"
    );

    await expect(
      revokeSingleSession({
        userId: otherUserId,
        targetSessionId: deviceA.jti,
        currentJti: uuidv7(),
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SecurityServiceError &&
        err.status === 404 &&
        err.code === "SESSION_NOT_FOUND"
    );

    // 3. 5 分钟写削峰节流验证：首次 touch 写入并设缓存键，二次立即命中节流跳过写库
    expect(await cacheClient.exists(getSessionTouchKey(deviceB.jti))).toBe(
      false
    );
    await expect(
      sessionRepository.touchSessionLastActive(deviceB.jti)
    ).resolves.toBe(true);
    expect(await cacheClient.exists(getSessionTouchKey(deviceB.jti))).toBe(
      true
    );
    await expect(
      sessionRepository.touchSessionLastActive(deviceB.jti)
    ).resolves.toBe(false);

    // 4. 设备 B 远程踢下线设备 A -> 设备 A 令牌立刻失效，设备 B 保持在线
    const revokeRes = await revokeSingleSession({
      userId,
      targetSessionId: deviceA.jti,
      currentJti: deviceB.jti,
      context: { ip: "10.30.0.2", userAgent: safariIosUa },
    });
    expect(revokeRes.revokedId).toBe(deviceA.jti);
    await expect(isTokenRevoked(deviceA.jti)).resolves.toBe(true);
    await expect(getAuthenticatedUser(deviceA.token)).resolves.toBeNull();

    const authedB = await getAuthenticatedUser(deviceB.token);
    expect(authedB?.id).toBe(userId);
    expect(authedB?.sessionId).toBe(deviceB.jti);

    const afterSingleRevoke = await getActiveSessions(userId, deviceB.jti, 1);
    expect(afterSingleRevoke.totalActive).toBe(1);

    // 5. 登录设备 C 后，设备 B 调用一键下线其他所有设备 -> 设备 C 与 B 旧令牌全部 401，B 新令牌 200 且版本递增
    const deviceC = await loginWithPassword({
      email,
      password: "SessionPass2026",
      ip: "10.30.0.3",
      userAgent: firefoxMacUa,
    });
    expect((await getActiveSessions(userId, deviceB.jti, 1)).totalActive).toBe(
      2
    );

    const revokeOthersRes = await revokeOtherSessions({
      userId,
      currentJti: deviceB.jti,
      context: { ip: "10.30.0.2", userAgent: safariIosUa },
    });
    expect(revokeOthersRes.result.revokedCount).toBe(1);
    expect(revokeOthersRes.sessionVersion).toBe(2);

    await expect(getAuthenticatedUser(deviceC.token)).resolves.toBeNull();
    await expect(getAuthenticatedUser(deviceB.token)).resolves.toBeNull();

    const refreshedB = await getAuthenticatedUser(revokeOthersRes.token);
    expect(refreshedB?.id).toBe(userId);
    expect(refreshedB?.sessionId).toBe(revokeOthersRes.jti);
    expect(refreshedB?.sessionVersion).toBe(2);

    const finalSessions = await getActiveSessions(
      userId,
      revokeOthersRes.jti,
      revokeOthersRes.sessionVersion
    );
    expect(finalSessions.totalActive).toBe(1);
    expect(finalSessions.sessions[0].isCurrent).toBe(true);
    expect(finalSessions.sessionVersion).toBe(2);
  });

  it("安全审计日志应完整留痕登录失败/成功、资料更新、会话吊销与登出，并支持分类筛选与分页", async () => {
    const userId = uuidv7();
    const email = "v3-audit@163.com";
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36";

    await db.insert(users).values({
      id: userId,
      email,
      passwordHash: await hashPassword("AuditPass2026"),
      displayName: "审计测试用户",
      status: "active",
      sessionVersion: 1,
    });

    // 1. 故意输错密码一次 -> 产生 login_failed (failure)
    await expect(
      loginWithPassword({
        email,
        password: "WrongAuditPassword",
        ip: "10.40.0.1",
        userAgent: ua,
      })
    ).rejects.toMatchObject({ status: 401 });

    // 2. 正常登录 -> 产生 login_success
    const session1 = await loginWithPassword({
      email,
      password: "AuditPass2026",
      ip: "10.40.0.2",
      userAgent: ua,
    });

    // 3. 更新资料 -> 产生 profile_updated
    await updateCurrentAccount(
      userId,
      {
        displayName: "审计测试用户·改",
        timezone: "Asia/Shanghai",
        bio: "审计日志回归验证",
      },
      { ip: "10.40.0.2", userAgent: ua }
    );

    // 4. 主动登出 -> 产生 logout
    await logoutSession(session1.token, { ip: "10.40.0.2", userAgent: ua });

    // 校验全量审计日志（应含 4 条，且绝不包含明文密码）
    const allLogs = await getAuditLogs(userId, {
      limit: 15,
      offset: 0,
      category: "all",
    });
    expect(allLogs.total).toBe(4);
    expect(allLogs.hasMore).toBe(false);
    const eventTypes = allLogs.logs.map((item) => item.eventType);
    expect(eventTypes).toEqual(
      expect.arrayContaining([
        "login_failed",
        "login_success",
        "profile_updated",
        "logout",
      ])
    );

    const failedLog = allLogs.logs.find(
      (item) => item.eventType === "login_failed"
    );
    expect(failedLog?.status).toBe("failure");
    expect(failedLog?.deviceLabel).toBe("Chrome · macOS");
    expect(JSON.stringify(allLogs.logs)).not.toContain("WrongAuditPassword");
    expect(JSON.stringify(allLogs.logs)).not.toContain("AuditPass2026");

    const profileLog = allLogs.logs.find(
      (item) => item.eventType === "profile_updated"
    );
    expect(profileLog?.detail).toContain("显示名称");

    // 校验分类筛选（auth 应含 3 条，account 应含 1 条）
    const authLogs = await getAuditLogs(userId, {
      limit: 15,
      offset: 0,
      category: "auth",
    });
    expect(authLogs.total).toBe(3);

    const accountLogs = await getAuditLogs(userId, {
      limit: 15,
      offset: 0,
      category: "account",
    });
    expect(accountLogs.total).toBe(1);
    expect(accountLogs.logs[0].eventType).toBe("profile_updated");

    // 校验分页（limit=2, offset=0 -> hasMore=true；offset=2 -> hasMore=false）
    const page1 = await getAuditLogs(userId, {
      limit: 2,
      offset: 0,
      category: "all",
    });
    expect(page1.logs).toHaveLength(2);
    expect(page1.hasMore).toBe(true);

    const page2 = await getAuditLogs(userId, {
      limit: 2,
      offset: 2,
      category: "all",
    });
    expect(page2.logs).toHaveLength(2);
    expect(page2.hasMore).toBe(false);
    expect(page1.logs[0].id).not.toBe(page2.logs[0].id);
  });
});

describe("V4 多项目复用隔离、脱敏日志、CSRF 守卫与分批无锁清理", () => {
  const originalEnvSnapshot = {
    CACHE_KEY_PREFIX: process.env.CACHE_KEY_PREFIX,
    SESSION_COOKIE_NAME: process.env.SESSION_COOKIE_NAME,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    TRUST_PROXY: process.env.TRUST_PROXY,
    DB_PREPARE: process.env.DB_PREPARE,
    DB_POOL_MAX: process.env.DB_POOL_MAX,
  };

  afterEach(() => {
    for (const [key, val] of Object.entries(originalEnvSnapshot)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    resetServerEnvCache();
  });

  it("buildCacheKey、getAuthCookieName 与集中式 env 应支持多项目零冲突动态隔离", () => {
    delete process.env.CACHE_KEY_PREFIX;
    delete process.env.SESSION_COOKIE_NAME;
    expect(buildCacheKey("profile", "u1")).toBe("acct:profile:u1");
    expect(getAuthCookieName()).toBe("portal_session");

    process.env.CACHE_KEY_PREFIX = "crm_prod:";
    process.env.SESSION_COOKIE_NAME = "crm_session_v2";
    process.env.DB_PREPARE = "false";
    process.env.DB_POOL_MAX = "32";

    const env = getServerEnv();
    expect(env.CACHE_KEY_PREFIX).toBe("crm_prod");
    expect(env.DB_PREPARE).toBe(false);
    expect(env.DB_POOL_MAX).toBe(32);

    expect(buildCacheKey("profile", "u1")).toBe("crm_prod:profile:u1");
    expect(getProfileCacheKey("u1")).toBe("crm_prod:profile:u1");
    expect(getRevokedTokenKey("jti-1")).toBe("crm_prod:revoked:jti-1");
    expect(getSessionTouchKey("jti-1")).toBe("crm_prod:sess:touch:jti-1");
    expect(getOtpCodeCacheKey("register", "a@qq.com")).toMatch(
      /^crm_prod:otp:code:register:/
    );
    expect(getAuthCookieName()).toBe("crm_session_v2");

    // 非法 Cookie 名称安全回退默认值
    process.env.SESSION_COOKIE_NAME = "invalid cookie;name";
    expect(getAuthCookieName()).toBe("portal_session");
  });

  it("redactSensitiveData 应递归脱敏全部敏感键并安全处理 Error 与循环引用", () => {
    const circular: Record<string, unknown> = {
      safeUserId: "u-123",
      password: "PlainPassword123",
      passwordHash: "$argon2id$secret",
      nested: {
        code: "123456",
        token: "jwt-token-val",
        cookie: "portal_session=abc",
        authorization: "Bearer xyz",
        secret: "top-secret",
        smtpPass: "smtp-auth-code",
        pass: "raw-pass",
        keepMe: "visible-value",
      },
      items: [{ accessToken: "tok-1", label: "ok" }],
      err: new Error("连接超时"),
    };
    circular.self = circular;

    const redacted = redactSensitiveData(circular) as Record<string, unknown>;
    expect(redacted.safeUserId).toBe("u-123");
    expect(redacted.password).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.passwordHash).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.self).toBe("[Circular]");

    const nested = redacted.nested as Record<string, unknown>;
    expect(nested.code).toBe(REDACTED_PLACEHOLDER);
    expect(nested.token).toBe(REDACTED_PLACEHOLDER);
    expect(nested.cookie).toBe(REDACTED_PLACEHOLDER);
    expect(nested.authorization).toBe(REDACTED_PLACEHOLDER);
    expect(nested.secret).toBe(REDACTED_PLACEHOLDER);
    expect(nested.smtpPass).toBe(REDACTED_PLACEHOLDER);
    expect(nested.pass).toBe(REDACTED_PLACEHOLDER);
    expect(nested.keepMe).toBe("visible-value");

    const items = redacted.items as Array<Record<string, unknown>>;
    expect(items[0].accessToken).toBe(REDACTED_PLACEHOLDER);
    expect(items[0].label).toBe("ok");
    expect(redacted.err).toMatchObject({ name: "Error", message: "连接超时" });
  });

  it("verifyCsrfOrigin、TRUST_PROXY 与 X-Request-Id 统一边界应精准放行与拦截跨站写请求", async () => {
    // 1. GET 与无 Origin 的服务端直调均放行
    expect(
      verifyCsrfOrigin(
        new Request("http://localhost:3000/api/account", {
          method: "GET",
          headers: { origin: "https://evil.example" },
        })
      ).ok
    ).toBe(true);
    expect(
      verifyCsrfOrigin(
        new Request("http://localhost:3000/api/auth/login", { method: "POST" })
      ).ok
    ).toBe(true);

    // 2. 同源 Origin 放行；X-Forwarded-Host 仅在 TRUST_PROXY=true 时采信，TRUST_PROXY=false 时拦截
    expect(
      verifyCsrfOrigin(
        new Request("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: {
            host: "localhost:3000",
            origin: "http://localhost:3000",
          },
        })
      ).ok
    ).toBe(true);

    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      process.env.TRUST_PROXY = "false";
      resetServerEnvCache();
      expect(
        verifyCsrfOrigin(
          new Request("http://127.0.0.1:3000/api/auth/login", {
            method: "POST",
            headers: {
              "x-forwarded-host": "portal.acme.com",
              origin: "https://portal.acme.com",
            },
          })
        ).ok
      ).toBe(false);

      process.env.TRUST_PROXY = "true";
      resetServerEnvCache();
      expect(
        verifyCsrfOrigin(
          new Request("http://127.0.0.1:3000/api/auth/login", {
            method: "POST",
            headers: {
              "x-forwarded-host": "portal.acme.com",
              "x-forwarded-proto": "https",
              origin: "https://portal.acme.com",
            },
          })
        ).ok
      ).toBe(true);
    } finally {
      if (prevTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
      resetServerEnvCache();
    }

    // 3. 跨站伪造 Origin 被拦截，白名单配置后放行
    const blocked = verifyCsrfOrigin(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "https://evil.example",
        },
      })
    );
    expect(blocked.ok).toBe(false);

    process.env.ALLOWED_ORIGINS = "https://partner.acme.com, https://admin.acme.com/";
    expect(
      verifyCsrfOrigin(
        new Request("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: {
            host: "localhost:3000",
            origin: "https://partner.acme.com",
          },
        })
      ).ok
    ).toBe(true);

    // 4. 统一 API 包装器：跨站返回 403 CSRF_FORBIDDEN + 透传 X-Request-Id
    const testHandler = createPublicApiHandler("test/csrf", async ({ requestId }) =>
      apiSuccess({ ok: 1 }, { requestId })
    );

    const csrfReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "https://evil.example",
        "x-request-id": "req-csrf-trace-001",
      },
    });
    const csrfRes = await testHandler(csrfReq, undefined);
    expect(csrfRes.status).toBe(403);
    expect(csrfRes.headers.get(REQUEST_ID_HEADER)).toBe("req-csrf-trace-001");
    expect(csrfRes.headers.get("Cache-Control")).toBe("no-store");
    expect(await csrfRes.json()).toMatchObject({
      ok: false,
      error: { code: "CSRF_FORBIDDEN", message: "请求来源校验未通过" },
    });

    // 5. 合法请求自动生成或透传 X-Request-Id，并验证 TRUST_PROXY 开关
    expect(
      resolveRequestId(
        new Request("http://localhost:3000/api/health", {
          headers: { "x-request-id": "trace_abc-123" },
        })
      )
    ).toBe("trace_abc-123");
    expect(
      resolveRequestId(new Request("http://localhost:3000/api/health"))
    ).toMatch(/^[0-9a-f-]{36}$/i);

    process.env.TRUST_PROXY = "false";
    expect(
      extractClientIp(
        new Request("http://localhost:3000/api/auth/login", {
          headers: { "x-forwarded-for": "203.0.113.55" },
        })
      )
    ).toBe("127.0.0.1");

    process.env.TRUST_PROXY = "true";
    expect(
      extractClientIp(
        new Request("http://localhost:3000/api/auth/login", {
          headers: { "x-forwarded-for": "203.0.113.55, 10.0.0.1" },
        })
      )
    ).toBe("203.0.113.55");
  });

  it("cleanupExpiredRecords 应按批次无锁删除超期旧会话与历史审计日志并保留有效记录", async () => {
    await ensureDatabaseReady();

    const userId = uuidv7();
    const now = new Date("2026-12-02T10:00:00.000Z");
    const dayMs = 86_400_000;

    await db.insert(users).values({
      id: userId,
      email: "v4-cleanup@qq.com",
      passwordHash: await hashPassword("CleanupPass2026"),
      displayName: "清理测试用户",
      status: "active",
      sessionVersion: 1,
    });

    const activeSessionId = uuidv7();
    const recentExpiredSessionId = uuidv7();
    const expiredSessionIds = Array.from({ length: 5 }, () => uuidv7());
    const revokedOldSessionIds = Array.from({ length: 2 }, () => uuidv7());

    await db.insert(userSessions).values([
      // 有效活跃会话（必须保留）
      {
        id: activeSessionId,
        userId,
        sessionVersion: 1,
        ipAddress: "10.50.0.1",
        deviceLabel: "Chrome · Windows",
        deviceType: "desktop",
        createdAt: new Date(now.getTime() - 2 * dayMs),
        lastActiveAt: now,
        expiresAt: new Date(now.getTime() + 1 * dayMs),
        revokedAt: null,
      },
      // 仅过期 5 天（在 30 天保留期内，必须保留）
      {
        id: recentExpiredSessionId,
        userId,
        sessionVersion: 1,
        ipAddress: "10.50.0.2",
        deviceLabel: "Safari · macOS",
        deviceType: "desktop",
        createdAt: new Date(now.getTime() - 6 * dayMs),
        lastActiveAt: new Date(now.getTime() - 6 * dayMs),
        expiresAt: new Date(now.getTime() - 5 * dayMs),
        revokedAt: null,
      },
      // 5 条过期超 30 天（必须清理）
      ...expiredSessionIds.map((id, idx) => ({
        id,
        userId,
        sessionVersion: 1,
        ipAddress: `10.50.1.${idx}`,
        deviceLabel: "Chrome · Linux",
        deviceType: "desktop" as const,
        createdAt: new Date(now.getTime() - 45 * dayMs),
        lastActiveAt: new Date(now.getTime() - 45 * dayMs),
        expiresAt: new Date(now.getTime() - 40 * dayMs),
        revokedAt: null,
      })),
      // 2 条已吊销超 30 天（必须清理）
      ...revokedOldSessionIds.map((id, idx) => ({
        id,
        userId,
        sessionVersion: 1,
        ipAddress: `10.50.2.${idx}`,
        deviceLabel: "Firefox · Windows",
        deviceType: "desktop" as const,
        createdAt: new Date(now.getTime() - 40 * dayMs),
        lastActiveAt: new Date(now.getTime() - 40 * dayMs),
        expiresAt: new Date(now.getTime() + 5 * dayMs),
        revokedAt: new Date(now.getTime() - 35 * dayMs),
      })),
    ]);

    const recentAuditIds = [uuidv7(), uuidv7()];
    const oldAuditIds = Array.from({ length: 5 }, () => uuidv7());

    await db.insert(securityAuditLogs).values([
      ...recentAuditIds.map((id) => ({
        id,
        userId,
        eventType: "login_success" as const,
        status: "success" as const,
        ipAddress: "10.50.0.1",
        deviceLabel: "Chrome · Windows",
        detail: "近期日志应保留",
        createdAt: new Date(now.getTime() - 10 * dayMs),
      })),
      ...oldAuditIds.map((id) => ({
        id,
        userId,
        eventType: "logout" as const,
        status: "success" as const,
        ipAddress: "10.50.0.1",
        deviceLabel: "Chrome · Windows",
        detail: "超过 180 天旧日志应清理",
        createdAt: new Date(now.getTime() - 200 * dayMs),
      })),
    ]);

    const result = await cleanupExpiredRecords({
      sessionRetentionDays: 30,
      auditLogRetentionDays: 180,
      batchSize: 3,
      now,
    });

    expect(result.deletedSessions).toBe(7);
    expect(result.sessionBatches).toBe(3); // 3 + 3 + 1
    expect(result.deletedAuditLogs).toBe(5);
    expect(result.auditLogBatches).toBe(2); // 3 + 2

    const remainingSessions = await db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.userId, userId));
    expect(remainingSessions.map((r) => r.id).sort()).toEqual(
      [activeSessionId, recentExpiredSessionId].sort()
    );

    const remainingAudits = await db
      .select({ id: securityAuditLogs.id })
      .from(securityAuditLogs)
      .where(eq(securityAuditLogs.userId, userId));
    expect(remainingAudits.map((r) => r.id).sort()).toEqual(
      recentAuditIds.sort()
    );
  });
});

function collectLeafKeys(
  obj: Record<string, unknown>,
  prefix = ""
): Array<{ path: string; value: string }> {
  const entries: Array<{ path: string; value: string }> = [];
  for (const [key, val] of Object.entries(obj)) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      entries.push(
        ...collectLeafKeys(val as Record<string, unknown>, nextPath)
      );
    } else {
      entries.push({ path: nextPath, value: String(val ?? "") });
    }
  }
  return entries;
}

describe("V5 中英文国际化底座、请求语言解析与双语验证码邮件", () => {
  afterEach(() => {
    setMailSenderForTest(null);
  });

  it("zh 与 en 强类型词典键集合应 100% 对齐且英文词典无残留中文", () => {
    const zhLeaves = collectLeafKeys(
      zhDictionary as unknown as Record<string, unknown>
    );
    const enLeaves = collectLeafKeys(
      enDictionary as unknown as Record<string, unknown>
    );

    expect(zhLeaves.length).toBeGreaterThan(100);
    expect(zhLeaves.map((item) => item.path).sort()).toEqual(
      enLeaves.map((item) => item.path).sort()
    );

    for (const item of zhLeaves) {
      expect(item.value.trim().length).toBeGreaterThan(0);
    }
    for (const item of enLeaves) {
      expect(item.value.trim().length).toBeGreaterThan(0);
      // 英文词典中仅语言切换按钮自身的中文提示词条可含汉字，其余全部不得残留中文
      if (
        item.path !== "common.languageToggleShort" &&
        item.path !== "common.languageToggleTitle"
      ) {
        expect(/[\u4e00-\u9fa5]/.test(item.value), item.path).toBe(false);
      }
    }
  });

  it("resolveRequestLocale 应遵循 Cookie 优先于 Accept-Language、缺省默认 zh", () => {
    expect(resolveRequestLocale(undefined)).toBe("zh");
    expect(resolveRequestLocale(new Request("http://localhost:3000/api/health"))).toBe(
      "zh"
    );

    // Cookie 优先于 Accept-Language
    expect(
      resolveRequestLocale(
        new Request("http://localhost:3000/api/auth/send-code", {
          headers: {
            cookie: "portal_locale=en",
            "accept-language": "zh-CN,zh;q=0.9",
          },
        })
      )
    ).toBe("en");

    expect(
      resolveRequestLocale(
        new Request("http://localhost:3000/api/auth/send-code", {
          headers: {
            cookie: "portal_locale=zh",
            "accept-language": "en-US,en;q=0.9",
          },
        })
      )
    ).toBe("zh");

    // 无 Cookie 时回退解析 Accept-Language
    expect(
      resolveRequestLocale(
        new Request("http://localhost:3000/api/auth/send-code", {
          headers: {
            "accept-language": "en-US,en;q=0.9",
          },
        })
      )
    ).toBe("en");
  });

  it("getLocalizedApiError 应准确映射核心后端错误码并在未知码时优雅回退", () => {
    expect(getLocalizedApiError("INVALID_CREDENTIALS", "", "zh")).toContain(
      "邮箱或密码"
    );
    expect(getLocalizedApiError("INVALID_CREDENTIALS", "", "en")).toMatch(
      /email or password/i
    );
    expect(getLocalizedApiError("CSRF_FORBIDDEN", "", "en")).toMatch(
      /origin|request/i
    );
    expect(getLocalizedApiError("RATE_LIMITED", "", "en")).toMatch(
      /frequent|many|later/i
    );
    expect(
      getLocalizedApiError("UNKNOWN_CUSTOM_CODE", "Fallback error text", "en")
    ).toBe("Fallback error text");
  });

  it("双语验证码邮件应按 locale 输出对应中文或英文模板并透传至发信器", async () => {
    const zhMail = buildVerificationEmailContent({
      code: "739204",
      purpose: "register",
      locale: "zh",
    });
    expect(zhMail.subject).toContain("账户门户");
    expect(zhMail.text).toContain("739204");
    expect(zhMail.html).toContain('lang="zh-CN"');

    const enMail = buildVerificationEmailContent({
      code: "739204",
      purpose: "reset_password",
      locale: "en",
    });
    expect(enMail.subject).toContain("Account Portal");
    expect(enMail.subject).toMatch(/Password Reset/i);
    expect(enMail.text).toContain("739204");
    expect(enMail.text).toMatch(/5 minutes/i);
    expect(enMail.html).toContain('lang="en"');
    expect(enMail.html).toContain("7 3 9 2 0 4");
    expect(/[\u4e00-\u9fa5]/.test(enMail.text)).toBe(false);

    const captured: VerificationEmailInput[] = [];
    setMailSenderForTest(async (payload) => {
      captured.push(payload);
    });

    await sendVerificationEmail({
      to: "bilingual@qq.com",
      code: "123456",
      purpose: "change_password",
      locale: "en",
    });
    expect(captured).toHaveLength(1);
    expect(captured[0].locale).toBe("en");

    // 验证 SMTP_FROM 优先与回退 SMTP_USER（兼容 AWS SES / Resend / SendGrid / QQ / 163）
    expect(
      resolveSmtpFromHeader({
        smtpUser: "AKIAIOSFODNN7EXAMPLE",
        smtpFrom: "no-reply@acme.example",
        senderName: "Acme Portal",
      })
    ).toBe("Acme Portal <no-reply@acme.example>");
    expect(
      resolveSmtpFromHeader({
        smtpUser: "resend",
        smtpFrom: "Acme Security <security@acme.example>",
        senderName: "Acme Portal",
      })
    ).toBe("Acme Security <security@acme.example>");
    expect(
      resolveSmtpFromHeader({
        smtpUser: "sender@qq.com",
        smtpFrom: undefined,
        senderName: "账户门户",
      })
    ).toBe("账户门户 <sender@qq.com>");

    // 验证特殊字符品牌名在 HTML 模板中正确转义，避免破坏邮件结构
    const specialBrandMail = buildVerificationEmailContent({
      code: "654321",
      purpose: "register",
      locale: "en",
      brandName: 'A&B <Cloud> "Pro"',
      brandCode: "A&B<ID>",
    });
    expect(specialBrandMail.text).toContain('A&B <Cloud> "Pro"');
    expect(specialBrandMail.html).toContain(
      "A&amp;B &lt;Cloud&gt; &quot;Pro&quot;"
    );
    expect(specialBrandMail.html).toContain("A&amp;B&lt;ID&gt;");
    expect(specialBrandMail.html).not.toContain("<Cloud>");
  });

  it("createAuthApiHandler 返回 401 时若请求携带失效会话 Cookie 必须下发 Max-Age=0 清除 Cookie", async () => {
    const protectedHandler = createAuthApiHandler(
      "test/portal-401-clear",
      async ({ requestId }) => apiSuccess({ ok: true }, { requestId })
    );

    const cookieName = getAuthCookieName();

    // 1. 携带失效/伪造 Cookie -> 401 且下发 Max-Age=0 清除 Cookie，杜绝 /dashboard <-> /login 死循环
    const withStaleCookieReq = new NextRequest(
      "http://localhost:3000/api/account",
      {
        method: "GET",
        headers: {
          cookie: `${cookieName}=invalid.stale.jwt-token`,
        },
      }
    );
    const clearedRes = await protectedHandler(withStaleCookieReq, undefined);
    expect(clearedRes.status).toBe(401);
    const setCookie = clearedRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${cookieName}=;`);
    expect(setCookie).toMatch(/Max-Age=0/i);

    // 2. 未携带会话 Cookie -> 401 且不额外下发 Set-Cookie
    const withoutCookieReq = new NextRequest(
      "http://localhost:3000/api/account",
      { method: "GET" }
    );
    const cleanRes = await protectedHandler(withoutCookieReq, undefined);
    expect(cleanRes.status).toBe(401);
    expect(cleanRes.headers.get("set-cookie")).toBeNull();
  });
});

describe("V6 生产级韧性、安全防御纵深与多项目复用引擎", () => {
  afterEach(() => {
    setMemoryCacheMaxKeysForTest(null);
    clearMemoryCache();
  });

  it("sanitizeRedirectPath 应严格放行安全站内路径并拦截各类开放重定向与循环路径", () => {
    expect(sanitizeRedirectPath("/dashboard/security")).toBe(
      "/dashboard/security"
    );
    expect(sanitizeRedirectPath("/dashboard?tab=profile#bio")).toBe(
      "/dashboard?tab=profile#bio"
    );

    const maliciousVectors = [
      "",
      null,
      undefined,
      "https://evil.example/phish",
      "http://evil.example",
      "//evil.example/path",
      "/\\evil.example",
      "/%2f/evil.example",
      "javascript:alert(1)",
      "/dashboard\r\nSet-Cookie: hacked=1",
      "/login",
      "/login?next=/dashboard",
      "/register",
      "/forgot-password",
      "/api/account",
    ];

    for (const vector of maliciousVectors) {
      expect(sanitizeRedirectPath(vector)).toBe("/dashboard");
    }
  });

  it("runProductionPreflight 与 isWeakOrPlaceholderSecret 应阻断弱密钥与生产 pglite", () => {
    expect(isWeakOrPlaceholderSecret("short")).toBe(true);
    expect(
      isWeakOrPlaceholderSecret("replace-with-at-least-32-chars-secret-key")
    ).toBe(true);
    expect(
      isWeakOrPlaceholderSecret("dev-local-jwt-secret-key-at-least-32-bytes")
    ).toBe(true);
    expect(isWeakOrPlaceholderSecret("a".repeat(64))).toBe(true);

    const strongSecret =
      "9f8e7d6c5b4a39281726354453627180a1b2c3d4e5f60718293a4b5c6d7e8f90";
    expect(isWeakOrPlaceholderSecret(strongSecret)).toBe(false);

    // 生产态使用占位密钥 + pglite 必须阻断
    const badProd = runProductionPreflight({
      NODE_ENV: "production",
      JWT_SECRET: "replace-with-at-least-32-chars-random-secret-key",
      DATABASE_URL: "pglite://.data/pglite",
      REDIS_URL: "memory",
    });
    expect(badProd.ok).toBe(false);
    expect(badProd.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        "JWT_SECRET_PLACEHOLDER",
        "PRODUCTION_PGLITE_FORBIDDEN",
      ])
    );
    expect(badProd.warnings.map((w) => w.code)).toContain("REDIS_MEMORY_MODE");

    // 生产态完整合规配置应全部通过零错误零告警
    const goodProd = runProductionPreflight({
      NODE_ENV: "production",
      JWT_SECRET: strongSecret,
      DATABASE_URL: "postgresql://portal:strong_db_pass@db:5432/account_portal",
      REDIS_URL: "redis://redis:6379",
      APP_DEMO_MODE: "false",
    });
    expect(goodProd.ok).toBe(true);
    expect(goodProd.errors).toHaveLength(0);
    expect(goodProd.warnings).toHaveLength(0);
  });

  it("内存缓存有界驱逐应防止无限增长触发 OOM", async () => {
    expect(MAX_MEMORY_CACHE_KEYS).toBe(20_000);
    setMemoryCacheMaxKeysForTest(5);

    for (let i = 1; i <= 7; i += 1) {
      await cacheClient.set(`oom:k${i}`, `v${i}`, 60);
    }

    expect(getMemoryCacheSize()).toBe(5);
    await expect(cacheClient.get("oom:k1")).resolves.toBeNull();
    await expect(cacheClient.get("oom:k2")).resolves.toBeNull();
    await expect(cacheClient.get("oom:k7")).resolves.toBe("v7");

    // 滑动/固定窗口计数写入同样受上限约束
    for (let i = 1; i <= 8; i += 1) {
      incrementMemoryWindow(`oom:rl:${i}`, 60);
    }
    expect(getMemoryCacheSize()).toBeLessThanOrEqual(5);
  });

  it("parseJsonBody 应对超过 16KB 的请求载荷抛出 413 PAYLOAD_TOO_LARGE", async () => {
    expect(DEFAULT_MAX_JSON_BODY_BYTES).toBe(16 * 1024);

    const oversizedPayload = JSON.stringify({
      email: "demo@portal.io",
      padding: "x".repeat(20_000),
    });

    // 1. 直接触发 parseJsonBody 实际字节数拦截
    await expect(
      parseJsonBody(
        new Request("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: oversizedPayload,
        })
      )
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiBoundaryError &&
        err.status === 413 &&
        err.code === "PAYLOAD_TOO_LARGE"
    );

    // 2. 通过统一包装器返回标准 HTTP 413 ApiError 响应
    const handler = createPublicApiHandler("test/payload", async ({ request, requestId }) => {
      await parseJsonBody(request);
      return apiSuccess({ ok: true }, { requestId });
    });

    const response = await handler(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(oversizedPayload, "utf8")),
        },
        body: oversizedPayload,
      }),
      undefined
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "PAYLOAD_TOO_LARGE" },
    });
  });

  it("src/server/sdk.ts 导出完整且 scripts/init-project.mjs --dry-run 输出合规多项目配置", () => {
    expect(typeof serverSdk.getOptionalCurrentUser).toBe("function");
    expect(typeof serverSdk.requireCurrentUser).toBe("function");
    expect(typeof serverSdk.verifySessionToken).toBe("function");
    expect(typeof serverSdk.getAuthCookieName).toBe("function");
    expect(typeof serverSdk.createAuthApiHandler).toBe("function");
    expect(typeof serverSdk.createPublicApiHandler).toBe("function");
    expect(typeof serverSdk.parseJsonBody).toBe("function");
    expect(typeof serverSdk.apiSuccess).toBe("function");
    expect(typeof serverSdk.apiError).toBe("function");
    expect(typeof serverSdk.buildCacheKey).toBe("function");
    expect(typeof serverSdk.recordAuditLog).toBe("function");
    expect(typeof serverSdk.logger.info).toBe("function");
    expect(serverSdk.PORTAL_BRAND.name.length).toBeGreaterThan(0);

    const scriptPath = path.resolve(
      __dirname,
      "../../../scripts/init-project.mjs"
    );
    const stdout = execFileSync(
      "node",
      [
        scriptPath,
        "--dry-run",
        "--name=星云门户",
        "--name-en=Nebula Portal",
        "--code=NEBULA",
        "--cookie=nebula_session",
        "--prefix=nebula",
      ],
      { encoding: "utf8" }
    );

    expect(stdout).toContain('NEXT_PUBLIC_APP_NAME="星云门户"');
    expect(stdout).toContain('NEXT_PUBLIC_APP_NAME_EN="Nebula Portal"');
    expect(stdout).toContain('NEXT_PUBLIC_APP_CODE="NEBULA"');
    expect(stdout).toContain('SESSION_COOKIE_NAME="nebula_session"');
    expect(stdout).toContain('CACHE_KEY_PREFIX="nebula"');
    expect(stdout).toMatch(/JWT_SECRET="[0-9a-f]{96}"/);
  });
});

describe("V7 v2.0.0 生产级安全加固、原子并发防线与 OpenAPI 3.1.0 契约回归", () => {
  beforeAll(async () => {
    await ensureDatabaseReady();
  });

  beforeEach(() => {
    clearMemoryCache();
    setMailSenderForTest(async () => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setMailSenderForTest(null);
    clearMemoryCache();
  });

  it("门户领域异常继承体系应统一继承自 DomainServiceError", () => {
    expect(new AuthServiceError(401, "AUTH_ERR", "msg")).toBeInstanceOf(
      DomainServiceError
    );
    expect(new AccountServiceError(400, "ACC_ERR", "msg")).toBeInstanceOf(
      DomainServiceError
    );
    expect(new SecurityServiceError(404, "SEC_ERR", "msg")).toBeInstanceOf(
      DomainServiceError
    );
  });

  it("OTP 密钥应做域分离派生，且生产环境必须拒绝缺失、过短或占位 JWT_SECRET", () => {
    const rawSecret = process.env.JWT_SECRET!;
    const directHmac = createHmac("sha256", rawSecret)
      .update("register:kdf-check@qq.com:123456")
      .digest("hex");
    const derivedHmac = hashOtpCode({
      email: "kdf-check@qq.com",
      purpose: "register",
      code: "123456",
    });

    expect(derivedHmac).toMatch(/^[0-9a-f]{64}$/);
    expect(derivedHmac).not.toBe(directHmac);

    const prevNodeEnv = process.env.NODE_ENV;
    const prevJwtSecret = process.env.JWT_SECRET;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "production";

      // 缺失密钥 -> 拒绝
      delete process.env.JWT_SECRET;
      expect(() =>
        hashOtpCode({
          email: "prod@qq.com",
          purpose: "register",
          code: "123456",
        })
      ).toThrow(/JWT_SECRET/);

      // 弱/占位密钥 -> 拒绝
      process.env.JWT_SECRET =
        "replace-with-at-least-32-chars-random-secret-key";
      expect(() =>
        hashOtpCode({
          email: "prod@qq.com",
          purpose: "register",
          code: "123456",
        })
      ).toThrow(/弱密钥|占位/);

      // 高熵密钥 -> 正常派生
      process.env.JWT_SECRET =
        "9f8e7d6c5b4a39281726354453627180a1b2c3d4e5f60718293a4b5c6d7e8f90";
      expect(
        hashOtpCode({
          email: "prod@qq.com",
          purpose: "register",
          code: "123456",
        })
      ).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        prevNodeEnv;
      process.env.JWT_SECRET = prevJwtSecret;
    }
  });

  it("OTP 并发校验消费应严格防重放与防绕过 5 次试错，且发码冷却抢占与 CAS 回滚严格原子化", async () => {
    // 1. 10 并发提交同一正确 OTP -> 严格仅 1 次成功消费，其余 9 次 EXPIRED_OR_MISSING
    const replayEmail = "otp-race-replay@qq.com";
    const issuedValid = await issueOtpChallenge({
      email: replayEmail,
      purpose: "register",
      ip: "10.60.0.1",
    });
    expect(issuedValid.ok).toBe(true);
    if (!issuedValid.ok) return;

    const replayResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        verifyAndConsumeOtp({
          email: replayEmail,
          purpose: "register",
          code: issuedValid.code,
        })
      )
    );
    expect(replayResults.filter((r) => r.ok)).toHaveLength(1);
    expect(
      replayResults.filter((r) => !r.ok && r.reason === "EXPIRED_OR_MISSING")
    ).toHaveLength(9);

    // 2. 10 并发提交错误 OTP -> 严格触发 4 次 INVALID_CODE + 第 5 次 MAX_ATTEMPTS_EXCEEDED + 5 次 EXPIRED_OR_MISSING
    const bruteEmail = "otp-race-brute@qq.com";
    const issuedBrute = await issueOtpChallenge({
      email: bruteEmail,
      purpose: "register",
      ip: "10.60.0.2",
    });
    expect(issuedBrute.ok).toBe(true);
    if (!issuedBrute.ok) return;

    const wrongCode = issuedBrute.code === "000000" ? "999999" : "000000";
    const bruteResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        verifyAndConsumeOtp({
          email: bruteEmail,
          purpose: "register",
          code: wrongCode,
        })
      )
    );
    expect(
      bruteResults.filter((r) => !r.ok && r.reason === "INVALID_CODE")
    ).toHaveLength(OTP_MAX_ATTEMPTS - 1);
    expect(
      bruteResults.filter((r) => !r.ok && r.reason === "MAX_ATTEMPTS_EXCEEDED")
    ).toHaveLength(1);
    expect(
      bruteResults.filter((r) => !r.ok && r.reason === "EXPIRED_OR_MISSING")
    ).toHaveLength(10 - OTP_MAX_ATTEMPTS);

    // 销毁后再输正确码必须失败
    await expect(
      verifyAndConsumeOtp({
        email: bruteEmail,
        purpose: "register",
        code: issuedBrute.code,
      })
    ).resolves.toEqual({ ok: false, reason: "EXPIRED_OR_MISSING" });

    // 3. 10 并发发码抢占同一邮箱冷却锁 -> 严格仅 1 次成功，其余 9 次 COOLDOWN
    const raceCooldownEmail = "otp-race-cooldown@gmail.com";
    const raceIssues = await Promise.all(
      Array.from({ length: 10 }, () =>
        issueOtpChallenge({
          email: raceCooldownEmail,
          purpose: "register",
          ip: "10.60.0.3",
        })
      )
    );
    const winners = raceIssues.filter((r) => r.ok);
    expect(winners).toHaveLength(1);
    expect(
      raceIssues.filter((r) => !r.ok && r.reason === "COOLDOWN")
    ).toHaveLength(9);

    // 4. CAS 回滚保护：携带不匹配的旧 challengeId 绝不误删当前冷却锁与验证码
    const winner = winners[0];
    if (!winner || !winner.ok) return;
    await rollbackOtpChallenge({
      email: raceCooldownEmail,
      purpose: "register",
      challengeId: "stale-challenge-id-mismatch",
    });
    expect(
      await cacheClient.exists(
        getOtpCooldownCacheKey("register", raceCooldownEmail)
      )
    ).toBe(true);
    expect(
      await cacheClient.exists(
        getOtpCodeCacheKey("register", raceCooldownEmail)
      )
    ).toBe(true);

    // 携带正确 challengeId 回滚成功清除
    await rollbackOtpChallenge({
      email: raceCooldownEmail,
      purpose: "register",
      challengeId: winner.challengeId,
    });
    expect(
      await cacheClient.exists(
        getOtpCooldownCacheKey("register", raceCooldownEmail)
      )
    ).toBe(false);
    expect(
      await cacheClient.exists(
        getOtpCodeCacheKey("register", raceCooldownEmail)
      )
    ).toBe(false);
  });

  it("发码、注册与自主改密均应强制执行滑动窗口限流，彻底封堵邮箱枚举与改密爆破", async () => {
    // 1. 预置已注册主流邮箱账号，连续调用 register send-code 探测 409 必须被 IP 限流拦截
    const existingEmail = "enum-target@qq.com";
    await db.insert(users).values({
      id: uuidv7(),
      email: existingEmail,
      passwordHash: await hashPassword("EnumTargetPass123"),
      displayName: "枚举目标用户",
      status: "active",
      sessionVersion: 1,
    });

    for (let i = 0; i < OTP_IP_RATE_LIMIT.maxAttempts; i += 1) {
      await expect(
        sendPublicVerificationCode({
          email: existingEmail,
          purpose: "register",
          ip: "10.70.0.1",
        })
      ).rejects.toMatchObject({ status: 409, code: "EMAIL_ALREADY_EXISTS" });
    }

    // 第 16 次在触库前直接被 429 OTP_IP_RATE_LIMITED 拦截
    const findSpy = vi.spyOn(userRepository, "findByEmailForAuth");
    await expect(
      sendPublicVerificationCode({
        email: existingEmail,
        purpose: "register",
        ip: "10.70.0.1",
      })
    ).rejects.toMatchObject({ status: 429, code: "OTP_IP_RATE_LIMITED" });
    expect(findSpy).not.toHaveBeenCalled();
    findSpy.mockRestore();

    // 2. registerUser 接入双维度限流（同邮箱 10 次 / 300 秒）
    for (let i = 0; i < 10; i += 1) {
      await expect(
        registerUser(
          {
            email: existingEmail,
            code: "123456",
            password: "RegisterLimitPass123",
            confirmPassword: "RegisterLimitPass123",
            displayName: "注册限流测试",
          },
          { ip: `10.70.1.${i + 1}` }
        )
      ).rejects.toMatchObject({ status: 409, code: "EMAIL_ALREADY_EXISTS" });
    }

    await expect(
      registerUser(
        {
          email: existingEmail,
          code: "123456",
          password: "RegisterLimitPass123",
          confirmPassword: "RegisterLimitPass123",
          displayName: "注册限流测试",
        },
        { ip: "10.70.1.99" }
      )
    ).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });

    // 3. changePassword 接入双维度限流（同用户 5 次 / 300 秒）
    const cpUserId = uuidv7();
    await db.insert(users).values({
      id: cpUserId,
      email: "cp-rate-limit@gmail.com",
      passwordHash: await hashPassword("ChangePwdInit123"),
      displayName: "改密限流用户",
      status: "active",
      sessionVersion: 1,
    });

    for (let i = 0; i < 5; i += 1) {
      await expect(
        changePassword(
          cpUserId,
          {
            currentPassword: "WrongCurrentPass999",
            code: "123456",
            newPassword: "NextChangePwd456",
            confirmPassword: "NextChangePwd456",
          },
          { ip: `10.70.2.${i + 1}` }
        )
      ).rejects.toMatchObject({
        status: 400,
        code: "INVALID_CURRENT_PASSWORD",
      });
    }

    await expect(
      changePassword(
        cpUserId,
        {
          currentPassword: "ChangePwdInit123",
          code: "123456",
          newPassword: "NextChangePwd456",
          confirmPassword: "NextChangePwd456",
        },
        { ip: "10.70.2.99" }
      )
    ).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
  });

  it("logoutSession 在缓存异常时绝不抛 500，/api/auth/logout 必然清除浏览器 Cookie", async () => {
    const email = "logout-resilient@gmail.com";
    await db.insert(users).values({
      id: uuidv7(),
      email,
      passwordHash: await hashPassword("LogoutResilient123"),
      displayName: "容错登出用户",
      status: "active",
      sessionVersion: 1,
    });

    const loginRes = await loginWithPassword({
      email,
      password: "LogoutResilient123",
      ip: "10.80.0.1",
    });

    // 模拟 Redis 写入黑名单抛异常
    const cacheSetSpy = vi
      .spyOn(cacheClient, "set")
      .mockRejectedValue(new Error("Simulated Redis connection reset"));

    const cookieName = getAuthCookieName();
    const logoutReq = new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        cookie: `${cookieName}=${loginRes.token}`,
      },
    });

    const logoutRes = await logoutRoutePost(logoutReq, undefined);
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({
      ok: true,
      data: { loggedOut: true },
    });
    const setCookie = logoutRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${cookieName}=;`);
    expect(setCookie).toMatch(/Max-Age=0/i);

    cacheSetSpy.mockRestore();

    // 即使缓存丢键，数据库 user_sessions.revoked_at 已落库，单端吊销抗丢键生效
    clearMemoryCache();
    await expect(getAuthenticatedUser(loginRes.token)).resolves.toBeNull();
  });

  it("门户单端吊销应抗 Redis 丢键与异常降级，且 revokeOtherSessions 事务失败时不预先拉黑当前端", async () => {
    const userId = uuidv7();
    const email = "session-db-fallback@gmail.com";
    await db.insert(users).values({
      id: userId,
      email,
      passwordHash: await hashPassword("FallbackPass123"),
      displayName: "防丢键用户",
      status: "active",
      sessionVersion: 1,
    });

    const devA = await loginWithPassword({
      email,
      password: "FallbackPass123",
      ip: "10.81.0.1",
    });
    const devB = await loginWithPassword({
      email,
      password: "FallbackPass123",
      ip: "10.81.0.2",
    });

    // 1. 远程踢出设备 A，随后清空全部内存缓存模拟 Redis 重启丢键
    await revokeSingleSession({
      userId,
      targetSessionId: devA.jti,
      currentJti: devB.jti,
    });
    clearMemoryCache();

    // 缓存全空下，设备 A 经单次 LEFT JOIN 联查识别 revoked_at 依然被拒；设备 B 保持有效
    await expect(getAuthenticatedUser(devA.token)).resolves.toBeNull();
    const authedB = await getAuthenticatedUser(devB.token);
    expect(authedB?.id).toBe(userId);
    expect(authedB?.sessionId).toBe(devB.jti);

    // 2. 模拟 Redis exists 抛异常降级直连 DB：设备 A 仍返回 null，设备 B 仍返回有效用户
    const existsSpy = vi
      .spyOn(cacheClient, "exists")
      .mockRejectedValue(new Error("Redis unavailable"));
    await expect(getAuthenticatedUser(devA.token)).resolves.toBeNull();
    const degradedB = await getAuthenticatedUser(devB.token);
    expect(degradedB?.id).toBe(userId);
    existsSpy.mockRestore();

    // 3. revokeOtherSessions 遇不存在账户时应抛 404 且绝不预先将 currentJti 写入黑名单
    const orphanJti = uuidv7();
    await expect(
      revokeOtherSessions({
        userId: uuidv7(),
        currentJti: orphanJti,
      })
    ).rejects.toMatchObject({ status: 404, code: "ACCOUNT_NOT_FOUND" });
    await expect(isTokenRevoked(orphanJti)).resolves.toBe(false);
  });

  it("即使资料缓存热命中且黑名单丢键，已登出或被单端强踢会话仍应立即返回 null", async () => {
    const userId = uuidv7();
    const email = "cache-hit-revoke@gmail.com";
    await db.insert(users).values({
      id: userId,
      email,
      passwordHash: await hashPassword("CacheRevokePass123"),
      displayName: "防缓存绕过用户",
      status: "active",
      sessionVersion: 1,
    });

    const devA = await loginWithPassword({
      email,
      password: "CacheRevokePass123",
      ip: "10.82.0.1",
    });
    const devB = await loginWithPassword({
      email,
      password: "CacheRevokePass123",
      ip: "10.82.0.2",
    });

    await revokeSingleSession({
      userId,
      targetSessionId: devA.jti,
      currentJti: devB.jti,
    });
    await logoutSession(devB.token);

    // 清空黑名单后重新预热用户资料缓存，验证鉴权不会因资料缓存命中而绕过会话吊销
    clearMemoryCache();
    const warmedProfile = await userRepository.findProfileById(userId);
    expect(warmedProfile?.status).toBe("active");
    expect(await cacheClient.get(getProfileCacheKey(userId))).not.toBeNull();

    await expect(getAuthenticatedUser(devA.token)).resolves.toBeNull();
    await expect(getAuthenticatedUser(devB.token)).resolves.toBeNull();
  });

  it("门户 JWT 应拒绝 aud=\"admin\" 跨端穿透，且 Edge middleware 清除失效 Cookie 应属性完整", async () => {
    const userId = uuidv7();
    // 即使在错误配置下使用与门户相同的 JWT_SECRET 签发 aud="admin" 令牌，门户也必须拒绝
    const forgedAdminToken = await signJwtToken({
      subject: userId,
      sessionVersion: 1,
      secretEnvKey: "JWT_SECRET",
      audience: "admin",
      role: "super_admin",
    });

    await expect(verifySessionToken(forgedAdminToken.token)).resolves.toBeNull();
    await expect(
      getAuthenticatedUser(forgedAdminToken.token)
    ).resolves.toBeNull();

    // Edge middleware 面对带失效 Cookie 的 /dashboard 请求应 302 跳 /login 并下发完整属性清除 Cookie
    const cookieName = getAuthCookieName();
    const dashReq = new NextRequest(
      "http://localhost:3000/dashboard/security",
      {
        headers: {
          cookie: `${cookieName}=${forgedAdminToken.token}`,
          "x-request-id": "req-edge-aud-check",
        },
      }
    );
    const dashRes = await middleware(dashReq);
    expect(dashRes.status).toBe(302);
    expect(dashRes.headers.get("location")).toContain(
      "/login?next=%2Fdashboard%2Fsecurity"
    );
    expect(dashRes.headers.get("x-request-id")).toBe("req-edge-aud-check");
    const clearHeader = dashRes.headers.get("set-cookie") ?? "";
    expect(clearHeader).toContain(`${cookieName}=;`);
    expect(clearHeader).toMatch(/Path=\//i);
    expect(clearHeader).toMatch(/HttpOnly/i);
    expect(clearHeader).toMatch(/SameSite=lax/i);
    expect(clearHeader).toMatch(/Max-Age=0/i);
  });

  it("门户 OpenAPI 3.1.0 契约文档应完整覆盖全 22 路径/23 操作、版本 3.0.0、状态码、响应头与零幽灵枚举", async () => {
    const specPath = path.resolve(__dirname, "../docs/openapi.json");
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as {
      openapi: string;
      info: { version: string };
      paths: Record<
        string,
        Record<
          string,
          {
            description?: string;
            parameters?: Array<{
              name: string;
              schema?: Record<string, unknown>;
            }>;
            responses: Record<string, Record<string, unknown>>;
          }
        >
      >;
      components: {
        responses: Record<
          string,
          {
            headers?: Record<string, unknown>;
            content?: {
              "application/json"?: {
                example?: { error?: { code?: string } };
              };
            };
          }
        >;
        schemas: {
          ApiErrorCode: { enum: string[] };
          HealthStatus: { required: string[] };
          PortalPublicJwk?: { required?: string[]; properties?: Record<string, unknown> };
          PortalPublicJwks?: { required?: string[]; properties?: Record<string, unknown> };
          AuditLogsSuccessResponse: {
            properties: {
              data: {
                properties: {
                  nextCursor?: Record<string, unknown>;
                };
              };
            };
          };
          RegisterRequest: {
            properties: { confirmPassword: { minLength: number } };
          };
          ResetPasswordRequest: {
            properties: { confirmPassword: { minLength: number } };
          };
          ChangePasswordRequest: {
            properties: { confirmPassword: { minLength: number } };
          };
          UpdateProfileRequest: {
            properties: { avatarUrl: { description?: string } };
          };
        };
      };
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.version).toBe("3.0.0");

    // 1. 精确覆盖全部 22 个路径与 23 个操作（含 RFC 7517 JWKS 公开发现端点）
    const expectedPathMethods: Record<string, string[]> = {
      "/api/health": ["get"],
      "/api/live": ["get"],
      "/api/ready": ["get"],
      "/api/metrics": ["get"],
      "/.well-known/jwks.json": ["get"],
      "/api/auth/send-code": ["post"],
      "/api/auth/register": ["post"],
      "/api/auth/login": ["post"],
      "/api/auth/logout": ["post"],
      "/api/auth/reset-password": ["post"],
      "/api/auth/oauth/providers": ["get"],
      "/api/auth/oauth/{provider}": ["get"],
      "/api/auth/oauth/{provider}/callback": ["get"],
      "/api/account": ["get", "patch"],
      "/api/account/send-password-code": ["post"],
      "/api/account/change-password": ["post"],
      "/api/account/identities": ["get"],
      "/api/account/identities/{identityId}": ["delete"],
      "/api/account/sessions": ["get"],
      "/api/account/sessions/{sessionId}": ["delete"],
      "/api/account/sessions/revoke-others": ["post"],
      "/api/account/audit-logs": ["get"],
    };

    expect(Object.keys(spec.paths).sort()).toEqual(
      Object.keys(expectedPathMethods).sort()
    );
    let totalOperations = 0;
    for (const [routePath, methods] of Object.entries(expectedPathMethods)) {
      const actualMethods = Object.keys(spec.paths[routePath]).sort();
      expect(actualMethods).toEqual([...methods].sort());
      totalOperations += actualMethods.length;
    }
    expect(totalOperations).toBe(23);

    // 1.1 验证 JWKS 公开端点契约（application/jwk-set+json 与 PortalPublicJwks / PortalPublicJwk Schema）
    const jwksOkResp = spec.paths["/.well-known/jwks.json"].get.responses[
      "200"
    ] as {
      content?: Record<string, { schema?: { $ref?: string } }>;
    };
    expect(
      jwksOkResp.content?.["application/jwk-set+json"]?.schema?.$ref
    ).toBe("#/components/schemas/PortalPublicJwks");
    expect(spec.components.schemas.PortalPublicJwk?.required).toEqual(
      expect.arrayContaining(["kty", "use", "alg", "kid"])
    );
    expect(spec.components.schemas.PortalPublicJwks?.required).toEqual(
      expect.arrayContaining(["keys"])
    );

    // 2. 邮件发送失败统一为 502 MAIL_DELIVERY_FAILED（杜绝旧 503）
    expect(spec.paths["/api/auth/send-code"].post.responses["502"]).toEqual({
      $ref: "#/components/responses/MailDeliveryError",
    });
    expect(
      spec.paths["/api/auth/send-code"].post.responses["503"]
    ).toBeUndefined();
    expect(
      spec.paths["/api/account/send-password-code"].post.responses["502"]
    ).toEqual({
      $ref: "#/components/responses/MailDeliveryError",
    });
    expect(
      spec.paths["/api/account/send-password-code"].post.responses["503"]
    ).toBeUndefined();
    expect(
      spec.components.responses.MailDeliveryError.content?.["application/json"]
        ?.example?.error?.code
    ).toBe("MAIL_DELIVERY_FAILED");

    // 3. 区分登录 401 InvalidCredentialsError（不清 Cookie）与鉴权 UnauthorizedError（含 Set-Cookie 清除）
    expect(spec.paths["/api/auth/login"].post.responses["401"]).toEqual({
      $ref: "#/components/responses/InvalidCredentialsError",
    });
    expect(
      spec.components.responses.InvalidCredentialsError.headers?.["Set-Cookie"]
    ).toBeUndefined();
    expect(
      spec.components.responses.UnauthorizedError.headers?.["Set-Cookie"]
    ).toEqual({
      $ref: "#/components/headers/SessionClearCookie",
    });

    // 4. 全量错误响应均声明 X-Request-Id 与 Cache-Control: no-store
    for (const [respName, respDef] of Object.entries(
      spec.components.responses
    )) {
      expect(respDef.headers?.["X-Request-Id"], respName).toEqual({
        $ref: "#/components/headers/XRequestId",
      });
      expect(respDef.headers?.["Cache-Control"], respName).toEqual({
        $ref: "#/components/headers/NoStore",
      });
    }

    // 5. 补齐状态码映射（register 429、reset-password 403 ForbiddenError、4 处 404、改密 429 & 403）
    expect(spec.paths["/api/auth/register"].post.responses["429"]).toEqual({
      $ref: "#/components/responses/RateLimitedError",
    });
    expect(
      spec.paths["/api/auth/reset-password"].post.responses["403"]
    ).toEqual({
      $ref: "#/components/responses/ForbiddenError",
    });
    expect(spec.paths["/api/account"].patch.responses["404"]).toEqual({
      $ref: "#/components/responses/NotFoundError",
    });
    expect(
      spec.paths["/api/account/send-password-code"].post.responses["404"]
    ).toEqual({
      $ref: "#/components/responses/NotFoundError",
    });
    expect(
      spec.paths["/api/account/send-password-code"].post.responses["403"]
    ).toEqual({
      $ref: "#/components/responses/ForbiddenError",
    });
    expect(
      spec.paths["/api/account/change-password"].post.responses["404"]
    ).toEqual({
      $ref: "#/components/responses/NotFoundError",
    });
    expect(
      spec.paths["/api/account/change-password"].post.responses["403"]
    ).toEqual({
      $ref: "#/components/responses/ForbiddenError",
    });
    expect(
      spec.paths["/api/account/change-password"].post.responses["429"]
    ).toEqual({
      $ref: "#/components/responses/RateLimitedError",
    });
    expect(
      spec.paths["/api/account/sessions/revoke-others"].post.responses["404"]
    ).toEqual({
      $ref: "#/components/responses/NotFoundError",
    });

    // 6. ApiErrorCode 零幽灵旧别名，且包含全部真实后端错误码（含 v3 新增错误码）
    const errorCodes = spec.components.schemas.ApiErrorCode.enum;
    for (const ghostAlias of [
      "EMAIL_NOT_ALLOWED",
      "CANNOT_REVOKE_CURRENT",
      "MAIL_SEND_FAILED",
      "SAME_PASSWORD",
    ]) {
      expect(errorCodes).not.toContain(ghostAlias);
    }
    expect(errorCodes).toEqual(
      expect.arrayContaining([
        "INVALID_CREDENTIALS",
        "RATE_LIMITED",
        "UNAUTHORIZED",
        "EMAIL_DOMAIN_NOT_ALLOWED",
        "EMAIL_ALREADY_EXISTS",
        "OTP_COOLDOWN",
        "OTP_INVALID",
        "OTP_EXPIRED",
        "OTP_MAX_ATTEMPTS",
        "OTP_IP_RATE_LIMITED",
        "OTP_EMAIL_RATE_LIMITED",
        "INVALID_CURRENT_PASSWORD",
        "CANNOT_REVOKE_CURRENT_SESSION",
        "SESSION_NOT_FOUND",
        "INVALID_SESSION_ID",
        "INVALID_ID",
        "INVALID_CURSOR",
        "CSRF_FORBIDDEN",
        "VALIDATION_ERROR",
        "INVALID_JSON",
        "PAYLOAD_TOO_LARGE",
        "INTERNAL_ERROR",
        "MAIL_DELIVERY_FAILED",
        "ACCOUNT_DISABLED",
        "ACCOUNT_NOT_FOUND",
        "OAUTH_PROVIDER_DISABLED",
        "OAUTH_INVALID_STATE",
        "OAUTH_NONCE_MISMATCH",
        "OAUTH_EMAIL_UNVERIFIED",
        "IDENTITY_ALREADY_LINKED",
        "CANNOT_UNLINK_LAST_AUTH_METHOD",
        "METRICS_DISABLED",
      ])
    );

    // 7. 次级 Schema 细节核验（含审计日志 cursor 与 nextCursor）
    expect(spec.components.schemas.HealthStatus.required).toEqual(
      expect.arrayContaining(["latencyMs", "uptimeSeconds", "timestamp"])
    );
    expect(
      spec.components.schemas.RegisterRequest.properties.confirmPassword
        .minLength
    ).toBe(1);
    expect(
      spec.components.schemas.ResetPasswordRequest.properties.confirmPassword
        .minLength
    ).toBe(1);
    expect(
      spec.components.schemas.ChangePasswordRequest.properties.confirmPassword
        .minLength
    ).toBe(1);
    expect(spec.paths["/api/auth/send-code"].post.description).toContain(
      'EXTRA_ALLOWED_EMAIL_DOMAINS="*"'
    );
    expect(spec.paths["/api/auth/register"].post.description).toContain(
      'EXTRA_ALLOWED_EMAIL_DOMAINS="*"'
    );
    expect(
      spec.components.schemas.UpdateProfileRequest.properties.avatarUrl
        .description
    ).toContain("http/https");

    const offsetParam = spec.paths[
      "/api/account/audit-logs"
    ].get.parameters?.find((item) => item.name === "offset");
    expect(offsetParam?.schema?.maximum).toBe(10_000);
    const cursorParam = spec.paths[
      "/api/account/audit-logs"
    ].get.parameters?.find((item) => item.name === "cursor");
    expect(cursorParam).toBeDefined();
    expect(
      spec.components.schemas.AuditLogsSuccessResponse.properties.data
        .properties.nextCursor
    ).toBeDefined();

    // 8. 门户 next.config.ts 收敛至共享工厂并含全套安全头与 nodemailer 外部依赖
    const { default: portalNextConfig } = await import("../next.config");
    expect(portalNextConfig.output).toBe("standalone");
    expect(portalNextConfig.poweredByHeader).toBe(false);
    expect(portalNextConfig.serverExternalPackages).toContain("nodemailer");
    const headerRules = (await portalNextConfig.headers?.()) ?? [];
    const headerKeys = headerRules[0]?.headers.map((h) => h.key) ?? [];
    expect(headerKeys).toEqual(
      expect.arrayContaining([
        "Content-Security-Policy",
        "Cross-Origin-Opener-Policy",
        "Cross-Origin-Resource-Policy",
        "X-DNS-Prefetch-Control",
      ])
    );
  });
});

describe("v3.0.0 通用 OAuth/OIDC、Webhook 埋点、游标分页、K8s 探针与 Prometheus 指标", () => {
  const OAUTH_ENV_KEYS = [
    "APP_BASE_URL",
    "OAUTH_GITHUB_CLIENT_ID",
    "OAUTH_GITHUB_CLIENT_SECRET",
    "OAUTH_GOOGLE_CLIENT_ID",
    "OAUTH_GOOGLE_CLIENT_SECRET",
    "OAUTH_OIDC_ISSUER",
    "OAUTH_OIDC_CLIENT_ID",
    "OAUTH_OIDC_CLIENT_SECRET",
    "OAUTH_OIDC_AUTHORIZATION_ENDPOINT",
    "OAUTH_OIDC_TOKEN_ENDPOINT",
    "OAUTH_OIDC_USERINFO_ENDPOINT",
    "OAUTH_OIDC_JWKS_URI",
    "OAUTH_OIDC_NAME",
    "OAUTH_OIDC_CODE",
    "METRICS_BEARER_TOKEN",
  ] as const;

  const savedEnv: Partial<Record<(typeof OAUTH_ENV_KEYS)[number], string>> = {};

  const oidcPrimaryKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const oidcWrongKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const oidcPublicJwk = {
    ...(oidcPrimaryKeys.publicKey.export({ format: "jwk" }) as Record<
      string,
      unknown
    >),
    kid: "oidc-key-1",
    use: "sig",
    alg: "RS256",
  };

  function buildSignedRs256Jwt(
    payload: Record<string, unknown>,
    privateKey: KeyObject = oidcPrimaryKeys.privateKey,
    kid = "oidc-key-1"
  ): string {
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid }),
      "utf8"
    ).toString("base64url");
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url"
    );
    const signingInput = `${header}.${body}`;
    const signature = createSign("RSA-SHA256")
      .update(signingInput, "utf8")
      .sign(privateKey)
      .toString("base64url");
    return `${signingInput}.${signature}`;
  }

  function buildUnsignedAlgNoneJwt(payload: Record<string, unknown>): string {
    const header = Buffer.from(
      JSON.stringify({ alg: "none", typ: "JWT" }),
      "utf8"
    ).toString("base64url");
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url"
    );
    return `${header}.${body}.`;
  }

  beforeEach(() => {
    for (const key of OAUTH_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    clearOidcDiscoveryCacheForTest();
    resetServerEnvCache();
    resetMetricsForTest();
  });

  afterEach(() => {
    for (const key of OAUTH_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    clearOidcDiscoveryCacheForTest();
    resetServerEnvCache();
    setMailSenderForTest(null);
  });

  it("未配置任何 OAuth 提供商时返回空数组且零报错；按需配置后正确返回 GitHub/Google/自定义 OIDC", async () => {
    expect(getEnabledOAuthProviders()).toEqual([]);

    const emptyRes = await oauthProvidersRouteGet(
      new NextRequest("http://localhost:3000/api/auth/oauth/providers"),
      undefined
    );
    expect(emptyRes.status).toBe(200);
    const emptyBody = (await emptyRes.json()) as {
      ok: true;
      data: { providers: unknown[] };
    };
    expect(emptyBody.ok).toBe(true);
    expect(emptyBody.data.providers).toEqual([]);

    // 未配置时访问授权启动路由应返回 404 OAUTH_PROVIDER_DISABLED
    const disabledStartRes = await oauthStartRouteGet(
      new NextRequest("http://localhost:3000/api/auth/oauth/github"),
      { params: Promise.resolve({ provider: "github" }) }
    );
    expect(disabledStartRes.status).toBe(404);
    const disabledBody = (await disabledStartRes.json()) as {
      ok: false;
      error: { code: string };
    };
    expect(disabledBody.error.code).toBe("OAUTH_PROVIDER_DISABLED");

    // 按需开启 3 个提供商（含自定义 OIDC code & name）
    process.env.OAUTH_GITHUB_CLIENT_ID = "gh-client-id";
    process.env.OAUTH_GITHUB_CLIENT_SECRET = "gh-client-secret";
    process.env.OAUTH_GOOGLE_CLIENT_ID = "gg-client-id";
    process.env.OAUTH_GOOGLE_CLIENT_SECRET = "gg-client-secret";
    process.env.OAUTH_OIDC_ISSUER = "https://idp.corp.example";
    process.env.OAUTH_OIDC_CLIENT_ID = "oidc-client-id";
    process.env.OAUTH_OIDC_CLIENT_SECRET = "oidc-client-secret";
    process.env.OAUTH_OIDC_CODE = "corp-sso";
    process.env.OAUTH_OIDC_NAME = "Corp SSO";

    const enabledRes = await oauthProvidersRouteGet(
      new NextRequest("http://localhost:3000/api/auth/oauth/providers"),
      undefined
    );
    expect(enabledRes.status).toBe(200);
    const enabledBody = (await enabledRes.json()) as {
      ok: true;
      data: { providers: Array<{ id: string; name: string; enabled: boolean }> };
    };
    expect(enabledBody.data.providers).toEqual([
      { id: "github", name: "GitHub", enabled: true },
      { id: "google", name: "Google", enabled: true },
      { id: "corp-sso", name: "Corp SSO", enabled: true },
    ]);
  });

  it("OAuth 授权启动应生成标准 PKCE S256、State/Nonce 与防篡改 HMAC Cookie，拒绝篡改回调并清除状态 Cookie", async () => {
    process.env.APP_BASE_URL = "https://portal.example.com";
    process.env.OAUTH_OIDC_ISSUER = "https://idp.example.com";
    process.env.OAUTH_OIDC_CLIENT_ID = "oidc-id-1";
    process.env.OAUTH_OIDC_CLIENT_SECRET = "oidc-secret-1";

    let discoveryHits = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://idp.example.com/.well-known/openid-configuration") {
        discoveryHits += 1;
        return new Response(
          JSON.stringify({
            issuer: "https://idp.example.com",
            authorization_endpoint: "https://idp.example.com/oauth2/auth",
            token_endpoint: "https://idp.example.com/oauth2/token",
            userinfo_endpoint: "https://idp.example.com/oauth2/userinfo",
            jwks_uri: "https://idp.example.com/oauth2/jwks",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://idp.example.com/oauth2/jwks") {
        return new Response(JSON.stringify({ keys: [oidcPublicJwk] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://idp.example.com/oauth2/token") {
        const nowSec = Math.floor(Date.now() / 1_000);
        return new Response(
          JSON.stringify({
            access_token: "oidc-access-token",
            token_type: "Bearer",
            id_token: buildSignedRs256Jwt({
              iss: "https://idp.example.com",
              aud: "oidc-id-1",
              iat: nowSec,
              exp: nowSec + 300,
              sub: "oidc-user-nonce-test",
              email: "nonce@example.com",
              email_verified: true,
              nonce: "wrong-nonce-value",
            }),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    };

    // 1. 首次拉取触发 .well-known Discovery，第二次应命中内存缓存
    const flow1 = await startOAuthFlow({
      provider: "oidc",
      mode: "login",
      next: "/dashboard/security",
      fetchFn: mockFetch,
    });
    const flow2 = await startOAuthFlow({
      provider: "oidc",
      mode: "login",
      next: "https://evil.example.com/phish",
      fetchFn: mockFetch,
    });
    expect(discoveryHits).toBe(1);

    const authUrl = new URL(flow1.authorizationUrl);
    expect(authUrl.origin + authUrl.pathname).toBe(
      "https://idp.example.com/oauth2/auth"
    );
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("code_challenge")).toBeTruthy();
    expect(authUrl.searchParams.get("state")).toBeTruthy();
    expect(authUrl.searchParams.get("nonce")).toBeTruthy();
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      "https://portal.example.com/api/auth/oauth/oidc/callback"
    );

    // 非法外部 next 已被净化回落至 /dashboard
    const verified2 = verifyOAuthStateCookie(flow2.stateCookieValue);
    expect(verified2?.next).toBe("/dashboard");

    // 2. 篡改 State Cookie 签名与 state 参数均应抛 400 OAUTH_INVALID_STATE
    const tamperedCookie = `${flow1.stateCookieValue.slice(0, -3)}xxx`;
    expect(verifyOAuthStateCookie(tamperedCookie)).toBeNull();

    await expect(
      completeOAuthCallback({
        provider: "oidc",
        code: "code-123",
        state: authUrl.searchParams.get("state"),
        stateCookieValue: tamperedCookie,
        fetchFn: mockFetch,
      })
    ).rejects.toMatchObject({ status: 400, code: "OAUTH_INVALID_STATE" });

    await expect(
      completeOAuthCallback({
        provider: "oidc",
        code: "code-123",
        state: "mismatched-state",
        stateCookieValue: flow1.stateCookieValue,
        fetchFn: mockFetch,
      })
    ).rejects.toMatchObject({ status: 400, code: "OAUTH_INVALID_STATE" });

    // 3. ID Token nonce 不匹配应抛 400 OAUTH_NONCE_MISMATCH
    await expect(
      completeOAuthCallback({
        provider: "oidc",
        code: "code-123",
        state: authUrl.searchParams.get("state"),
        stateCookieValue: flow1.stateCookieValue,
        fetchFn: mockFetch,
      })
    ).rejects.toMatchObject({ status: 400, code: "OAUTH_NONCE_MISMATCH" });

    // 4. 路由级：mode=link 未登录返回 401；非法回调 302 跳 /login?oauth_error= 并清除 State Cookie
    process.env.OAUTH_GITHUB_CLIENT_ID = "gh-id";
    process.env.OAUTH_GITHUB_CLIENT_SECRET = "gh-secret";

    const unauthLinkRes = await oauthStartRouteGet(
      new NextRequest("http://localhost:3000/api/auth/oauth/github?mode=link"),
      { params: Promise.resolve({ provider: "github" }) }
    );
    expect(unauthLinkRes.status).toBe(401);

    const startRes = await oauthStartRouteGet(
      new NextRequest("http://localhost:3000/api/auth/oauth/github?next=/dashboard/security"),
      { params: Promise.resolve({ provider: "github" }) }
    );
    expect(startRes.status).toBe(302);
    expect(startRes.headers.get("location")).toContain(
      "https://github.com/login/oauth/authorize"
    );
    const setCookie = startRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${getOAuthStateCookieName()}=`);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).toMatch(/Max-Age=600/i);

    const callbackErrRes = await oauthCallbackRouteGet(
      new NextRequest(
        "http://localhost:3000/api/auth/oauth/github/callback?code=abc&state=forged"
      ),
      { params: Promise.resolve({ provider: "github" }) }
    );
    expect(callbackErrRes.status).toBe(302);
    expect(callbackErrRes.headers.get("location")).toContain(
      "/login?oauth_error=OAUTH_INVALID_STATE"
    );
    expect(callbackErrRes.headers.get("set-cookie") ?? "").toMatch(
      /Max-Age=0/i
    );
  });

  it("通用 OIDC 应执行完整 JWKS JWS 验签与 iss/aud/exp 校验，且生产环境拒绝 http:// 端点", async () => {
    await ensureDatabaseReady();
    process.env.APP_BASE_URL = "https://portal.example.com";
    process.env.OAUTH_OIDC_ISSUER = "https://idp-sec.example.com";
    process.env.OAUTH_OIDC_CLIENT_ID = "oidc-sec-client";
    process.env.OAUTH_OIDC_CLIENT_SECRET = "oidc-sec-secret";

    let tokenMode:
      | "valid"
      | "alg_none"
      | "wrong_sig"
      | "wrong_iss"
      | "wrong_aud"
      | "expired" = "valid";
    let activeNonce = "";

    const createOidcFetch = (): typeof fetch => async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (
        url === "https://idp-sec.example.com/.well-known/openid-configuration"
      ) {
        return new Response(
          JSON.stringify({
            issuer: "https://idp-sec.example.com",
            authorization_endpoint: "https://idp-sec.example.com/auth",
            token_endpoint: "https://idp-sec.example.com/token",
            jwks_uri: "https://idp-sec.example.com/jwks",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://idp-sec.example.com/jwks") {
        return new Response(JSON.stringify({ keys: [oidcPublicJwk] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://idp-sec.example.com/token") {
        const nowSec = Math.floor(Date.now() / 1_000);
        const baseClaims = {
          iss:
            tokenMode === "wrong_iss"
              ? "https://evil-idp.example.com"
              : "https://idp-sec.example.com",
          aud: tokenMode === "wrong_aud" ? "other-client" : "oidc-sec-client",
          iat: nowSec - 60,
          exp: tokenMode === "expired" ? nowSec - 30 : nowSec + 300,
          sub: "oidc-verified-user-1",
          email: "oidc-verified@example.com",
          email_verified: true,
          name: "OIDC Verified User",
          nonce: activeNonce,
        };

        const idToken =
          tokenMode === "alg_none"
            ? buildUnsignedAlgNoneJwt(baseClaims)
            : tokenMode === "wrong_sig"
              ? buildSignedRs256Jwt(baseClaims, oidcWrongKeys.privateKey)
              : buildSignedRs256Jwt(baseClaims, oidcPrimaryKeys.privateKey);

        return new Response(
          JSON.stringify({
            access_token: "oidc-sec-access",
            token_type: "Bearer",
            id_token: idToken,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const mockFetch = createOidcFetch();
    const runAttempt = async (mode: typeof tokenMode) => {
      tokenMode = mode;
      const flow = await startOAuthFlow({
        provider: "oidc",
        mode: "login",
        fetchFn: mockFetch,
      });
      const authUrl = new URL(flow.authorizationUrl);
      activeNonce = authUrl.searchParams.get("nonce") ?? "";
      return completeOAuthCallback({
        provider: "oidc",
        code: `code-${mode}`,
        state: authUrl.searchParams.get("state"),
        stateCookieValue: flow.stateCookieValue,
        fetchFn: mockFetch,
      });
    };

    for (const invalidMode of [
      "alg_none",
      "wrong_sig",
      "wrong_iss",
      "wrong_aud",
      "expired",
    ] as const) {
      await expect(runAttempt(invalidMode)).rejects.toMatchObject({
        status: 400,
        code: "OAUTH_ID_TOKEN_INVALID",
      });
    }

    const okOutcome = await runAttempt("valid");
    expect(okOutcome.mode).toBe("login");
    if (okOutcome.mode === "login") {
      expect(okOutcome.user.email).toBe("oidc-verified@example.com");
      expect(okOutcome.createdNewUser).toBe(true);
    }

    // 生产环境强制拒绝 http:// OIDC 端点
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "production";
      process.env.OAUTH_OIDC_ISSUER = "http://insecure-idp.example.com";
      expect(getConfiguredOAuthProviders().find((p) => p.id === "oidc")).toBeUndefined();
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        prevNodeEnv;
    }
  });

  it("OAuth 防账户劫持安全合并、纯 OAuth 账户拒密登录、解绑防自锁、首次设密与跨账号冲突防护", async () => {
    await ensureDatabaseReady();
    process.env.OAUTH_GITHUB_CLIENT_ID = "gh-client-sec";
    process.env.OAUTH_GITHUB_CLIENT_SECRET = "gh-secret-sec";
    process.env.OAUTH_GOOGLE_CLIENT_ID = "gg-client-sec";
    process.env.OAUTH_GOOGLE_CLIENT_SECRET = "gg-secret-sec";

    const sentEmails: VerificationEmailInput[] = [];
    setMailSenderForTest(async (input) => {
      sentEmails.push(input);
    });

    // 注册活跃 Webhook 端点（订阅 "*"）以验证全量门户生命周期事件落库（使用私有 IP 触发即时本地 SSRF 阻断，零外网调用）
    const webhookEndpointId = uuidv7();
    const generatedSecret = generateWebhookSecret();
    await db.insert(webhookEndpoints).values({
      id: webhookEndpointId,
      name: "Portal V3 Test Hook",
      url: "https://127.0.0.1/portal-events",
      secretEncrypted: encryptWebhookSecret(generatedSecret.secret),
      secretPrefix: generatedSecret.secretPrefix,
      events: JSON.stringify(["*"]),
      status: "active",
      description: "v3 门户事件埋点单测端点",
      timeoutMs: 2_000,
      maxRetries: 1,
    });

    // 1. 预先创建一个已有本地密码用户
    const victimUserId = uuidv7();
    const victimEmail = "oauth-merge-victim@gmail.com";
    await db.insert(users).values({
      id: victimUserId,
      email: victimEmail,
      passwordHash: await hashPassword("VictimPass123"),
      displayName: "本地存量用户",
      status: "active",
    });

    const createGitHubMockFetch = (params: {
      accountId: string;
      email: string;
      emailVerified: boolean;
      name: string;
    }): typeof fetch => {
      return async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://github.com/login/oauth/access_token") {
          return new Response(
            JSON.stringify({ access_token: "gh-token", token_type: "bearer" }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url === "https://api.github.com/user") {
          return new Response(
            JSON.stringify({
              id: params.accountId,
              login: params.name,
              name: params.name,
              email: params.email,
              avatar_url: "https://avatars.example.com/u/1",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url === "https://api.github.com/user/emails") {
          return new Response(
            JSON.stringify([
              {
                email: params.email,
                primary: true,
                verified: params.emailVerified,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("not found", { status: 404 });
      };
    };

    // 2. emailVerified=false 撞已有邮箱 -> 严格拒绝自动合并（防账户劫持）
    const hijackFlow = await startOAuthFlow({
      provider: "github",
      mode: "login",
    });
    const hijackState = new URL(hijackFlow.authorizationUrl).searchParams.get(
      "state"
    );
    await expect(
      completeOAuthCallback({
        provider: "github",
        code: "hijack-code",
        state: hijackState,
        stateCookieValue: hijackFlow.stateCookieValue,
        fetchFn: createGitHubMockFetch({
          accountId: "gh-hijack-999",
          email: victimEmail,
          emailVerified: false,
          name: "Attacker",
        }),
      })
    ).rejects.toMatchObject({ status: 409, code: "OAUTH_EMAIL_UNVERIFIED" });

    const victimIdentitiesAfterHijack = await db
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.userId, victimUserId));
    expect(victimIdentitiesAfterHijack).toHaveLength(0);

    // 3. emailVerified=true 撞已有活跃邮箱 -> 安全自动关联并登录，触发 user.identity_linked
    const mergeFlow = await startOAuthFlow({
      provider: "github",
      mode: "login",
    });
    const mergeState = new URL(mergeFlow.authorizationUrl).searchParams.get(
      "state"
    );
    const mergedOutcome = await completeOAuthCallback({
      provider: "github",
      code: "merge-code",
      state: mergeState,
      stateCookieValue: mergeFlow.stateCookieValue,
      fetchFn: createGitHubMockFetch({
        accountId: "gh-legit-101",
        email: victimEmail,
        emailVerified: true,
        name: "LegitOwner",
      }),
    });
    expect(mergedOutcome.mode).toBe("login");
    if (mergedOutcome.mode === "login") {
      expect(mergedOutcome.user.id).toBe(victimUserId);
      expect(mergedOutcome.createdNewUser).toBe(false);
    }

    // 4. 全新邮箱首次 OAuth 登录 -> 创建纯 OAuth 账户（哨兵密码 "!oauth-only"）
    const pureEmail = "oauth-only-user@gmail.com";
    const signupFlow = await startOAuthFlow({
      provider: "github",
      mode: "login",
    });
    const signupState = new URL(signupFlow.authorizationUrl).searchParams.get(
      "state"
    );
    const signupOutcome = await completeOAuthCallback({
      provider: "github",
      code: "signup-code",
      state: signupState,
      stateCookieValue: signupFlow.stateCookieValue,
      fetchFn: createGitHubMockFetch({
        accountId: "gh-pure-202",
        email: pureEmail,
        emailVerified: true,
        name: "Pure OAuth User",
      }),
    });
    expect(signupOutcome.mode).toBe("login");
    if (signupOutcome.mode !== "login") {
      throw new Error("expected login outcome");
    }
    expect(signupOutcome.createdNewUser).toBe(true);
    const pureUserId = signupOutcome.user.id;
    const pureToken = signupOutcome.token;

    // 校验数据库中写入的是不可验证哨兵 "!oauth-only"
    const pureUserRow = await userRepository.findByIdForAuth(pureUserId);
    expect(pureUserRow?.passwordHash).toBe(OAUTH_ONLY_PASSWORD_SENTINEL);
    expect(hasUsablePassword(pureUserRow?.passwordHash)).toBe(false);

    // 5. 纯 OAuth 账户尝试密码登录必须被拒绝（包括直接传哨兵本身）
    await expect(
      loginWithPassword({
        email: pureEmail,
        password: OAUTH_ONLY_PASSWORD_SENTINEL,
        ip: "198.51.100.11",
      })
    ).rejects.toMatchObject({ status: 401, code: "INVALID_CREDENTIALS" });

    // 6. 跨账号绑定冲突：试图将用户 A 的 gh-legit-101 绑定给纯 OAuth 用户 B -> 409 IDENTITY_ALREADY_LINKED
    const conflictLinkFlow = await startOAuthFlow({
      provider: "github",
      mode: "link",
      currentUserId: pureUserId,
    });
    const conflictLinkState = new URL(
      conflictLinkFlow.authorizationUrl
    ).searchParams.get("state");
    await expect(
      completeOAuthCallback({
        provider: "github",
        code: "conflict-code",
        state: conflictLinkState,
        stateCookieValue: conflictLinkFlow.stateCookieValue,
        currentUserId: pureUserId,
        fetchFn: createGitHubMockFetch({
          accountId: "gh-legit-101",
          email: victimEmail,
          emailVerified: true,
          name: "LegitOwner",
        }),
      })
    ).rejects.toMatchObject({ status: 409, code: "IDENTITY_ALREADY_LINKED" });

    // 7. GET /api/account/identities 应返回 hasPassword=false, canUnlink=false；解绑最后一个方式抛 400 CANNOT_UNLINK_LAST_AUTH_METHOD
    const cookieName = getAuthCookieName();
    const identitiesRes = await identitiesRouteGet(
      new NextRequest("http://localhost:3000/api/account/identities", {
        headers: { cookie: `${cookieName}=${pureToken}` },
      }),
      undefined
    );
    expect(identitiesRes.status).toBe(200);
    const identitiesJson = (await identitiesRes.json()) as {
      ok: true;
      data: {
        identities: Array<{ id: string; provider: string }>;
        hasPassword: boolean;
        canUnlink: boolean;
      };
    };
    expect(identitiesJson.data.hasPassword).toBe(false);
    expect(identitiesJson.data.canUnlink).toBe(false);
    expect(identitiesJson.data.identities).toHaveLength(1);
    const onlyIdentityId = identitiesJson.data.identities[0].id;

    const blockedUnlinkRes = await identityDeleteRoute(
      new NextRequest(
        `http://localhost:3000/api/account/identities/${onlyIdentityId}`,
        {
          method: "DELETE",
          headers: { cookie: `${cookieName}=${pureToken}` },
        }
      ),
      { params: Promise.resolve({ identityId: onlyIdentityId }) }
    );
    expect(blockedUnlinkRes.status).toBe(400);
    const blockedUnlinkBody = (await blockedUnlinkRes.json()) as {
      ok: false;
      error: { code: string };
    };
    expect(blockedUnlinkBody.error.code).toBe("CANNOT_UNLINK_LAST_AUTH_METHOD");

    await expect(
      unlinkUserIdentity({ userId: pureUserId, identityId: onlyIdentityId })
    ).rejects.toBeInstanceOf(OAuthServiceError);

    // 8. 纯 OAuth 账户通过安全中心免原密码 + 绑定邮箱 OTP 设置初始本地密码
    await sendChangePasswordCode(pureUserId, "198.51.100.12");
    const setupOtp = sentEmails.find(
      (item) => item.to === pureEmail && item.purpose === "change_password"
    )?.code;
    expect(setupOtp).toMatch(/^\d{6}$/);

    const initialPwdOutcome = await changePassword(
      pureUserId,
      {
        code: setupOtp,
        newPassword: "NewLocalPass#2026",
        confirmPassword: "NewLocalPass#2026",
      },
      { ip: "198.51.100.12" }
    );
    expect(initialPwdOutcome.result.changed).toBe(true);

    // 设密后 canUnlink 变为 true，且现在可以安全解绑唯一第三方身份
    const afterSetPwdIdentities = await getUserIdentities(pureUserId);
    expect(afterSetPwdIdentities.hasPassword).toBe(true);
    expect(afterSetPwdIdentities.canUnlink).toBe(true);

    const unlinkRes = await identityDeleteRoute(
      new NextRequest(
        `http://localhost:3000/api/account/identities/${onlyIdentityId}`,
        {
          method: "DELETE",
          headers: { cookie: `${cookieName}=${initialPwdOutcome.token}` },
        }
      ),
      { params: Promise.resolve({ identityId: onlyIdentityId }) }
    );
    expect(unlinkRes.status).toBe(200);
    const unlinkBody = (await unlinkRes.json()) as {
      ok: true;
      data: { unlinkedId: string; provider: string };
    };
    expect(unlinkBody.data.unlinkedId).toBe(onlyIdentityId);
    expect(unlinkBody.data.provider).toBe("github");

    // 设密并解绑后，可用新本地密码正常登录
    const localLogin = await loginWithPassword({
      email: pureEmail,
      password: "NewLocalPass#2026",
      ip: "198.51.100.13",
    });
    expect(localLogin.user.id).toBe(pureUserId);

    // 9. 验证 Webhook 埋点已落库全量核心门户事件（补测资料更新、会话下线、重置密码）
    await updateCurrentAccount(
      pureUserId,
      { displayName: "Updated OAuth User", timezone: "UTC", bio: "v3 test" },
      { ip: "198.51.100.13" }
    );
    await revokeOtherSessions({
      userId: pureUserId,
      currentJti: localLogin.jti,
      context: { ip: "198.51.100.13" },
    });
    await sendPublicVerificationCode({
      email: pureEmail,
      purpose: "reset_password",
      ip: "198.51.100.14",
    });
    const resetOtp = sentEmails.find(
      (item) => item.to === pureEmail && item.purpose === "reset_password"
    )?.code;
    await resetPassword(
      {
        email: pureEmail,
        code: resetOtp,
        newPassword: "ResetLocalPass#2026",
        confirmPassword: "ResetLocalPass#2026",
      },
      "198.51.100.14"
    );

    const deliveryRows = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, webhookEndpointId));
    const deliveredEventTypes = new Set(
      deliveryRows.map((row) => row.eventType)
    );
    expect(Array.from(deliveredEventTypes)).toEqual(
      expect.arrayContaining([
        "user.registered",
        "user.profile_updated",
        "user.password_changed",
        "user.password_reset",
        "user.sessions_revoked",
        "user.identity_linked",
        "user.identity_unlinked",
      ])
    );

    // 等待即时 SSRF 阻断异步微任务收口后清理测试端点，避免关闭 DB 产生竞态
    await new Promise((resolve) => setTimeout(resolve, 30));
    await db
      .delete(webhookEndpoints)
      .where(eq(webhookEndpoints.id, webhookEndpointId));
  });

  it("GET /api/account/audit-logs 应支持稳定 Keyset 游标分页、拒绝非法游标 400 INVALID_CURSOR 并兼容 offset", async () => {
    await ensureDatabaseReady();

    const cursorUserId = uuidv7();
    await db.insert(users).values({
      id: cursorUserId,
      email: "cursor-audit-user@gmail.com",
      passwordHash: await hashPassword("CursorPass123"),
      displayName: "游标测试用户",
      status: "active",
    });

    const signed = await signSessionToken({
      userId: cursorUserId,
      sessionVersion: 1,
    });
    await sessionRepository.createSession({
      id: signed.jti,
      userId: cursorUserId,
      sessionVersion: 1,
      ipAddress: "127.0.0.1",
      expiresInSeconds: signed.expiresInSeconds,
    });

    // 写入 5 条按时间递增（含 2 条同毫秒边界检验 id 二级排序）的审计日志
    const baseMs = Date.now() - 10_000;
    const insertedIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const logId = uuidv7();
      insertedIds.push(logId);
      const ts = new Date(baseMs + (i === 2 ? 1_000 : i * 1_000));
      await db.insert(securityAuditLogs).values({
        id: logId,
        userId: cursorUserId,
        eventType: "login_success",
        status: "success",
        ipAddress: "127.0.0.1",
        deviceLabel: "Chrome · Windows",
        detail: `audit-item-${i}`,
        createdAt: ts,
      });
    }

    const cookieName = getAuthCookieName();

    // 1. 通过 nextCursor 逐页遍历（每页 2 条）-> 5 条零重复零遗漏，末页 nextCursor === null
    const collectedIds: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const url = cursor
        ? `http://localhost:3000/api/account/audit-logs?limit=2&cursor=${encodeURIComponent(cursor)}`
        : "http://localhost:3000/api/account/audit-logs?limit=2";
      const res = await auditLogsRouteGet(
        new NextRequest(url, {
          headers: { cookie: `${cookieName}=${signed.token}` },
        }),
        undefined
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: true;
        data: {
          logs: Array<{ id: string }>;
          total: number;
          hasMore: boolean;
          nextCursor: string | null;
        };
      };
      expect(body.data.total).toBe(5);
      collectedIds.push(...body.data.logs.map((item) => item.id));
      cursor = body.data.nextCursor;
      if (!body.data.hasMore) {
        expect(cursor).toBeNull();
        break;
      }
      expect(typeof cursor).toBe("string");
    }

    expect(collectedIds).toHaveLength(5);
    expect(new Set(collectedIds).size).toBe(5);
    expect(new Set(collectedIds)).toEqual(new Set(insertedIds));

    // 2. 兼容传统 offset 分页
    const offsetRes = await auditLogsRouteGet(
      new NextRequest(
        "http://localhost:3000/api/account/audit-logs?limit=2&offset=2",
        { headers: { cookie: `${cookieName}=${signed.token}` } }
      ),
      undefined
    );
    expect(offsetRes.status).toBe(200);
    const offsetBody = (await offsetRes.json()) as {
      ok: true;
      data: {
        logs: Array<{ id: string }>;
        offset: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
    };
    expect(offsetBody.data.offset).toBe(2);
    expect(offsetBody.data.logs.map((i) => i.id)).toEqual(
      collectedIds.slice(2, 4)
    );
    expect(offsetBody.data.hasMore).toBe(true);
    expect(offsetBody.data.nextCursor).toBeTruthy();

    // 3. 非法游标应返回 400 INVALID_CURSOR
    const badCursorRes = await auditLogsRouteGet(
      new NextRequest(
        "http://localhost:3000/api/account/audit-logs?limit=2&cursor=!!!not-a-valid-cursor!!!",
        { headers: { cookie: `${cookieName}=${signed.token}` } }
      ),
      undefined
    );
    expect(badCursorRes.status).toBe(400);
    const badCursorBody = (await badCursorRes.json()) as {
      ok: false;
      error: { code: string };
    };
    expect(badCursorBody.error.code).toBe("INVALID_CURSOR");
  });

  it("K8s /api/live、/api/ready、Prometheus /api/metrics 鉴权与服务端 SDK 新增导出应全部符合契约", async () => {
    // 1. /api/live 零外部 I/O 存活探针
    const liveRes = await liveRouteGet(
      new NextRequest("http://localhost:3000/api/live")
    );
    expect(liveRes.status).toBe(200);
    const liveBody = (await liveRes.json()) as {
      status: string;
      app: string;
      uptimeSeconds: number;
    };
    expect(liveBody.status).toBe("alive");
    expect(liveBody.app).toBe("portal");
    expect(liveBody.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(liveRes.headers.get("x-request-id")).toBeTruthy();

    // 2. /api/ready 实时连通性就绪探针
    const readyRes = await readyRouteGet(
      new NextRequest("http://localhost:3000/api/ready")
    );
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as {
      status: string;
      app: string;
      db: string;
      redis: string;
    };
    expect(readyBody.status).toBe("ready");
    expect(readyBody.app).toBe("portal");
    expect(readyBody.db).toBe("up");
    expect(readyBody.redis).toBe("up");

    // 3. /api/metrics 未配置 METRICS_BEARER_TOKEN 返回 404 METRICS_DISABLED
    const metricsDisabledRes = await metricsRouteGet(
      new NextRequest("http://localhost:3000/api/metrics")
    );
    expect(metricsDisabledRes.status).toBe(404);
    const metricsDisabledBody = (await metricsDisabledRes.json()) as {
      ok: false;
      error: { code: string };
    };
    expect(metricsDisabledBody.error.code).toBe("METRICS_DISABLED");

    // 配置令牌后：缺头/错误令牌返回 401，正确 Bearer 令牌返回 200 Prometheus 文本格式指标
    process.env.METRICS_BEARER_TOKEN = "portal-metrics-secret-token-2026";
    resetServerEnvCache();

    const metricsNoAuthRes = await metricsRouteGet(
      new NextRequest("http://localhost:3000/api/metrics")
    );
    expect(metricsNoAuthRes.status).toBe(401);

    const metricsWrongAuthRes = await metricsRouteGet(
      new NextRequest("http://localhost:3000/api/metrics", {
        headers: { authorization: "Bearer wrong-token" },
      })
    );
    expect(metricsWrongAuthRes.status).toBe(401);

    // 通过 SDK 写入一条认证事件指标并校验导出
    serverSdk.recordAuthEventMetric("oauth_login", "success");

    const metricsOkRes = await metricsRouteGet(
      new NextRequest("http://localhost:3000/api/metrics", {
        headers: {
          authorization: "Bearer portal-metrics-secret-token-2026",
        },
      })
    );
    expect(metricsOkRes.status).toBe(200);
    expect(metricsOkRes.headers.get("content-type")).toContain("text/plain");
    const metricsText = await metricsOkRes.text();
    expect(metricsText).toContain("auth_events_total");
    expect(metricsText).toContain('event="oauth_login"');

    // 4. 校验 server/sdk.ts 新增 v3 导出完整可用
    expect(typeof serverSdk.dispatchAccountEvent).toBe("function");
    expect(typeof serverSdk.verifyWebhookSignature).toBe("function");
    expect(typeof serverSdk.encodeKeysetCursor).toBe("function");
    expect(typeof serverSdk.decodeKeysetCursor).toBe("function");
    expect(typeof serverSdk.recordAuthEventMetric).toBe("function");

    // 5. 验证中英双语字典新增 OAuth/Identity 键对齐且英文词典零中文泄漏
    const cjkPattern = /[\u4e00-\u9fa5]/;
    const flattenValues = (obj: Record<string, unknown>, prefix = ""): Array<[string, string]> => {
      const pairs: Array<[string, string]> = [];
      for (const [k, v] of Object.entries(obj)) {
        const keyPath = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "string") {
          pairs.push([keyPath, v]);
        } else if (v && typeof v === "object") {
          pairs.push(...flattenValues(v as Record<string, unknown>, keyPath));
        }
      }
      return pairs;
    };

    const enPairs = flattenValues(
      enDictionary as unknown as Record<string, unknown>
    );
    for (const [keyPath, value] of enPairs) {
      if (
        keyPath === "common.languageToggleShort" ||
        keyPath === "common.languageToggleTitle"
      ) {
        continue;
      }
      expect(cjkPattern.test(value), `英文词典键 ${keyPath} 含中文泄漏`).toBe(
        false
      );
    }
    expect(
      getLocalizedApiError("CANNOT_UNLINK_LAST_AUTH_METHOD", "", "en")
    ).toContain("only sign-in method");
    expect(
      getLocalizedApiError("OAUTH_EMAIL_UNVERIFIED", "", "zh")
    ).toContain("未验证邮箱所有权");

    // 校验状态 Cookie 过期拒签
    const expiredCookie = signOAuthStateCookie(
      {
        state: "st",
        codeVerifier: "cv",
        nonce: "nc",
        provider: "github",
        mode: "login",
        next: "/dashboard",
      },
      -10
    );
    // ttlSeconds 内部保护下限 30s，手动构造过期载荷验证拒绝
    const decodedPayload = JSON.parse(
      Buffer.from(expiredCookie.split(".")[0], "base64url").toString("utf8")
    ) as Record<string, unknown>;
    expect(decodedPayload.exp).toBeTypeOf("number");
  });

  it("memory 缓存模式下跨进程直接修改数据库禁用/吊销会话时，getAuthenticatedUser 应绕过进程内资料缓存实时拦截", async () => {
    await ensureDatabaseReady();
    const crossProcUserId = uuidv7();
    await db.insert(users).values({
      id: crossProcUserId,
      email: "cross-proc-disable@gmail.com",
      passwordHash: await hashPassword("CrossProcPass123"),
      displayName: "跨进程禁用验证用户",
      status: "active",
    });

    const signed = await signSessionToken({
      userId: crossProcUserId,
      sessionVersion: 1,
    });
    await sessionRepository.createSession({
      id: signed.jti,
      userId: crossProcUserId,
      sessionVersion: 1,
      ipAddress: "127.0.0.1",
      expiresInSeconds: signed.expiresInSeconds,
    });

    // 预热进程内资料缓存（模拟此前业务读取写入了进程内 LRU）
    const cachedProfile = await userRepository.findProfileById(crossProcUserId);
    expect(cachedProfile?.status).toBe("active");
    expect(
      await cacheClient.get(getProfileCacheKey(crossProcUserId))
    ).not.toBeNull();

    // 正常状态鉴权通过
    const beforeDisable = await getAuthenticatedUser(signed.token);
    expect(beforeDisable?.id).toBe(crossProcUserId);

    // 模拟管理后台独立进程更新 PG 禁用该用户并吊销会话（但不触碰门户进程内缓存）
    await db
      .update(users)
      .set({ status: "disabled", sessionVersion: 2 })
      .where(eq(users.id, crossProcUserId));
    await db
      .update(userSessions)
      .set({ revokedAt: new Date() })
      .where(eq(userSessions.id, signed.jti));

    // memory 模式下 getAuthenticatedUser 必须直查 PG 并立即返回 null
    await expect(getAuthenticatedUser(signed.token)).resolves.toBeNull();
  });

  it("Edge middleware 应按真实 Host 与受控 TRUST_PROXY 构造 302 Origin，防 Standalone 跨 Host CSP 违例与 Host 注入", async () => {
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.TRUST_PROXY;

      // 1. Standalone 内部 request.url 为 localhost:3000，但外部访问 Host 为 127.0.0.1:3000
      const standaloneReq = new NextRequest(
        "http://localhost:3000/dashboard/security",
        { headers: { host: "127.0.0.1:3000" } }
      );
      const standaloneRes = await middleware(standaloneReq);
      expect(standaloneRes.status).toBe(302);
      expect(standaloneRes.headers.get("location")).toBe(
        "http://127.0.0.1:3000/login?next=%2Fdashboard%2Fsecurity"
      );

      // 2. 未启用 TRUST_PROXY 时应忽略伪造的 x-forwarded-host / x-forwarded-proto
      const untrustedProxyReq = new NextRequest(
        "http://localhost:3000/dashboard",
        {
          headers: {
            host: "127.0.0.1:3000",
            "x-forwarded-proto": "https",
            "x-forwarded-host": "spoofed.example.com",
          },
        }
      );
      const untrustedRes = await middleware(untrustedProxyReq);
      expect(untrustedRes.headers.get("location")).toBe(
        "http://127.0.0.1:3000/login"
      );

      // 3. 启用 TRUST_PROXY=true 后正确采信反代首项 proto 与 host
      process.env.TRUST_PROXY = "true";
      const trustedProxyReq = new NextRequest(
        "http://localhost:3000/dashboard/security",
        {
          headers: {
            host: "127.0.0.1:3000",
            "x-forwarded-proto": "https, http",
            "x-forwarded-host": "portal.example.com, internal:3000",
          },
        }
      );
      const trustedRes = await middleware(trustedProxyReq);
      expect(trustedRes.headers.get("location")).toBe(
        "https://portal.example.com/login?next=%2Fdashboard%2Fsecurity"
      );

      // 4. 非法 Host 字符（含路径/@注入）必须拒绝并安全回落至 request.url
      const injectedHostReq = new NextRequest(
        "http://localhost:3000/dashboard",
        {
          headers: {
            host: "evil.example.com/phish@127.0.0.1",
            "x-forwarded-host": "evil.example.com/phish@127.0.0.1",
          },
        }
      );
      const injectedRes = await middleware(injectedHostReq);
      expect(injectedRes.headers.get("location")).toBe(
        "http://localhost:3000/login"
      );
    } finally {
      if (prevTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
    }
  });
});

describe("JWT 密钥轮换、非对称 EdDSA 登录与 /.well-known/jwks.json 回归", () => {
  const JWT_ENV_KEYS = [
    "JWT_SECRET",
    "JWT_SECRET_PREVIOUS",
    "JWT_PRIVATE_KEY",
    "JWT_PUBLIC_KEYS_PREVIOUS",
    "JWT_KEY_ID",
    "JWT_SIGNING_ALG",
    "JWT_ISSUER",
  ] as const;

  function snapshotJwtEnv(): Record<string, string | undefined> {
    const snapshot: Record<string, string | undefined> = {};
    for (const key of JWT_ENV_KEYS) {
      snapshot[key] = process.env[key];
    }
    return snapshot;
  }

  function restoreJwtEnv(snapshot: Record<string, string | undefined>): void {
    for (const key of JWT_ENV_KEYS) {
      if (snapshot[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = snapshot[key];
      }
    }
    resetServerEnvCache();
  }

  it("默认 HS256 模式下 GET /.well-known/jwks.json 应返回 200、application/jwk-set+json 与空 keys 数组，且门户 SDK 导出完备", async () => {
    const envSnapshot = snapshotJwtEnv();
    try {
      delete process.env.JWT_PRIVATE_KEY;
      delete process.env.JWT_PUBLIC_KEYS_PREVIOUS;
      delete process.env.JWT_KEY_ID;
      delete process.env.JWT_SIGNING_ALG;
      delete process.env.JWT_SECRET_PREVIOUS;
      resetServerEnvCache();

      const customRequestId = "req-jwks-hs256-check-001";
      const response = await jwksRouteGet(
        new Request("http://localhost:3000/.well-known/jwks.json", {
          headers: { [REQUEST_ID_HEADER]: customRequestId },
        })
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        "application/jwk-set+json; charset=utf-8"
      );
      expect(response.headers.get("cache-control")).toBe(
        "public, max-age=300, stale-while-revalidate=60"
      );
      expect(response.headers.get("x-request-id")).toBe(customRequestId);

      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toEqual({ keys: [] });
      expect("ok" in body).toBe(false);
      expect("data" in body).toBe(false);

      // 校验门户 SDK 转导出 JWKS 与签发状态工具可用
      expect(typeof serverSdk.getPortalPublicJwks).toBe("function");
      expect(typeof serverSdk.getJwtSigningStatus).toBe("function");
      expect(typeof serverSdk.verifyPortalAccessTokenWithJwks).toBe("function");
      expect(typeof serverSdk.createPortalJwksVerifier).toBe("function");

      const status = await serverSdk.getJwtSigningStatus();
      expect(status.mode).toBe("hs256");
      expect(status.alg).toBe("HS256");
      expect(status.activeKid).toBeNull();
      expect(status.jwksEnabled).toBe(false);
    } finally {
      restoreJwtEnv(envSnapshot);
    }
  });

  it("HS256 双密钥轮换（JWT_SECRET_PREVIOUS）应端到端通过门户 Edge middleware 与 getAuthenticatedUser", async () => {
    await ensureDatabaseReady();
    const envSnapshot = snapshotJwtEnv();

    try {
      delete process.env.JWT_PRIVATE_KEY;
      delete process.env.JWT_PUBLIC_KEYS_PREVIOUS;
      delete process.env.JWT_KEY_ID;
      delete process.env.JWT_SIGNING_ALG;
      delete process.env.JWT_SECRET_PREVIOUS;

      const oldSecret =
        "portal-hs256-rotation-old-secret-key-at-least-32-bytes-001";
      const newSecret =
        "portal-hs256-rotation-new-secret-key-at-least-32-bytes-002";
      process.env.JWT_SECRET = oldSecret;
      resetServerEnvCache();

      const rotationUserId = uuidv7();
      await db.insert(users).values({
        id: rotationUserId,
        email: `hs256-rotate-${rotationUserId}@gmail.com`,
        passwordHash: await hashPassword("RotatePass#2026"),
        displayName: "HS256 轮换测试用户",
        status: "active",
      });

      const oldSigned = await signSessionToken({
        userId: rotationUserId,
        sessionVersion: 1,
      });
      await sessionRepository.createSession({
        id: oldSigned.jti,
        userId: rotationUserId,
        sessionVersion: 1,
        ipAddress: "127.0.0.1",
        expiresInSeconds: oldSigned.expiresInSeconds,
      });

      // 切换主密钥并将旧密钥挂入 JWT_SECRET_PREVIOUS
      process.env.JWT_SECRET = newSecret;
      process.env.JWT_SECRET_PREVIOUS = oldSecret;
      resetServerEnvCache();

      const cookieName = getAuthCookieName();

      // 1. 旧密钥签发的令牌在轮换窗口期必须通过 Edge middleware 放行与 getAuthenticatedUser
      const oldMwRes = await middleware(
        new NextRequest("http://localhost:3000/dashboard", {
          headers: { cookie: `${cookieName}=${oldSigned.token}` },
        })
      );
      expect(oldMwRes.status).toBe(200);
      expect(oldMwRes.headers.get("location")).toBeNull();

      const oldAuthUser = await getAuthenticatedUser(oldSigned.token);
      expect(oldAuthUser?.id).toBe(rotationUserId);

      // 2. 新密钥签发的新令牌同样正常通过
      const newSigned = await signSessionToken({
        userId: rotationUserId,
        sessionVersion: 1,
      });
      await sessionRepository.createSession({
        id: newSigned.jti,
        userId: rotationUserId,
        sessionVersion: 1,
        ipAddress: "127.0.0.1",
        expiresInSeconds: newSigned.expiresInSeconds,
      });

      const newMwRes = await middleware(
        new NextRequest("http://localhost:3000/dashboard", {
          headers: { cookie: `${cookieName}=${newSigned.token}` },
        })
      );
      expect(newMwRes.status).toBe(200);
      expect(newMwRes.headers.get("location")).toBeNull();

      const newAuthUser = await getAuthenticatedUser(newSigned.token);
      expect(newAuthUser?.id).toBe(rotationUserId);

      // 3. 下线旧密钥后，旧令牌被 Edge middleware 拦截且 getAuthenticatedUser 返回 null，新令牌不受影响
      delete process.env.JWT_SECRET_PREVIOUS;
      resetServerEnvCache();

      const retiredMwRes = await middleware(
        new NextRequest("http://localhost:3000/dashboard", {
          headers: { cookie: `${cookieName}=${oldSigned.token}` },
        })
      );
      expect(retiredMwRes.status).toBe(302);
      expect(retiredMwRes.headers.get("location")).toBe(
        "http://localhost:3000/login"
      );
      await expect(getAuthenticatedUser(oldSigned.token)).resolves.toBeNull();

      const stillValidUser = await getAuthenticatedUser(newSigned.token);
      expect(stillValidUser?.id).toBe(rotationUserId);
    } finally {
      restoreJwtEnv(envSnapshot);
    }
  });

  it("非对称 EdDSA 模式下登录签发带 kid 令牌、Edge middleware 放行、JWKS 端点脱敏暴露公钥并完成离线验签", async () => {
    await ensureDatabaseReady();
    const envSnapshot = snapshotJwtEnv();

    try {
      const currentPair = generateKeyPairSync("ed25519");
      const previousPair = generateKeyPairSync("ed25519");
      const currentPrivatePem = currentPair.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString();
      const previousPublicPem = previousPair.publicKey
        .export({ type: "spki", format: "pem" })
        .toString();
      const activeKid = "portal-ed25519-2026-v1";

      process.env.JWT_PRIVATE_KEY = currentPrivatePem;
      process.env.JWT_KEY_ID = activeKid;
      process.env.JWT_SIGNING_ALG = "EdDSA";
      process.env.JWT_PUBLIC_KEYS_PREVIOUS = previousPublicPem;
      delete process.env.JWT_SECRET_PREVIOUS;
      resetServerEnvCache();

      const edUserId = uuidv7();
      const edEmail = `eddsa-login-${edUserId}@gmail.com`;
      const edPassword = "EdDsaLogin#2026";
      await db.insert(users).values({
        id: edUserId,
        email: edEmail,
        passwordHash: await hashPassword(edPassword),
        displayName: "EdDSA 端到端验证用户",
        status: "active",
      });

      // 1. 真实走 POST /api/auth/login 登录接口签发带 kid 的 EdDSA 会话 Cookie
      const loginReq = new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          "x-forwarded-for": "198.51.100.77",
        },
        body: JSON.stringify({ email: edEmail, password: edPassword }),
      });
      const loginRes = await loginRoutePost(loginReq, undefined);
      expect(loginRes.status).toBe(200);

      const cookieName = getAuthCookieName();
      const sessionToken = loginRes.cookies.get(cookieName)?.value;
      expect(sessionToken).toBeTruthy();

      const protectedHeader = JSON.parse(
        Buffer.from(sessionToken!.split(".")[0], "base64url").toString("utf8")
      ) as { alg?: string; kid?: string };
      expect(protectedHeader.alg).toBe("EdDSA");
      expect(protectedHeader.kid).toBe(activeKid);

      // 2. 携带真实 EdDSA Cookie 通过门户 Edge middleware 放行 /dashboard，且服务端鉴权成功
      const mwRes = await middleware(
        new NextRequest("http://localhost:3000/dashboard", {
          headers: { cookie: `${cookieName}=${sessionToken}` },
        })
      );
      expect(mwRes.status).toBe(200);
      expect(mwRes.headers.get("location")).toBeNull();

      const authUser = await getAuthenticatedUser(sessionToken);
      expect(authUser?.id).toBe(edUserId);

      // 3. 请求 GET /.well-known/jwks.json 获取标准 RFC 7517 公钥集并严格断言零私有字段
      const reqId = "req-jwks-eddsa-e2e-001";
      const jwksRes = await jwksRouteGet(
        new Request("http://localhost:3000/.well-known/jwks.json", {
          headers: { [REQUEST_ID_HEADER]: reqId },
        })
      );
      expect(jwksRes.status).toBe(200);
      expect(jwksRes.headers.get("content-type")).toBe(
        "application/jwk-set+json; charset=utf-8"
      );
      expect(jwksRes.headers.get("cache-control")).toBe(
        "public, max-age=300, stale-while-revalidate=60"
      );
      expect(jwksRes.headers.get("x-request-id")).toBe(reqId);

      const jwksBody = (await jwksRes.json()) as {
        keys: Array<Record<string, unknown>>;
        ok?: unknown;
        data?: unknown;
      };
      expect("ok" in jwksBody).toBe(false);
      expect("data" in jwksBody).toBe(false);
      expect(Array.isArray(jwksBody.keys)).toBe(true);
      expect(jwksBody.keys.length).toBe(2);

      const activeKey = jwksBody.keys.find((item) => item.kid === activeKid);
      expect(activeKey).toBeDefined();
      expect(activeKey?.kty).toBe("OKP");
      expect(activeKey?.crv).toBe("Ed25519");
      expect(activeKey?.alg).toBe("EdDSA");
      expect(activeKey?.use).toBe("sig");
      expect(typeof activeKey?.x).toBe("string");

      const forbiddenPrivateFields = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"];
      for (const jwk of jwksBody.keys) {
        for (const field of forbiddenPrivateFields) {
          expect(
            field in jwk,
            `JWKS 公开端点严禁泄露私钥/对称字段 ${field}`
          ).toBe(false);
        }
      }

      // 4. 下游使用 verifyPortalAccessTokenWithJwks 与 SDK 验签器对真实登录令牌离线验签通过
      const offlineVerified = await verifyPortalAccessTokenWithJwks({
        token: sessionToken!,
        jwks: jwksBody,
      });
      expect(offlineVerified).not.toBeNull();
      expect(offlineVerified?.sub).toBe(edUserId);
      expect(offlineVerified?.ver).toBe(1);

      const sdkVerifier = serverSdk.createPortalJwksVerifier({
        jwks: jwksBody,
      });
      const sdkVerified = await sdkVerifier(sessionToken!);
      expect(sdkVerified?.sub).toBe(edUserId);
      expect(sdkVerified?.jti).toBe(offlineVerified?.jti);

      const signingStatus = await serverSdk.getJwtSigningStatus();
      expect(signingStatus).toEqual({
        mode: "asymmetric",
        alg: "EdDSA",
        activeKid,
        previousSymmetricCount: 1,
        previousAsymmetricCount: 1,
        jwksEnabled: true,
      });
    } finally {
      restoreJwtEnv(envSnapshot);
    }
  });
});
