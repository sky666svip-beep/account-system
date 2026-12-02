import { execFileSync } from "node:child_process";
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
} from "@/lib/validations/auth";
import {
  ALLOWED_EMAIL_DOMAINS,
  isAllowedRegistrationEmail,
} from "@/lib/validations/email-policy";
import { sanitizeRedirectPath } from "@/lib/validations/redirect";
import {
  auditLogQuerySchema,
  parseUserAgent,
  sessionIdParamSchema,
} from "@/lib/validations/security";
import { updateProfileSchema } from "@/lib/validations/account";
import {
  AUTH_COOKIE_NAME,
  buildClearedSessionCookieOptions,
  buildSessionCookieOptions,
  getAuthCookieName,
  parseExpiresInSeconds,
  signSessionToken,
  verifySessionToken,
} from "@/server/auth/jwt";
import {
  getPasswordSemaphoreStats,
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from "@/server/auth/password";
import { buildCacheKey } from "@/server/cache/keys";
import {
  getOtpCodeCacheKey,
  issueOtpChallenge,
  OTP_IP_RATE_LIMIT,
  OTP_MAX_ATTEMPTS,
  verifyAndConsumeOtp,
} from "@/server/cache/otp";
import {
  checkLoginRateLimit,
  EMAIL_LOGIN_RATE_LIMIT,
  extractClientIp,
  hashEmailForRateLimit,
  IP_LOGIN_RATE_LIMIT,
} from "@/server/cache/rate-limiter";
import {
  cacheClient,
  clearMemoryCache,
  getMemoryCacheSize,
  incrementMemoryWindow,
  MAX_MEMORY_CACHE_KEYS,
  setMemoryCacheMaxKeysForTest,
} from "@/server/cache/redis";
import { getServerEnv, resetServerEnvCache } from "@/server/config/env";
import {
  isWeakOrPlaceholderSecret,
  runProductionPreflight,
} from "@/server/config/preflight";
import {
  checkDbHealth,
  closeDatabase,
  db,
  DEMO_USER_SEED,
  ensureDatabaseReady,
} from "@/server/db";
import { cleanupExpiredRecords } from "@/server/db/cleanup";
import {
  securityAuditLogs,
  users,
  userSessions,
} from "@/server/db/schema";
import {
  ApiBoundaryError,
  apiSuccess,
  createPublicApiHandler,
  DEFAULT_MAX_JSON_BODY_BYTES,
  parseJsonBody,
  REQUEST_ID_HEADER,
  resolveRequestId,
  verifyCsrfOrigin,
} from "@/server/http/api-handler";
import * as serverSdk from "@/server/sdk";
import { resolveRequestLocale } from "@/server/http/locale";
import {
  REDACTED_PLACEHOLDER,
  redactSensitiveData,
} from "@/server/http/logger";
import {
  buildVerificationEmailContent,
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
    expect(demoUser?.email).toBe("demo@portal.io");
  });

  it("Repository 应执行 Cache-Aside 回填、严禁缓存密码哈希并在写库后主动失效缓存", async () => {
    for (let i = 0; i < 20; i += 1) {
      const ttl = computeProfileCacheTtl();
      expect(ttl).toBeGreaterThanOrEqual(900);
      expect(ttl).toBeLessThanOrEqual(1020);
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
    expect(firstRead?.email).toBe("demo@portal.io");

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
      email: "  DEMO@PORTAL.IO ",
      password: DEMO_USER_SEED.password,
      ip: "192.168.1.11",
    });
    expect(loginResult.user.email).toBe("demo@portal.io");
    expect(loginResult.user.loginCount).toBeGreaterThanOrEqual(1);
    expect(loginResult.user.lastLoginAt).not.toBeNull();
    expect(loginResult.user.profileCompleteness).toBeGreaterThan(0);

    // 3. 凭有效 Token 鉴权并读取当前账户资料
    const authedUser = await getAuthenticatedUser(loginResult.token);
    expect(authedUser?.id).toBe(loginResult.user.id);

    const fetchedProfile = await getCurrentAccount(authedUser!.id);
    expect(fetchedProfile.id).toBe(loginResult.user.id);
    expect(fetchedProfile.email).toBe("demo@portal.io");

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

    // 模拟路由层使用新 sessionVersion 为当前设备 B 重签会话令牌
    const refreshedDeviceB = await signSessionToken({
      userId,
      sessionVersion: changed.sessionVersion,
    });

    // 旧设备 A 与改密前旧令牌 B 均立即失效（返回 null -> 401）
    await expect(getAuthenticatedUser(deviceA.token)).resolves.toBeNull();
    await expect(getAuthenticatedUser(deviceB.token)).resolves.toBeNull();

    // 当前设备 B 重签后的新令牌保持有效在线
    const authedB = await getAuthenticatedUser(refreshedDeviceB.token);
    expect(authedB?.id).toBe(userId);
    expect(authedB?.sessionVersion).toBe(2);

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

    // 2. 同源 Origin 与代理 X-Forwarded-Host 放行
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
    ).toBe(true);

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

    const scriptPath = path.resolve(process.cwd(), "scripts/init-project.mjs");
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
