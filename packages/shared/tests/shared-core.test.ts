import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { v7 as uuidv7 } from "uuid";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ADMIN_AUTH_COOKIE_NAME,
  buildClearedCookieOptions,
  buildCookieOptions,
  buildSessionCookieOptions,
  getAdminAuthCookieName,
  parseExpiresInSeconds,
  PORTAL_JWT_AUDIENCE,
  resolveEdgeRequestId,
  signJwtToken,
  signSessionToken,
  verifyJwtToken,
  verifySessionToken,
} from "../src/auth/jwt";
import {
  getPasswordSemaphoreStats,
  hashPassword,
  MAX_PASSWORD_QUEUE_LENGTH,
  verifyDummyPassword,
  verifyPassword,
} from "../src/auth/password";
import {
  acquireLock,
  buildAdminCacheKey,
  buildAdminRevokedTokenKey,
  buildAdminSessionTouchKey,
  buildPortalProfileCacheKey,
  buildPortalRevokedTokenKey,
  cacheClient,
  checkAdminLoginRateLimit,
  checkChangePasswordRateLimit,
  checkLoginRateLimit,
  checkRegisterRateLimit,
  checkResetPasswordRateLimit,
  clearMemoryCache,
  closeCache,
  consumeMemorySlidingWindow,
  extractClientIp,
  getMemoryCacheSize,
  getMemorySecurityCacheSize,
  getRedisInstance,
  isSecurityCriticalCacheKey,
  MAX_MEMORY_CACHE_KEYS,
  MAX_MEMORY_SECURITY_CACHE_KEYS,
  mutateSecurityCacheSync,
  releaseLock,
  setMemoryCacheMaxKeysForTest,
} from "../src/cache";
import {
  getServerEnv,
  inspectAllowedOrigins,
  resetServerEnvCache,
  runProductionPreflight,
} from "../src/config";
import type { CreateAppNextConfigOptions } from "../src/config/next-config";
import { escapeLikePattern, isUniqueConstraintError } from "../src/db";
import {
  ApiBoundaryError,
  DEFAULT_MAX_JSON_BODY_BYTES,
  parseJsonBody,
  readCookieFromRequest,
  REDACTED_PLACEHOLDER,
  redactSensitiveData,
  resolveRequestLocale,
  verifyCsrfOrigin,
} from "../src/http";
import { createAuthSyncChannel } from "../src/utils";
import { LocalizedDateTime } from "../src/ui";
import {
  adminCreateAccountSchema,
  adminUserListQuerySchema,
  auditLogQuerySchema,
  getAdminAuditActionLabel,
  getAdminRoleLabel,
  isAllowedRegistrationEmail,
  MAX_ADMIN_QUERY_OFFSET,
  sanitizeRedirectPath,
} from "../src/validations";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const requireCjs = createRequire(import.meta.url);
const nextConfigFactory = requireCjs("../src/config/next-config.cjs") as {
  createAppNextConfig: (
    options: CreateAppNextConfigOptions
  ) => {
    output?: string;
    outputFileTracingRoot?: string;
    transpilePackages?: string[];
    serverExternalPackages?: string[];
    poweredByHeader?: boolean;
    headers?: () => Promise<
      Array<{ source: string; headers: Array<{ key: string; value: string }> }>
    >;
  };
  findWorkspaceRootSync: (startDir: string) => string;
};

process.env.REDIS_URL = "memory";
process.env.JWT_SECRET = "vitest-shared-portal-jwt-secret-key-at-least-32-b";
process.env.ADMIN_JWT_SECRET =
  "vitest-shared-admin-jwt-secret-key-at-least-32-by";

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

afterEach(() => {
  setMemoryCacheMaxKeysForTest(null);
  clearMemoryCache();
  resetServerEnvCache();
});

afterAll(async () => {
  await closeCache();
});

describe("@account-system/shared 双桶 LRU 内存缓存与原子锁原语", () => {
  it("打满 Tier 2 常规/限流桶绝不应驱逐 Tier 1 安全关键桶中的黑名单、OTP 与锁键", async () => {
    expect(MAX_MEMORY_CACHE_KEYS).toBe(20_000);
    expect(MAX_MEMORY_SECURITY_CACHE_KEYS).toBe(50_000);

    const securityKeys = [
      buildPortalRevokedTokenKey("jti-1"),
      buildAdminRevokedTokenKey("admin-jti-1"),
      "acct:otp:code:register:hash1",
      "acct:otp:cd:register:hash1",
      "acct:lock:job-1",
      buildAdminCacheKey("lock", "cleanup"),
    ];

    for (const key of securityKeys) {
      expect(isSecurityCriticalCacheKey(key)).toBe(true);
      await cacheClient.set(key, "sec-val", 300);
    }
    expect(getMemorySecurityCacheSize()).toBe(securityKeys.length);

    // 压低 Tier 2 上限并洪泛写入 30 个限流/常规键
    setMemoryCacheMaxKeysForTest(5);
    for (let i = 1; i <= 30; i += 1) {
      await cacheClient.set(`acct:rl:ip:10.0.0.${i}`, String(i), 60);
    }

    expect(getMemoryCacheSize()).toBe(5);
    expect(getMemorySecurityCacheSize()).toBe(securityKeys.length);

    for (const key of securityKeys) {
      await expect(cacheClient.get(key)).resolves.toBe("sec-val");
      await expect(cacheClient.exists(key)).resolves.toBe(true);
    }
  });

  it("Tier 2 应遵循真 LRU 访问序淘汰最久未使用键而非朴素 FIFO", async () => {
    setMemoryCacheMaxKeysForTest(3);
    await cacheClient.set("acct:profile:u1", "v1", 60);
    await cacheClient.set("acct:profile:u2", "v2", 60);
    await cacheClient.set("acct:profile:u3", "v3", 60);

    // 读取 u1 刷新其 LRU 活跃序后，写入 u4 应淘汰 u2 而保留 u1
    await expect(cacheClient.get("acct:profile:u1")).resolves.toBe("v1");
    await cacheClient.set("acct:profile:u4", "v4", 60);

    expect(getMemoryCacheSize()).toBe(3);
    await expect(cacheClient.get("acct:profile:u1")).resolves.toBe("v1");
    await expect(cacheClient.get("acct:profile:u2")).resolves.toBeNull();
    await expect(cacheClient.get("acct:profile:u3")).resolves.toBe("v3");
    await expect(cacheClient.get("acct:profile:u4")).resolves.toBe("v4");
  });

  it("setNx、delIfEquals、acquireLock、releaseLock 与 mutateSecurityCacheSync 应保持严格原子性", async () => {
    const cdKey = "acct:otp:cd:register:abc";
    await expect(cacheClient.setNx(cdKey, "challenge-1", 60)).resolves.toBe(
      true
    );
    await expect(cacheClient.setNx(cdKey, "challenge-2", 60)).resolves.toBe(
      false
    );
    await expect(cacheClient.delIfEquals(cdKey, "wrong-id")).resolves.toBe(
      false
    );
    await expect(cacheClient.get(cdKey)).resolves.toBe("challenge-1");
    await expect(cacheClient.delIfEquals(cdKey, "challenge-1")).resolves.toBe(
      true
    );
    await expect(cacheClient.get(cdKey)).resolves.toBeNull();

    // 并发抢锁：恰好 1 个成功，且错误 token 无法误删锁
    const lockKey = buildAdminCacheKey("lock", "cleanup");
    const [tokenA, tokenB] = await Promise.all([
      acquireLock(lockKey, 60),
      acquireLock(lockKey, 60),
    ]);
    const winner = tokenA ?? tokenB;
    expect(Boolean(tokenA) !== Boolean(tokenB)).toBe(true);
    expect(winner).toBeTruthy();

    await expect(releaseLock(lockKey, "forged-token")).resolves.toBe(false);
    await expect(acquireLock(lockKey, 60)).resolves.toBeNull();
    await expect(releaseLock(lockKey, winner!)).resolves.toBe(true);

    const reacquired = await acquireLock(lockKey, 60);
    expect(reacquired).toBeTruthy();
    await expect(releaseLock(lockKey, reacquired!)).resolves.toBe(true);

    // 同步安全桶 CAS 原语：保留原剩余 TTL 并原子消费
    const otpKey = "acct:otp:code:register:sync-test";
    await cacheClient.set(otpKey, JSON.stringify({ attempts: 0 }), 120);
    const updated = mutateSecurityCacheSync(otpKey, (current) => {
      expect(current).not.toBeNull();
      expect(current!.remainingTtlMs).toBeGreaterThan(100_000);
      return {
        action: {
          op: "set",
          value: JSON.stringify({ attempts: 1 }),
          ttlMs: current!.remainingTtlMs,
        },
        result: "incremented",
      };
    });
    expect(updated).toBe("incremented");
    await expect(cacheClient.get(otpKey)).resolves.toBe(
      JSON.stringify({ attempts: 1 })
    );

    const consumed = mutateSecurityCacheSync(otpKey, () => ({
      action: { op: "delete" },
      result: "consumed",
    }));
    expect(consumed).toBe("consumed");
    await expect(cacheClient.get(otpKey)).resolves.toBeNull();
  });
});

describe("@account-system/shared 滑动窗口限流与 extractClientIp", () => {
  it("双窗口加权滑动窗口应拦截边界 2× 突发且超限不虚增计数", () => {
    const baseKey = "acct:rl:sliding:test";
    const windowSeconds = 60;
    const windowMs = windowSeconds * 1_000;
    const limit = 5;
    // 对齐至某一完整窗口末段（距窗口边界仅剩 1 秒）
    const bucketStart = Math.floor(Date.now() / windowMs) * windowMs;
    const nearBoundaryEnd = bucketStart + windowMs - 1_000;

    // 1. 当前窗口末段放行 5 次，第 6 次拦截
    for (let i = 0; i < limit; i += 1) {
      expect(
        consumeMemorySlidingWindow(baseKey, limit, windowSeconds, nearBoundaryEnd)
          .allowed
      ).toBe(true);
    }
    const blockedInSameBucket = consumeMemorySlidingWindow(
      baseKey,
      limit,
      windowSeconds,
      nearBoundaryEnd + 200
    );
    expect(blockedInSameBucket.allowed).toBe(false);
    expect(blockedInSameBucket.retryAfterSeconds).toBe(1);

    // 2. 跨入下一槽 0.5s：前槽权重 59.5/60 => 加权估算 4.958 < 5 允许 1 次，第 2 次立刻拦截（根除固定窗口 2× = 10 次突发）
    const nextBucketEarly = bucketStart + windowMs + 500;
    expect(
      consumeMemorySlidingWindow(baseKey, limit, windowSeconds, nextBucketEarly)
        .allowed
    ).toBe(true);

    // 连续发送 30 次超限请求，不得虚增当前槽计数
    for (let i = 0; i < 30; i += 1) {
      const blocked = consumeMemorySlidingWindow(
        baseKey,
        limit,
        windowSeconds,
        nextBucketEarly
      );
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(windowSeconds);
    }

    // 3. 推进至 elapsed = 12.5s（权重 47.5/60，1 + 5*47.5/60 = 4.958 < 5），因未虚增计数应立即恢复放行
    const recoveredTime = bucketStart + windowMs + 12_500;
    expect(
      consumeMemorySlidingWindow(baseKey, limit, windowSeconds, recoveredTime)
        .allowed
    ).toBe(true);
  });

  it("既有与新增便捷双维度限流函数（注册/改密/登录/重置/后台登录）均应正常工作", async () => {
    const email = "rl-check@example.com";
    for (let i = 0; i < 5; i += 1) {
      expect(
        (await checkLoginRateLimit({ ip: "10.1.0.1", email })).allowed
      ).toBe(true);
    }
    const loginBlocked = await checkLoginRateLimit({ ip: "10.1.0.1", email });
    expect(loginBlocked.allowed).toBe(false);
    expect(loginBlocked.blockedBy).toBe("email");

    expect(
      (await checkResetPasswordRateLimit({ ip: "10.1.0.2", email })).allowed
    ).toBe(true);
    expect(
      (await checkAdminLoginRateLimit({ ip: "10.1.0.3", email })).allowed
    ).toBe(true);

    // 新增：注册限流（邮箱 10/300s）
    const regEmail = "reg-limit@example.com";
    for (let i = 0; i < 10; i += 1) {
      expect(
        (await checkRegisterRateLimit({ ip: "10.2.0.1", email: regEmail }))
          .allowed
      ).toBe(true);
    }
    const regBlocked = await checkRegisterRateLimit({
      ip: "10.2.0.1",
      email: regEmail,
    });
    expect(regBlocked.allowed).toBe(false);
    expect(regBlocked.blockedBy).toBe("email");

    // 新增：自主改密限流（主体 5/300s）
    const subjectId = uuidv7();
    for (let i = 0; i < 5; i += 1) {
      expect(
        (
          await checkChangePasswordRateLimit({
            ip: "10.3.0.1",
            subjectId,
          })
        ).allowed
      ).toBe(true);
    }
    const cpBlocked = await checkChangePasswordRateLimit({
      ip: "10.3.0.1",
      subjectId,
    });
    expect(cpBlocked.allowed).toBe(false);
    expect(cpBlocked.blockedBy).toBe("subject");
  });

  it("Redis 异常时登录与改密限流应降级至进程内滑动窗口并持续拦截超限请求", async () => {
    const prevRedisUrl = process.env.REDIS_URL;
    await closeCache();
    clearMemoryCache();
    process.env.REDIS_URL = "redis://127.0.0.1:6399";
    const redisClient = getRedisInstance();
    expect(redisClient).not.toBeNull();

    const connectSpy = vi
      .spyOn(redisClient!, "connect")
      .mockRejectedValue(new Error("Redis unavailable"));
    const evalSpy = vi
      .spyOn(redisClient!, "eval")
      .mockRejectedValue(new Error("Redis unavailable"));

    try {
      const degradeEmail = "degrade-login@example.com";
      for (let i = 0; i < 5; i += 1) {
        expect(
          (await checkLoginRateLimit({ ip: "10.4.0.1", email: degradeEmail }))
            .allowed
        ).toBe(true);
      }
      const loginBlocked = await checkLoginRateLimit({
        ip: "10.4.0.1",
        email: degradeEmail,
      });
      expect(loginBlocked.allowed).toBe(false);
      expect(loginBlocked.blockedBy).toBe("email");

      const degradeSubject = uuidv7();
      for (let i = 0; i < 5; i += 1) {
        expect(
          (
            await checkChangePasswordRateLimit({
              ip: "10.4.0.2",
              subjectId: degradeSubject,
            })
          ).allowed
        ).toBe(true);
      }
      const pwdBlocked = await checkChangePasswordRateLimit({
        ip: "10.4.0.2",
        subjectId: degradeSubject,
      });
      expect(pwdBlocked.allowed).toBe(false);
      expect(pwdBlocked.blockedBy).toBe("subject");
    } finally {
      connectSpy.mockRestore();
      evalSpy.mockRestore();
      if (prevRedisUrl === undefined) {
        delete process.env.REDIS_URL;
      } else {
        process.env.REDIS_URL = prevRedisUrl;
      }
      await closeCache();
      clearMemoryCache();
    }
  });

  it("extractClientIp 应严格受 TRUST_PROXY 门控并拦截非法或超长脏头", () => {
    const spoofedReq = new Request("http://localhost:3000/api/auth/login", {
      headers: {
        "x-forwarded-for": "203.0.113.10, 10.0.0.1",
        "x-real-ip": "198.51.100.2",
      },
    });

    withEnvOverrides({ TRUST_PROXY: "false" }, () => {
      expect(extractClientIp(spoofedReq)).toBe("127.0.0.1");
    });

    withEnvOverrides({ TRUST_PROXY: "true" }, () => {
      expect(extractClientIp(spoofedReq)).toBe("203.0.113.10");

      // IPv6 与带端口代理格式
      expect(
        extractClientIp(
          new Request("http://localhost:3000/api/auth/login", {
            headers: { "x-forwarded-for": "[2001:db8::1]:44321" },
          })
        )
      ).toBe("2001:db8::1");
      expect(
        extractClientIp(
          new Request("http://localhost:3000/api/auth/login", {
            headers: { "x-real-ip": "203.0.113.20:54321" },
          })
        )
      ).toBe("203.0.113.20");

      // 非法格式、超长 64+ 字符或含空白脏头过滤回落
      expect(
        extractClientIp(
          new Request("http://localhost:3000/api/auth/login", {
            headers: {
              "x-forwarded-for": `${"1".repeat(80)}, 203.0.113.9`,
              "x-real-ip": "not an ip address",
            },
          })
        )
      ).toBe("127.0.0.1");

      // x-forwarded-for 首段脏时回退合法 x-real-ip
      expect(
        extractClientIp(
          new Request("http://localhost:3000/api/auth/login", {
            headers: {
              "x-forwarded-for": "bad:key:injection",
              "x-real-ip": "198.51.100.7",
            },
          })
        )
      ).toBe("198.51.100.7");
    });
  });
});

describe("@account-system/shared HTTP 边界（CSRF 全方案、parseJsonBody 与 Cookie 读取）", () => {
  it("verifyCsrfOrigin 应执行完整 scheme+host+port 比对、默认端口归一化与 Sec-Fetch-Site 检查", () => {
    // 1. 同方案同源及默认端口归一化放行
    expect(
      verifyCsrfOrigin(
        new Request("https://app.example.com/api/account", {
          method: "POST",
          headers: {
            host: "app.example.com:443",
            origin: "https://app.example.com",
          },
        })
      ).ok
    ).toBe(true);
    expect(
      verifyCsrfOrigin(
        new Request("http://app.example.com/api/account", {
          method: "POST",
          headers: {
            host: "app.example.com:80",
            origin: "http://app.example.com",
          },
        })
      ).ok
    ).toBe(true);

    // 2. 跨方案（https 站点收到 http Origin）必须拒绝
    expect(
      verifyCsrfOrigin(
        new Request("https://app.example.com/api/account", {
          method: "POST",
          headers: {
            host: "app.example.com",
            origin: "http://app.example.com",
          },
        })
      ).ok
    ).toBe(false);

    // 3. 显式 Host 存在时不得将内网 request.url 回环地址混入允许集合
    expect(
      verifyCsrfOrigin(
        new Request("http://127.0.0.1:3000/api/account", {
          method: "POST",
          headers: {
            host: "app.example.com",
            origin: "http://127.0.0.1:3000",
          },
        })
      ).ok
    ).toBe(false);

    // 4. 无 Origin 头但 Sec-Fetch-Site: cross-site 拒绝；Referer 来源兜底校验；无 Origin/Referer 服务端直调放行
    expect(
      verifyCsrfOrigin(
        new Request("https://app.example.com/api/account", {
          method: "POST",
          headers: { "sec-fetch-site": "cross-site" },
        })
      ).ok
    ).toBe(false);
    expect(
      verifyCsrfOrigin(
        new Request("https://app.example.com/api/account", {
          method: "POST",
          headers: {
            host: "app.example.com",
            referer: "https://evil.example.com/phish",
          },
        })
      ).ok
    ).toBe(false);
    expect(
      verifyCsrfOrigin(
        new Request("https://app.example.com/api/account", {
          method: "POST",
          headers: {
            host: "app.example.com",
            referer: "not-a-valid-url",
          },
        })
      ).ok
    ).toBe(false);
    expect(
      verifyCsrfOrigin(
        new Request("https://app.example.com/api/account", {
          method: "POST",
          headers: {
            host: "app.example.com",
            referer: "https://app.example.com/dashboard/security",
          },
        })
      ).ok
    ).toBe(true);
    expect(
      verifyCsrfOrigin(
        new Request("https://app.example.com/api/account", { method: "POST" })
      ).ok
    ).toBe(true);

    // 5. TRUST_PROXY 门控 x-forwarded-proto 与 x-forwarded-host
    const proxiedReq = new Request("http://127.0.0.1:3000/api/account", {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "portal.acme.com:443",
        origin: "https://portal.acme.com",
      },
    });
    withEnvOverrides({ TRUST_PROXY: "false" }, () => {
      expect(verifyCsrfOrigin(proxiedReq).ok).toBe(false);
    });
    withEnvOverrides({ TRUST_PROXY: "true" }, () => {
      expect(verifyCsrfOrigin(proxiedReq).ok).toBe(true);
      // TRUST_PROXY=true 但方案不匹配仍拦截
      expect(
        verifyCsrfOrigin(
          new Request("http://127.0.0.1:3000/api/account", {
            method: "POST",
            headers: {
              "x-forwarded-proto": "https",
              "x-forwarded-host": "portal.acme.com",
              origin: "http://portal.acme.com",
            },
          })
        ).ok
      ).toBe(false);
    });

    // 6. ALLOWED_ORIGINS 去重并精准放行
    withEnvOverrides(
      {
        ALLOWED_ORIGINS:
          "https://partner.acme.com/, https://partner.acme.com, invalid-origin, ftp://bad.example",
      },
      () => {
        const env = getServerEnv();
        expect(env.ALLOWED_ORIGINS).toEqual(["https://partner.acme.com"]);
        expect(
          inspectAllowedOrigins(process.env.ALLOWED_ORIGINS).invalid
        ).toEqual(["invalid-origin", "ftp://bad.example"]);
        expect(
          verifyCsrfOrigin(
            new Request("http://localhost:3000/api/account", {
              method: "POST",
              headers: {
                host: "localhost:3000",
                origin: "https://partner.acme.com",
              },
            })
          ).ok
        ).toBe(true);
      }
    );
  });

  it("parseJsonBody 应校验分块超限 cancel()、跨块多字节 UTF-8、畸形 UTF-8、非数字 Content-Length 与 allowEmpty", async () => {
    expect(DEFAULT_MAX_JSON_BODY_BYTES).toBe(16 * 1024);

    // 1. 分块流超 16KB 提前 cancel() 底层流
    let cancelled = false;
    let pulledChunks = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulledChunks += 1;
        controller.enqueue(new Uint8Array(6 * 1024).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const oversizedReq = new Request("http://localhost:3000/api/test", {
      method: "POST",
      body: oversizedStream,
      duplex: "half",
    } as RequestInit);

    await expect(parseJsonBody(oversizedReq)).rejects.toMatchObject({
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
    expect(cancelled).toBe(true);
    expect(pulledChunks).toBeLessThanOrEqual(4);

    // 2. 合法多字节 UTF-8（中文 + Emoji）跨 chunk 切分无损解析
    const fullBytes = new TextEncoder().encode(
      JSON.stringify({ name: "中文测试🚀账户系统" })
    );
    const splitPoint = fullBytes.indexOf(0xe4) + 1; // 故意在中文 3 字节中间切断
    const chunkedUtf8Stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(fullBytes.slice(0, splitPoint));
        controller.enqueue(fullBytes.slice(splitPoint));
        controller.close();
      },
    });
    const utf8Req = new Request("http://localhost:3000/api/test", {
      method: "POST",
      body: chunkedUtf8Stream,
      duplex: "half",
    } as RequestInit);
    await expect(parseJsonBody<{ name: string }>(utf8Req)).resolves.toEqual({
      name: "中文测试🚀账户系统",
    });

    // 3. 畸形 UTF-8 字节流抛出 400 INVALID_JSON 且自动 cancel 底层流
    let invalidUtf8Cancelled = false;
    const badUtf8Stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0x7b, 0xff, 0xfe]));
      },
      cancel() {
        invalidUtf8Cancelled = true;
      },
    });
    const badUtf8Req = new Request("http://localhost:3000/api/test", {
      method: "POST",
      body: badUtf8Stream,
      duplex: "half",
    } as RequestInit);
    await expect(parseJsonBody(badUtf8Req)).rejects.toMatchObject({
      status: 400,
      code: "INVALID_JSON",
    });
    expect(invalidUtf8Cancelled).toBe(true);

    // 4. 非严格数字 Content-Length 拒绝 400
    const badClReq = new Request("http://localhost:3000/api/test", {
      method: "POST",
      headers: { "content-length": "12abc" },
      body: "{}",
    });
    await expect(parseJsonBody(badClReq)).rejects.toBeInstanceOf(
      ApiBoundaryError
    );
    await expect(parseJsonBody(badClReq)).rejects.toMatchObject({
      status: 400,
      code: "INVALID_JSON",
    });

    // 4.5 非 Uint8Array 异常流块拒绝 400 并取消底层流，防止 totalBytes NaN 绕过上限
    let nonUint8Cancelled = false;
    const mockWeirdReq = {
      headers: new Headers(),
      body: {
        getReader() {
          let readOnce = false;
          return {
            async read() {
              if (readOnce) return { done: true, value: undefined };
              readOnce = true;
              return { done: false, value: "not-a-uint8array" as unknown as Uint8Array };
            },
            async cancel() {
              nonUint8Cancelled = true;
            },
            releaseLock() {},
          };
        },
      },
    } as unknown as Request;
    await expect(parseJsonBody(mockWeirdReq)).rejects.toMatchObject({
      status: 400,
      code: "INVALID_JSON",
    });
    expect(nonUint8Cancelled).toBe(true);

    // 5. allowEmpty 选项行为
    const schema = z.object({ limit: z.number().default(20) });
    const emptyReq1 = new Request("http://localhost:3000/api/test", {
      method: "POST",
    });
    await expect(
      parseJsonBody(emptyReq1, schema, { allowEmpty: true })
    ).resolves.toEqual({ limit: 20 });

    const emptyReq2 = new Request("http://localhost:3000/api/test", {
      method: "POST",
    });
    await expect(parseJsonBody(emptyReq2, schema)).rejects.toMatchObject({
      status: 400,
      code: "INVALID_JSON",
    });
  });

  it("readCookieFromRequest 与 resolveRequestLocale 应兼容标准 Request 与 NextRequest", () => {
    const stdReq = new Request("http://localhost:3000/api/me", {
      headers: {
        cookie: "other=1; portal_session=tok%2B123; admin_locale=en",
      },
    });
    expect(readCookieFromRequest(stdReq, "portal_session")).toBe("tok+123");
    expect(readCookieFromRequest(stdReq, "missing")).toBeUndefined();
    expect(resolveRequestLocale(stdReq, "admin_locale")).toBe("en");

    const nextReq = new NextRequest("http://localhost:3000/api/me", {
      headers: { cookie: "admin_session=adm-token-9" },
    });
    expect(readCookieFromRequest(nextReq, "admin_session")).toBe("adm-token-9");
  });
});

describe("@account-system/shared JWT 双向受众隔离、Cookie 安全门控与 Edge Request-Id", () => {
  it("signSessionToken 应签发 aud='portal'，verifySessionToken 拦截 aud='admin' 及缺失 aud 的非标准令牌", async () => {
    const userId = uuidv7();
    const portalSigned = await signSessionToken({
      userId,
      sessionVersion: 2,
    });

    const rawPortal = await verifyJwtToken(portalSigned.token, {
      secretEnvKey: "JWT_SECRET",
    });
    expect(rawPortal?.aud).toBe(PORTAL_JWT_AUDIENCE);

    const verifiedPortal = await verifySessionToken(portalSigned.token);
    expect(verifiedPortal?.sub).toBe(userId);
    expect(verifiedPortal?.ver).toBe(2);

    // 即使误将管理员 JWT 使用与门户相同的 JWT_SECRET 签发，verifySessionToken 也必须拒绝 aud="admin"
    const crossAudAdminToken = await signJwtToken({
      subject: uuidv7(),
      sessionVersion: 1,
      secretEnvKey: "JWT_SECRET",
      audience: "admin",
      role: "super_admin",
    });
    await expect(
      verifySessionToken(crossAudAdminToken.token)
    ).resolves.toBeNull();

    // 严格强制 aud="portal"：缺失 aud 声明的历史或非法令牌必须拒绝
    const noAudToken = await signJwtToken({
      subject: userId,
      sessionVersion: 1,
      secretEnvKey: "JWT_SECRET",
    });
    const verifiedNoAud = await verifySessionToken(noAudToken.token);
    expect(verifiedNoAud).toBeNull();

    // 后台独立密钥与受众隔离
    const adminSigned = await signJwtToken({
      subject: uuidv7(),
      sessionVersion: 1,
      secretEnvKey: "ADMIN_JWT_SECRET",
      audience: "admin",
      role: "super_admin",
      expiresInEnvKey: "ADMIN_JWT_EXPIRES_IN",
      defaultExpiresIn: "12h",
    });
    expect(adminSigned.expiresInSeconds).toBe(43_200);
    expect(ADMIN_AUTH_COOKIE_NAME).toBe("admin_session");
    expect(getAdminAuthCookieName()).toBe("admin_session");
    expect(buildClearedCookieOptions().maxAge).toBe(0);
  });

  it("parseExpiresInSeconds、生产弱密钥拦截、TRUST_PROXY Cookie Secure 与 resolveEdgeRequestId 应准确生效", async () => {
    // 1. parseExpiresInSeconds 空串与非法值回退
    expect(parseExpiresInSeconds("", "12h")).toBe(43_200);
    expect(parseExpiresInSeconds("   ", "30m")).toBe(1_800);
    expect(parseExpiresInSeconds("invalid", "7d")).toBe(7 * 86_400);
    expect(parseExpiresInSeconds("90s", "12h")).toBe(90);

    // 2. 生产环境弱密钥/占位密钥必须拦截
    await withEnvOverrides(
      {
        NODE_ENV: "production",
        JWT_SECRET: "replace-with-super-secret-placeholder-key-12345",
      },
      async () => {
        await expect(
          signSessionToken({ userId: uuidv7(), sessionVersion: 1 })
        ).rejects.toThrow(/弱密钥|占位/);
      }
    );
    await withEnvOverrides(
      { NODE_ENV: "production", JWT_SECRET: "short-key" },
      async () => {
        await expect(
          signSessionToken({ userId: uuidv7(), sessionVersion: 1 })
        ).rejects.toThrow(/32 字节/);
      }
    );

    // 3. 生产态 TRUST_PROXY 门控 x-forwarded-proto 与 COOKIE_SECURE 显式覆写
    const proxiedHttpReq = new Request("http://127.0.0.1:3000/api/auth/login", {
      headers: { "x-forwarded-proto": "https" },
    });
    withEnvOverrides(
      {
        NODE_ENV: "production",
        TRUST_PROXY: "false",
        COOKIE_SECURE: undefined,
      },
      () => {
        expect(buildSessionCookieOptions(3600, proxiedHttpReq).secure).toBe(
          false
        );
      }
    );
    withEnvOverrides(
      {
        NODE_ENV: "production",
        TRUST_PROXY: "true",
        COOKIE_SECURE: undefined,
      },
      () => {
        expect(buildSessionCookieOptions(3600, proxiedHttpReq).secure).toBe(
          true
        );
      }
    );
    withEnvOverrides(
      { NODE_ENV: "development", COOKIE_SECURE: "true" },
      () => {
        expect(buildCookieOptions({ request: proxiedHttpReq }).secure).toBe(
          true
        );
      }
    );
    withEnvOverrides(
      { NODE_ENV: "production", COOKIE_SECURE: "false" },
      () => {
        expect(
          buildCookieOptions({
            request: new Request("https://app.example.com/api/auth/login"),
          }).secure
        ).toBe(false);
      }
    );

    // 4. resolveEdgeRequestId 合法透传与非法回退
    expect(
      resolveEdgeRequestId(
        new Request("http://localhost:3000/dashboard", {
          headers: { "x-request-id": "trace_abc.123-xyz" },
        })
      )
    ).toBe("trace_abc.123-xyz");
    const generated = resolveEdgeRequestId(
      new Request("http://localhost:3000/dashboard", {
        headers: { "x-request-id": "bad id with spaces; DROP TABLE" },
      })
    );
    expect(generated).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });
});

describe("@account-system/shared 校验策略、工具函数、预检与配置工厂", () => {
  it("email-policy 应支持 EXTRA_ALLOWED_EMAIL_DOMAINS='*' 通配与浏览器端放行分支", () => {
    withEnvOverrides(
      {
        EXTRA_ALLOWED_EMAIL_DOMAINS: undefined,
        NEXT_PUBLIC_EXTRA_ALLOWED_EMAIL_DOMAINS: undefined,
      },
      () => {
        expect(isAllowedRegistrationEmail("alice@gmail.com")).toBe(true);
        expect(isAllowedRegistrationEmail("alice@corp.internal")).toBe(false);
      }
    );

    withEnvOverrides({ EXTRA_ALLOWED_EMAIL_DOMAINS: "*" }, () => {
      expect(isAllowedRegistrationEmail("alice@corp.internal")).toBe(true);
      expect(isAllowedRegistrationEmail("invalid-email-no-domain")).toBe(false);
    });

    // 模拟浏览器环境：未配置 NEXT_PUBLIC_EXTRA_ALLOWED_EMAIL_DOMAINS 时放行由服务端统一裁决
    const prevWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = {};
      withEnvOverrides(
        { NEXT_PUBLIC_EXTRA_ALLOWED_EMAIL_DOMAINS: undefined },
        () => {
          expect(isAllowedRegistrationEmail("user@company.local")).toBe(true);
        }
      );
      withEnvOverrides(
        { NEXT_PUBLIC_EXTRA_ALLOWED_EMAIL_DOMAINS: "company.local" },
        () => {
          expect(isAllowedRegistrationEmail("user@company.local")).toBe(true);
          expect(isAllowedRegistrationEmail("user@blocked.local")).toBe(false);
        }
      );
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });

  it("redirect 应拦截编码绕过（/%6cogin），auditLogQuerySchema 应限制最大 offset", () => {
    expect(sanitizeRedirectPath("/%6cogin")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/%6cogin/callback")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/%61pi/auth/login")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/dashboard/%2e%2e/login")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/admin-login", "/", ["/admin-login"])).toBe(
      "/"
    );
    expect(sanitizeRedirectPath("/users?page=2", "/", ["/admin-login"])).toBe(
      "/users?page=2"
    );

    expect(auditLogQuerySchema.safeParse({ offset: MAX_ADMIN_QUERY_OFFSET }).success).toBe(
      true
    );
    expect(
      auditLogQuerySchema.safeParse({ offset: MAX_ADMIN_QUERY_OFFSET + 1 })
        .success
    ).toBe(false);

    expect(getAdminRoleLabel("super_admin")).toBe("超级管理员");
    expect(getAdminAuditActionLabel("user_status_updated")).toBe("调整用户状态");
    expect(adminUserListQuerySchema.parse({}).offset).toBe(0);
    expect(
      adminCreateAccountSchema.safeParse({
        email: "auditor@portal.io",
        displayName: "安全审计员",
        password: "AuditorPass123!",
        role: "auditor",
      }).success
    ).toBe(true);
  });

  it("createAuthSyncChannel 应对纯中文命名空间生成确定性 FNV-1a 防撞名频道", () => {
    const chA1 = createAuthSyncChannel("星辰账户系统", "portal");
    const chA2 = createAuthSyncChannel("星辰账户系统", "portal");
    const chB = createAuthSyncChannel("蓝鲸内部平台", "portal");

    expect(chA1.channelName).toBe(chA2.channelName);
    expect(chA1.channelName).toMatch(/^portal-[a-z0-9]+:auth-sync$/);
    expect(chA1.channelName).not.toBe(chB.channelName);
  });

  it("preflight 应覆盖 Cookie 冲突、非法配置、数据库协议、SMTP 占位词与非法 ALLOWED_ORIGINS 告警", () => {
    const strongUser =
      "9f8e7d6c5b4a39281726354453627180a1b2c3d4e5f60718293a4b5c6d7e8f90";
    const strongAdmin =
      "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809";

    const conflictReport = runProductionPreflight({
      NODE_ENV: "production",
      JWT_SECRET: strongUser,
      ADMIN_JWT_SECRET: strongAdmin,
      DATABASE_URL: "mysql://user:pass@db:3306/app",
      REDIS_URL: "redis://redis:6379",
      SESSION_COOKIE_NAME: "shared_cookie",
      ADMIN_SESSION_COOKIE_NAME: "shared_cookie",
      DB_POOL_MAX: "9999",
      SMTP_PASS: "replace-with-smtp-pass",
      ALLOWED_ORIGINS: "https://ok.example, not-a-url",
    });

    expect(conflictReport.ok).toBe(false);
    const errorCodes = conflictReport.errors.map((e) => e.code);
    const warningCodes = conflictReport.warnings.map((w) => w.code);

    expect(errorCodes).toContain("SESSION_COOKIE_NAME_CONFLICT");
    expect(errorCodes).toContain("SERVER_ENV_INVALID");
    expect(errorCodes).toContain("DATABASE_URL_INVALID");
    expect(warningCodes).toContain("SMTP_PASS_PLACEHOLDER");
    expect(warningCodes).toContain("ALLOWED_ORIGINS_INVALID");

    // 合规双密钥无报错无告警
    const healthy = runProductionPreflight(
      {
        NODE_ENV: "production",
        JWT_SECRET: strongUser,
        ADMIN_JWT_SECRET: strongAdmin,
        DATABASE_URL: "postgresql://portal:strong_pass@db:5432/account_portal",
        REDIS_URL: "redis://redis:6379",
        APP_DEMO_MODE: "false",
        ADMIN_DEMO_MODE: "false",
        TRUST_PROXY: "true",
        ALLOWED_ORIGINS: "https://app.example.com",
      },
      { requireAdminSecret: true }
    );
    expect(healthy.ok).toBe(true);
    expect(healthy.errors).toHaveLength(0);
    expect(healthy.warnings).toHaveLength(0);

    // 生产态开启 HTTPS 外链但未显式信任代理、或沿用默认超管初始口令时应发出结构化告警
    const proxyAndDefaultPassWarn = runProductionPreflight(
      {
        NODE_ENV: "production",
        JWT_SECRET: strongUser,
        ADMIN_JWT_SECRET: strongAdmin,
        DATABASE_URL: "postgresql://portal:strong_pass@db:5432/account_portal",
        REDIS_URL: "redis://redis:6379",
        APP_DEMO_MODE: "false",
        ADMIN_DEMO_MODE: "false",
        TRUST_PROXY: "false",
        APP_BASE_URL: "https://app.example.com",
        ALLOWED_ORIGINS: "https://app.example.com",
        ADMIN_INIT_PASSWORD: "AdminPass123!",
      },
      { requireAdminSecret: true }
    );
    expect(proxyAndDefaultPassWarn.ok).toBe(true);
    expect(proxyAndDefaultPassWarn.warnings.map((w) => w.code)).toContain(
      "HTTPS_WITHOUT_TRUST_PROXY"
    );
    expect(proxyAndDefaultPassWarn.warnings.map((w) => w.code)).toContain(
      "ADMIN_INIT_PASSWORD_DEFAULT"
    );
  });

  it("共享工具（日志脱敏、密码信号量、DB 辅助与 next-config 工厂）应符合契约", async () => {
    expect(buildPortalProfileCacheKey("u1")).toBe("acct:profile:u1");
    expect(buildAdminSessionTouchKey("aj1")).toBe("acct:admin:sess:touch:aj1");

    const redacted = redactSensitiveData({
      adminToken: "tok",
      temporaryPassword: "tmp",
      safeField: "ok",
    }) as Record<string, unknown>;
    expect(redacted.adminToken).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.temporaryPassword).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.safeField).toBe("ok");

    // DB 纯辅助函数
    expect(isUniqueConstraintError({ code: "23505" })).toBe(true);
    expect(isUniqueConstraintError({ cause: { code: "23505" } })).toBe(true);
    expect(isUniqueConstraintError({ code: "42P07" })).toBe(false);
    expect(escapeLikePattern("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");

    // 密码学信号量与虚拟校验
    expect(getPasswordSemaphoreStats().maxQueueLength).toBe(
      MAX_PASSWORD_QUEUE_LENGTH
    );
    const hashed = await hashPassword("StrongPass123!");
    expect(hashed).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(hashed, "StrongPass123!")).resolves.toBe(true);
    await expect(verifyDummyPassword("any-pass")).resolves.toBe(false);

    // 共享 next-config.cjs 工厂
    const fakeAppDir = path.resolve(__dirname, "../../../apps/portal");
    const prodConfig = withEnvOverrides({ NODE_ENV: "production" }, () =>
      nextConfigFactory.createAppNextConfig({
        appDir: fakeAppDir,
        extraServerExternalPackages: ["nodemailer", "@node-rs/argon2"],
        enableHsts: true,
      })
    );
    expect(prodConfig.output).toBe("standalone");
    expect(prodConfig.transpilePackages).toEqual(["@account-system/shared"]);
    expect(prodConfig.serverExternalPackages).toEqual([
      "@node-rs/argon2",
      "@electric-sql/pglite",
      "prom-client",
      "nodemailer",
    ]);
    expect(
      prodConfig.outputFileTracingRoot?.replace(/\\/g, "/")
    ).toMatch(/account-system$/i);

    const headerRules = await prodConfig.headers!();
    const headerMap = new Map(
      headerRules[0].headers.map((h) => [h.key, h.value])
    );
    expect(headerMap.get("Content-Security-Policy")).toContain(
      "object-src 'none'"
    );
    expect(headerMap.get("Content-Security-Policy")).not.toContain(
      "'unsafe-eval'"
    );
    expect(headerMap.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    expect(headerMap.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(headerMap.get("X-DNS-Prefetch-Control")).toBe("off");
    expect(headerMap.get("Strict-Transport-Security")).toContain(
      "max-age=31536000"
    );

    // 生产环境下默认开启 HSTS；显式设置 ENABLE_HSTS="false" 可关闭
    const prodDefaultHstsConfig = withEnvOverrides(
      { NODE_ENV: "production", ENABLE_HSTS: undefined },
      () =>
        nextConfigFactory.createAppNextConfig({
          appDir: fakeAppDir,
        })
    );
    const prodDefaultHeaderRows = (await prodDefaultHstsConfig.headers?.()) ?? [];
    expect(prodDefaultHeaderRows.length).toBeGreaterThan(0);
    const defaultHstsMap = new Map(
      prodDefaultHeaderRows[0].headers.map((h: { key: string; value: string }) => [
        h.key,
        h.value,
      ])
    );
    expect(defaultHstsMap.get("Strict-Transport-Security")).toContain(
      "max-age=31536000"
    );

    const prodDisabledHstsConfig = withEnvOverrides(
      { NODE_ENV: "production", ENABLE_HSTS: "false" },
      () =>
        nextConfigFactory.createAppNextConfig({
          appDir: fakeAppDir,
        })
    );
    const prodDisabledHeaderRows =
      (await prodDisabledHstsConfig.headers?.()) ?? [];
    expect(prodDisabledHeaderRows.length).toBeGreaterThan(0);
    const disabledHstsMap = new Map(
      prodDisabledHeaderRows[0].headers.map(
        (h: { key: string; value: string }) => [h.key, h.value]
      )
    );
    expect(disabledHstsMap.has("Strict-Transport-Security")).toBe(false);

    // 环境变量 DB_STATEMENT_TIMEOUT_MS 默认 15000ms，支持显式设 0 关闭以兼容 PgBouncer
    withEnvOverrides({ DB_STATEMENT_TIMEOUT_MS: undefined }, () => {
      expect(getServerEnv().DB_STATEMENT_TIMEOUT_MS).toBe(15_000);
    });
    withEnvOverrides({ DB_STATEMENT_TIMEOUT_MS: "0" }, () => {
      expect(getServerEnv().DB_STATEMENT_TIMEOUT_MS).toBe(0);
    });
    withEnvOverrides({ DB_STATEMENT_TIMEOUT_MS: "30000" }, () => {
      expect(getServerEnv().DB_STATEMENT_TIMEOUT_MS).toBe(30_000);
    });

    // 水合安全 <LocalizedDateTime /> 在 SSR 下固定输出 UTC 与语义化 <time dateTime="...">
    const ssrMarkup = renderToStaticMarkup(
      React.createElement(LocalizedDateTime, {
        value: "2026-12-03T08:30:00.000Z",
        locale: "zh",
      })
    );
    expect(ssrMarkup).toContain("<time");
    expect(ssrMarkup).toContain('dateTime="2026-12-03T08:30:00.000Z"');
    expect(ssrMarkup).toContain("08:30");

    const explicitTzMarkup = renderToStaticMarkup(
      React.createElement(LocalizedDateTime, {
        value: "2026-12-03T08:30:00.000Z",
        timeZone: "Asia/Shanghai",
        locale: "zh",
      })
    );
    expect(explicitTzMarkup).toContain("16:30");
  });
});
