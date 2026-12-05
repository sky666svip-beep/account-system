import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { decodeProtectedHeader } from "jose/decode/protected_header";
import { calculateJwkThumbprint } from "jose/jwk/thumbprint";
import { SignJWT } from "jose/jwt/sign";
import { v7 as uuidv7 } from "uuid";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  PORTAL_JWT_AUDIENCE,
  createPortalJwksVerifier,
  getJwtSigningStatus,
  getPortalPublicJwks,
  parseSecretList,
  signJwtToken,
  signSessionToken,
  verifyJwtToken,
  verifyPortalAccessTokenWithJwks,
  verifySessionToken,
  type OidcJwkSet,
} from "../src/auth/jwt";
import {
  getServerEnv,
  resetServerEnvCache,
  runProductionPreflight,
} from "../src/config";
import { findWorkspaceRoot } from "../src/config/workspace";
import { closeDatabase, db, ensureDatabaseReady } from "../src/db";
import { webhookEndpoints } from "../src/db/schema";
import {
  createMetricsHandler,
  resetMetricsForTest,
} from "../src/observability";
import {
  decryptWebhookSecret,
  decryptWebhookSecretWithMetadata,
  deriveWebhookDecryptionKeys,
  encryptWebhookSecret,
  generateWebhookSecret,
  reencryptWebhookSecrets,
} from "../src/webhooks";

process.env.DATABASE_URL = "pglite://memory";
process.env.REDIS_URL = "memory";

const STRONG_PORTAL_SECRET_1 =
  "9f8e7d6c5b4a39281726354453627180a1b2c3d4e5f60718293a4b5c6d7e8f90";
const STRONG_PORTAL_SECRET_2 =
  "7c6b5a4938271605f4e3d2c1b0a9988776655443322110ffeeddccbbaa998877";
const STRONG_PORTAL_SECRET_3 =
  "3a4b5c6d7e8f90123456789abcdef0123456789abcdef0123456789abcdef012";
const STRONG_ADMIN_SECRET_1 =
  "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809";
const STRONG_ADMIN_SECRET_2 =
  "2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091b";
const STRONG_WEBHOOK_KEY_1 =
  "ab12cd34ef56ab78cd90ef12ab34cd56ef78ab90cd12ef34ab56cd78ef90ab12";
const STRONG_WEBHOOK_KEY_2 =
  "cd34ef56ab78cd90ef12ab34cd56ef78ab90cd12ef34ab56cd78ef90ab12cd34";
const STRONG_WEBHOOK_KEY_3 =
  "ef56ab78cd90ef12ab34cd56ef78ab90cd12ef34ab56cd78ef90ab12cd34ef56";
const STRONG_METRICS_TOKEN_1 =
  "4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c";
const STRONG_METRICS_TOKEN_2 =
  "5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";

const PRIVATE_JWK_FORBIDDEN_FIELDS = [
  "d",
  "p",
  "q",
  "dp",
  "dq",
  "qi",
  "oth",
  "k",
] as const;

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

function makeEd25519Pair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privatePem = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString()
    .trim();
  const publicPem = publicKey
    .export({ type: "spki", format: "pem" })
    .toString()
    .trim();
  const privateJwk = privateKey.export({ format: "jwk" });
  const publicJwk = publicKey.export({ format: "jwk" });
  return { privatePem, publicPem, privateJwk, publicJwk };
}

function makeRsaPair() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicExponent: 0x10001,
  });
  const privatePem = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString()
    .trim();
  const publicPem = publicKey
    .export({ type: "spki", format: "pem" })
    .toString()
    .trim();
  const privateJwk = privateKey.export({ format: "jwk" });
  const publicJwk = publicKey.export({ format: "jwk" });
  return { privatePem, publicPem, privateJwk, publicJwk };
}

function buildUnsignedAlgNoneToken(payload: Record<string, unknown>): string {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: "none", typ: "JWT" })
  ).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${headerB64}.${payloadB64}.`;
}

afterEach(() => {
  resetServerEnvCache();
  resetMetricsForTest();
});

afterAll(async () => {
  await closeDatabase();
});

describe("@account-system/shared JWT 全链路零停机轮换与非对称 JWKS 引擎", () => {
  it("jwt.ts 源码应严格零 node:* 导入以保证 Next.js 15 Edge Middleware 兼容", () => {
    const workspaceRoot = findWorkspaceRoot();
    const jwtSource = readFileSync(
      path.join(workspaceRoot, "packages/shared/src/auth/jwt.ts"),
      "utf8"
    );
    expect(jwtSource).not.toMatch(/from\s+["']node:/);
    expect(jwtSource).not.toMatch(/require\(\s*["']node:/);
  });

  it("HS256 应支持门户双/多旧密钥平滑轮换及管理后台独立密钥轮换", async () => {
    expect(parseSecretList(" a , b , a ,  , c ")).toEqual(["a", "b", "c"]);

    const userId = uuidv7();
    const tokenV1 = await withEnvOverrides(
      {
        JWT_SECRET: STRONG_PORTAL_SECRET_1,
        JWT_SECRET_PREVIOUS: undefined,
        JWT_PRIVATE_KEY: undefined,
        JWT_SIGNING_ALG: undefined,
      },
      () => signSessionToken({ userId, sessionVersion: 1 })
    );

    const tokenV2 = await withEnvOverrides(
      {
        JWT_SECRET: STRONG_PORTAL_SECRET_2,
        JWT_SECRET_PREVIOUS: STRONG_PORTAL_SECRET_1,
        JWT_PRIVATE_KEY: undefined,
        JWT_SIGNING_ALG: undefined,
      },
      () => signSessionToken({ userId, sessionVersion: 2 })
    );

    // 轮换至第 3 代主密钥，同时保留 2 代历史旧密钥（含空白与重复项）
    await withEnvOverrides(
      {
        JWT_SECRET: STRONG_PORTAL_SECRET_3,
        JWT_SECRET_PREVIOUS: ` ${STRONG_PORTAL_SECRET_2} , ${STRONG_PORTAL_SECRET_1} , ${STRONG_PORTAL_SECRET_2} `,
        JWT_PRIVATE_KEY: undefined,
        JWT_SIGNING_ALG: undefined,
      },
      async () => {
        const tokenV3 = await signSessionToken({ userId, sessionVersion: 3 });

        expect((await verifySessionToken(tokenV3.token))?.ver).toBe(3);
        expect((await verifySessionToken(tokenV2.token))?.ver).toBe(2);
        expect((await verifySessionToken(tokenV1.token))?.ver).toBe(1);

        const status = await getJwtSigningStatus();
        expect(status).toEqual({
          mode: "hs256",
          alg: "HS256",
          activeKid: null,
          previousSymmetricCount: 2,
          previousAsymmetricCount: 0,
          jwksEnabled: false,
        });
        expect(await getPortalPublicJwks()).toEqual({ keys: [] });
      }
    );

    // 从历史列表摘除第 1 代密钥后，v1 令牌立即拒绝，v2 继续有效
    await withEnvOverrides(
      {
        JWT_SECRET: STRONG_PORTAL_SECRET_3,
        JWT_SECRET_PREVIOUS: STRONG_PORTAL_SECRET_2,
        JWT_PRIVATE_KEY: undefined,
      },
      async () => {
        expect(await verifySessionToken(tokenV1.token)).toBeNull();
        expect((await verifySessionToken(tokenV2.token))?.ver).toBe(2);
      }
    );

    // 管理后台独立 ADMIN_JWT_SECRET + ADMIN_JWT_SECRET_PREVIOUS 轮换且与门户隔离
    const adminId = uuidv7();
    const adminOldToken = await withEnvOverrides(
      {
        ADMIN_JWT_SECRET: STRONG_ADMIN_SECRET_1,
        ADMIN_JWT_SECRET_PREVIOUS: undefined,
      },
      () =>
        signJwtToken({
          subject: adminId,
          sessionVersion: 1,
          secretEnvKey: "ADMIN_JWT_SECRET",
          audience: "admin",
          role: "super_admin",
        })
    );

    await withEnvOverrides(
      {
        JWT_SECRET: STRONG_PORTAL_SECRET_1,
        JWT_SECRET_PREVIOUS: STRONG_PORTAL_SECRET_2,
        ADMIN_JWT_SECRET: STRONG_ADMIN_SECRET_2,
        ADMIN_JWT_SECRET_PREVIOUS: STRONG_ADMIN_SECRET_1,
      },
      async () => {
        const verifiedOldAdmin = await verifyJwtToken(adminOldToken.token, {
          secretEnvKey: "ADMIN_JWT_SECRET",
          previousSecretEnvKey: "ADMIN_JWT_SECRET_PREVIOUS",
          audience: "admin",
          requireRole: true,
        });
        expect(verifiedOldAdmin?.sub).toBe(adminId);
        expect(verifiedOldAdmin?.role).toBe("super_admin");

        // 不传 previousSecretEnvKey 时不应回退到门户 JWT_SECRET_PREVIOUS
        const rejectedWithoutPrev = await verifyJwtToken(adminOldToken.token, {
          secretEnvKey: "ADMIN_JWT_SECRET",
          audience: "admin",
          requireRole: true,
        });
        expect(rejectedWithoutPrev).toBeNull();
      }
    );
  });

  it("EdDSA 与 RS256 应支持多格式私钥、确定性 kid、JWKS 严格脱敏导出与非对称公钥轮换", async () => {
    const ed1 = makeEd25519Pair();
    const ed2 = makeEd25519Pair();
    const rsa1 = makeRsaPair();
    const userId = uuidv7();

    const expectedEd1Kid = await calculateJwkThumbprint(
      { kty: "OKP", crv: "Ed25519", x: ed1.publicJwk.x },
      "sha256"
    );
    const expectedRsa1Kid = await calculateJwkThumbprint(
      { kty: "RSA", n: rsa1.publicJwk.n, e: rsa1.publicJwk.e },
      "sha256"
    );

    // 1. EdDSA 单行转义 PKCS#8 PEM + APP_BASE_URL 自动回落 iss
    let ed1Token = "";
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: ed1.privatePem.replace(/\n/g, "\\n"),
        JWT_PUBLIC_KEYS_PREVIOUS: undefined,
        JWT_KEY_ID: undefined,
        JWT_SIGNING_ALG: undefined,
        JWT_ISSUER: undefined,
        APP_BASE_URL: "https://auth.example.com/",
        JWT_SECRET: undefined,
        JWT_SECRET_PREVIOUS: undefined,
      },
      async () => {
        const signed = await signSessionToken({ userId, sessionVersion: 5 });
        ed1Token = signed.token;
        const header = decodeProtectedHeader(signed.token);
        expect(header.alg).toBe("EdDSA");
        expect(header.kid).toBe(expectedEd1Kid);

        const verified = await verifySessionToken(signed.token);
        expect(verified?.sub).toBe(userId);
        expect(verified?.ver).toBe(5);

        const jwks = await getPortalPublicJwks();
        expect(jwks.keys).toHaveLength(1);
        expect(jwks.keys[0]).toEqual({
          kty: "OKP",
          crv: "Ed25519",
          x: ed1.publicJwk.x,
          use: "sig",
          alg: "EdDSA",
          kid: expectedEd1Kid,
        });
        for (const forbidden of PRIVATE_JWK_FORBIDDEN_FIELDS) {
          expect(jwks.keys[0]).not.toHaveProperty(forbidden);
        }

        // 离线 JWKS 验签校验自动回落的 APP_BASE_URL 签发者
        const offline = await verifyPortalAccessTokenWithJwks({
          token: signed.token,
          jwks,
          issuer: "https://auth.example.com",
        });
        expect(offline?.sub).toBe(userId);
      }
    );

    // 2. Base64 编码 PEM 与 Base64url 编码 JWK 均可自适应解析
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: Buffer.from(ed1.privatePem, "utf8").toString("base64"),
        JWT_SIGNING_ALG: "EdDSA",
        JWT_KEY_ID: undefined,
      },
      async () => {
        const signed = await signSessionToken({ userId, sessionVersion: 6 });
        expect((await verifySessionToken(signed.token))?.ver).toBe(6);
      }
    );

    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: Buffer.from(
          JSON.stringify(ed1.privateJwk),
          "utf8"
        ).toString("base64url"),
        JWT_SIGNING_ALG: undefined,
        JWT_KEY_ID: "custom-ed-kid-2026",
      },
      async () => {
        const signed = await signSessionToken({ userId, sessionVersion: 7 });
        expect(decodeProtectedHeader(signed.token).kid).toBe(
          "custom-ed-kid-2026"
        );
        expect((await verifySessionToken(signed.token))?.ver).toBe(7);
      }
    );

    // 3. 显式 JWT_SIGNING_ALG 与私钥不匹配必须拒绝
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: ed1.privatePem,
        JWT_SIGNING_ALG: "RS256",
      },
      async () => {
        await expect(
          signSessionToken({ userId, sessionVersion: 1 })
        ).rejects.toThrow(/RS256/);
      }
    );

    // 4. RS256 JWK JSON 签发验签与确定性 kid
    let rsaToken = "";
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: JSON.stringify(rsa1.privateJwk),
        JWT_SIGNING_ALG: "RS256",
        JWT_KEY_ID: undefined,
        JWT_PUBLIC_KEYS_PREVIOUS: undefined,
        JWT_ISSUER: "https://accounts.corp.example",
        JWT_SECRET: undefined,
        JWT_SECRET_PREVIOUS: undefined,
      },
      async () => {
        const signed = await signSessionToken({ userId, sessionVersion: 8 });
        rsaToken = signed.token;
        expect(decodeProtectedHeader(signed.token)).toMatchObject({
          alg: "RS256",
          kid: expectedRsa1Kid,
        });
        expect((await verifySessionToken(signed.token))?.ver).toBe(8);

        const jwks = await getPortalPublicJwks();
        expect(jwks.keys).toHaveLength(1);
        expect(jwks.keys[0]).toMatchObject({
          kty: "RSA",
          use: "sig",
          alg: "RS256",
          kid: expectedRsa1Kid,
        });
        for (const forbidden of PRIVATE_JWK_FORBIDDEN_FIELDS) {
          expect(jwks.keys[0]).not.toHaveProperty(forbidden);
        }
      }
    );

    // 5. 轮换至新 Ed25519 私钥 ed2，同时将旧公钥（刻意混入旧私钥 PEM 与旧私有 JWK 测试强制剥离）放入 JWT_PUBLIC_KEYS_PREVIOUS
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: ed2.privatePem,
        JWT_PUBLIC_KEYS_PREVIOUS: JSON.stringify({
          keys: [ed1.privateJwk, rsa1.privateJwk],
        }),
        JWT_KEY_ID: undefined,
        JWT_SIGNING_ALG: undefined,
        JWT_ISSUER: undefined,
        JWT_SECRET: undefined,
        JWT_SECRET_PREVIOUS: undefined,
      },
      async () => {
        const newSigned = await signSessionToken({ userId, sessionVersion: 9 });
        expect((await verifySessionToken(newSigned.token))?.ver).toBe(9);
        expect((await verifySessionToken(ed1Token))?.ver).toBe(5);
        expect((await verifySessionToken(rsaToken))?.ver).toBe(8);

        const jwks = await getPortalPublicJwks();
        expect(jwks.keys).toHaveLength(3);
        for (const exported of jwks.keys) {
          for (const forbidden of PRIVATE_JWK_FORBIDDEN_FIELDS) {
            expect(exported).not.toHaveProperty(forbidden);
          }
        }

        const status = await getJwtSigningStatus();
        expect(status).toMatchObject({
          mode: "asymmetric",
          alg: "EdDSA",
          previousSymmetricCount: 0,
          previousAsymmetricCount: 2,
          jwksEnabled: true,
        });
        expect(status.activeKid).toBeTruthy();

        // 下游微服务用 JWKS 离线验签全部 3 把密钥签发的令牌
        const verifier = createPortalJwksVerifier({ jwks });
        expect((await verifier(newSigned.token))?.ver).toBe(9);
        expect((await verifier(ed1Token))?.ver).toBe(5);
        expect((await verifier(rsaToken))?.ver).toBe(8);
      }
    );

    // 6. JWT_PUBLIC_KEYS_PREVIOUS 支持多段 PEM（SPKI + PKCS#8 混合）且同样剥离私钥字段
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: ed2.privatePem,
        JWT_PUBLIC_KEYS_PREVIOUS: `${ed1.publicPem.replace(/\n/g, "\\n")}\n${rsa1.privatePem}`,
        JWT_ISSUER: undefined,
        JWT_KEY_ID: undefined,
      },
      async () => {
        expect((await verifySessionToken(ed1Token))?.ver).toBe(5);
        expect((await verifySessionToken(rsaToken))?.ver).toBe(8);
        const jwks = await getPortalPublicJwks();
        expect(jwks.keys).toHaveLength(3);
        for (const exported of jwks.keys) {
          for (const forbidden of PRIVATE_JWK_FORBIDDEN_FIELDS) {
            expect(exported).not.toHaveProperty(forbidden);
          }
        }
      }
    );

    // 7. 显式配置 JWT_ISSUER 时拦截 iss 不匹配的令牌
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: rsa1.privatePem,
        JWT_ISSUER: "https://other-issuer.example.com",
      },
      async () => {
        expect(await verifySessionToken(rsaToken)).toBeNull();
      }
    );
  });

  it("HS256 -> EdDSA 应实现零掉线平滑迁移，并在撤除旧对称密钥后严格拒绝所有 HS256 与算法混淆攻击", async () => {
    const ed = makeEd25519Pair();
    const rsa = makeRsaPair();
    const userId = uuidv7();

    // 阶段 1：纯 HS256 签发存量令牌（无 iss）
    const legacyHsToken = await withEnvOverrides(
      {
        JWT_SECRET: STRONG_PORTAL_SECRET_1,
        JWT_SECRET_PREVIOUS: undefined,
        JWT_PRIVATE_KEY: undefined,
        JWT_ISSUER: undefined,
      },
      () => signSessionToken({ userId, sessionVersion: 1 })
    );

    // 阶段 2：迁移窗口期（同时配置 JWT_PRIVATE_KEY + JWT_SECRET_PREVIOUS + JWT_ISSUER）
    let migratedEdToken = "";
    await withEnvOverrides(
      {
        JWT_PRIVATE_KEY: ed.privatePem,
        JWT_SECRET: undefined,
        JWT_SECRET_PREVIOUS: STRONG_PORTAL_SECRET_1,
        JWT_ISSUER: "https://portal.example.com",
      },
      async () => {
        const signed = await signSessionToken({ userId, sessionVersion: 2 });
        migratedEdToken = signed.token;
        expect(decodeProtectedHeader(migratedEdToken).alg).toBe("EdDSA");

        // 新 EdDSA 与无 iss 的存量 HS256 令牌同时通过验签
        expect((await verifySessionToken(migratedEdToken))?.ver).toBe(2);
        expect((await verifySessionToken(legacyHsToken.token))?.ver).toBe(1);

        const status = await getJwtSigningStatus();
        expect(status.mode).toBe("asymmetric");
        expect(status.previousSymmetricCount).toBe(1);
      }
    );

    // 阶段 3：撤除 JWT_SECRET 与 JWT_SECRET_PREVIOUS 进入纯非对称模式
    await withEnvOverrides(
      {
        NODE_ENV: "development",
        JWT_PRIVATE_KEY: ed.privatePem,
        JWT_PUBLIC_KEYS_PREVIOUS: rsa.publicPem,
        JWT_SECRET: undefined,
        JWT_SECRET_PREVIOUS: undefined,
        JWT_ISSUER: "https://portal.example.com",
      },
      async () => {
        expect((await verifySessionToken(migratedEdToken))?.ver).toBe(2);
        // 存量 HS256 必须被严格拒绝
        expect(await verifySessionToken(legacyHsToken.token)).toBeNull();

        // 即使开发态用默认回退密钥伪造 HS256 令牌，也必须严格拒绝（绝不回退 DEV_FALLBACK_JWT_SECRET）
        const devFallbackForged = await new SignJWT({ ver: 1 })
          .setProtectedHeader({ alg: "HS256", typ: "JWT" })
          .setSubject(userId)
          .setAudience(PORTAL_JWT_AUDIENCE)
          .setJti(uuidv7())
          .setIssuedAt()
          .setExpirationTime("1h")
          .sign(
            new TextEncoder().encode(
              "dev-fallback-jwt-secret-key-at-least-32-bytes-long"
            )
          );
        expect(await verifySessionToken(devFallbackForged)).toBeNull();

        // 防御 alg="none" 攻击
        const algNoneToken = buildUnsignedAlgNoneToken({
          sub: userId,
          ver: 1,
          jti: uuidv7(),
          aud: PORTAL_JWT_AUDIENCE,
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 3600,
        });
        expect(await verifySessionToken(algNoneToken)).toBeNull();

        // 防御经典公钥当 HMAC 密钥混淆攻击（用 RSA/Ed25519 公钥 PEM 或 JWK 当作 HS256 密钥签发）
        const pubKeyHmacForged = await new SignJWT({ ver: 1 })
          .setProtectedHeader({ alg: "HS256", typ: "JWT" })
          .setSubject(userId)
          .setAudience(PORTAL_JWT_AUDIENCE)
          .setJti(uuidv7())
          .setIssuedAt()
          .setExpirationTime("1h")
          .sign(new TextEncoder().encode(rsa.publicPem));
        expect(await verifySessionToken(pubKeyHmacForged)).toBeNull();

        // 下游 JWKS 离线验签：拒绝 HS256、拒绝 alg="none"、拒绝混入 oct 对称 JWK、拒绝错误 aud/iss
        const jwks = await getPortalPublicJwks();
        const poisonedJwks: OidcJwkSet = {
          keys: [
            ...jwks.keys.map((key) => ({ ...key })),
            {
              kty: "oct",
              alg: "HS256",
              k: Buffer.from(STRONG_PORTAL_SECRET_1, "utf8").toString(
                "base64url"
              ),
              kid: "evil-oct",
            },
          ],
        };
        expect(
          await verifyPortalAccessTokenWithJwks({
            token: legacyHsToken.token,
            jwks: poisonedJwks,
          })
        ).toBeNull();
        expect(
          await verifyPortalAccessTokenWithJwks({
            token: algNoneToken,
            jwks,
          })
        ).toBeNull();
        expect(
          await verifyPortalAccessTokenWithJwks({
            token: migratedEdToken,
            jwks,
            audience: "admin",
          })
        ).toBeNull();
        expect(
          await verifyPortalAccessTokenWithJwks({
            token: migratedEdToken,
            jwks,
            issuer: "https://wrong.example.com",
          })
        ).toBeNull();
        expect(
          (
            await verifyPortalAccessTokenWithJwks({
              token: migratedEdToken,
              jwks: poisonedJwks,
              issuer: "https://portal.example.com",
            })
          )?.sub
        ).toBe(userId);
      }
    );
  });
});

describe("@account-system/shared Webhook 加密密钥轮换与离线重加密", () => {
  it("decryptWebhookSecretWithMetadata 应支持主/多旧密钥回退并返回命中元数据", () => {
    const plain = generateWebhookSecret().secret;
    const cipherKey1 = encryptWebhookSecret(plain, {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_1,
    });
    const cipherKey2 = encryptWebhookSecret(plain, {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_2,
    });
    const cipherKey3 = encryptWebhookSecret(plain, {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_3,
    });

    const rotatedEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_3,
      WEBHOOK_ENCRYPTION_KEY_PREVIOUS: ` ${STRONG_WEBHOOK_KEY_2} , ${STRONG_WEBHOOK_KEY_1} , ${STRONG_WEBHOOK_KEY_3} `,
    };

    // 主密钥 + 2 把去重旧密钥 = 3 把
    expect(deriveWebhookDecryptionKeys(rotatedEnv)).toHaveLength(3);

    expect(decryptWebhookSecretWithMetadata(cipherKey3, rotatedEnv)).toEqual({
      plaintext: plain,
      usedPreviousKey: false,
      keyIndex: 0,
    });
    expect(decryptWebhookSecretWithMetadata(cipherKey2, rotatedEnv)).toEqual({
      plaintext: plain,
      usedPreviousKey: true,
      keyIndex: 1,
    });
    expect(decryptWebhookSecretWithMetadata(cipherKey1, rotatedEnv)).toEqual({
      plaintext: plain,
      usedPreviousKey: true,
      keyIndex: 2,
    });
    expect(decryptWebhookSecret(cipherKey1, rotatedEnv)).toBe(plain);

    // 未在密钥环中的密文必须抛错拒绝
    expect(() =>
      decryptWebhookSecretWithMetadata(cipherKey1, {
        NODE_ENV: "production",
        WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_3,
      })
    ).toThrow(/解密失败/);
  });

  it("reencryptWebhookSecrets 应支持 dry-run、分批游标重加密、幂等复跑与乐观并发保护", async () => {
    await ensureDatabaseReady();
    await db.delete(webhookEndpoints);

    const envKey1: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_1,
    };
    const envKey2: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_2,
    };
    const envKey3: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_3,
    };
    const rotationEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_3,
      WEBHOOK_ENCRYPTION_KEY_PREVIOUS: `${STRONG_WEBHOOK_KEY_2},${STRONG_WEBHOOK_KEY_1}`,
    };

    const s1 = generateWebhookSecret();
    const s2 = generateWebhookSecret();
    const s3 = generateWebhookSecret();
    const sBad = generateWebhookSecret();

    const idOld1 = uuidv7();
    const idOld2 = uuidv7();
    const idCurrent = uuidv7();
    const idUnreadable = uuidv7();

    try {
      await db.insert(webhookEndpoints).values([
        {
          id: idOld1,
          name: "旧密钥1端点",
          url: "https://hooks.example.com/old1",
          secretEncrypted: encryptWebhookSecret(s1.secret, envKey1),
          secretPrefix: s1.secretPrefix,
          events: JSON.stringify(["user.registered"]),
          status: "active",
          description: "old1",
          timeoutMs: 5000,
          maxRetries: 3,
        },
        {
          id: idOld2,
          name: "旧密钥2端点",
          url: "https://hooks.example.com/old2",
          secretEncrypted: encryptWebhookSecret(s2.secret, envKey2),
          secretPrefix: s2.secretPrefix,
          events: JSON.stringify(["user.registered"]),
          status: "active",
          description: "old2",
          timeoutMs: 5000,
          maxRetries: 3,
        },
        {
          id: idCurrent,
          name: "当前主密钥端点",
          url: "https://hooks.example.com/current",
          secretEncrypted: encryptWebhookSecret(s3.secret, envKey3),
          secretPrefix: s3.secretPrefix,
          events: JSON.stringify(["user.registered"]),
          status: "active",
          description: "current",
          timeoutMs: 5000,
          maxRetries: 3,
        },
        {
          id: idUnreadable,
          name: "未知密钥损坏端点",
          url: "https://hooks.example.com/bad",
          secretEncrypted: encryptWebhookSecret(sBad.secret, {
            NODE_ENV: "production",
            WEBHOOK_ENCRYPTION_KEY:
              "ff00ee11dd22cc33bb44aa5599668877ff00ee11dd22cc33bb44aa5599668877",
          }),
          secretPrefix: sBad.secretPrefix,
          events: JSON.stringify(["user.registered"]),
          status: "active",
          description: "bad",
          timeoutMs: 5000,
          maxRetries: 3,
        },
      ]);

      // 1. dry-run 演练：只计数，不写库
      const beforeRow = await db
        .select({ secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, idOld1));
      const dryReport = await reencryptWebhookSecrets({
        dryRun: true,
        batchSize: 2,
        env: rotationEnv,
      });
      expect(dryReport).toEqual({
        totalScanned: 4,
        alreadyCurrent: 1,
        reencryptedCount: 0,
        dryRunWouldReencrypt: 2,
        failedCount: 1,
        failedIds: [idUnreadable],
        remainingOldKeyCount: 2,
      });
      const afterDryRow = await db
        .select({ secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, idOld1));
      expect(afterDryRow[0]?.secretEncrypted).toBe(
        beforeRow[0]?.secretEncrypted
      );

      // 2. 实际重加密（batchSize=2 触发多轮游标分页）
      const realReport = await reencryptWebhookSecrets({
        dryRun: false,
        batchSize: 2,
        env: rotationEnv,
      });
      expect(realReport).toEqual({
        totalScanned: 4,
        alreadyCurrent: 1,
        reencryptedCount: 2,
        dryRunWouldReencrypt: 0,
        failedCount: 1,
        failedIds: [idUnreadable],
        remainingOldKeyCount: 0,
      });

      // 移除旧密钥后，原旧密钥端点应可仅凭新主密钥无损解密出原始明文
      const migrated1 = await db
        .select({ secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, idOld1));
      const migrated2 = await db
        .select({ secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, idOld2));
      expect(decryptWebhookSecret(migrated1[0].secretEncrypted, envKey3)).toBe(
        s1.secret
      );
      expect(decryptWebhookSecret(migrated2[0].secretEncrypted, envKey3)).toBe(
        s2.secret
      );

      // 3. 删除损坏记录后复跑应完全幂等
      await db
        .delete(webhookEndpoints)
        .where(eq(webhookEndpoints.id, idUnreadable));
      const idempotentReport = await reencryptWebhookSecrets({
        dryRun: false,
        batchSize: 2,
        env: rotationEnv,
      });
      expect(idempotentReport).toEqual({
        totalScanned: 3,
        alreadyCurrent: 3,
        reencryptedCount: 0,
        dryRunWouldReencrypt: 0,
        failedCount: 0,
        failedIds: [],
        remainingOldKeyCount: 0,
      });

      // 4. 乐观并发保护：并发重加密竞争与并发密钥轮换不应覆盖最新密文且零报错
      const sRaceOld = generateWebhookSecret();
      const sRaceNew = generateWebhookSecret();
      const idRace = uuidv7();
      const idConcurrent = uuidv7();
      const oldCipher = encryptWebhookSecret(sRaceOld.secret, envKey1);
      const concurrentNewCipher = encryptWebhookSecret(
        sRaceNew.secret,
        envKey3
      );
      await db.insert(webhookEndpoints).values([
        {
          id: idRace,
          name: "并发轮换端点",
          url: "https://hooks.example.com/race",
          secretEncrypted: oldCipher,
          secretPrefix: sRaceOld.secretPrefix,
          events: JSON.stringify(["user.registered"]),
          status: "active",
          description: "race",
          timeoutMs: 5000,
          maxRetries: 3,
        },
        {
          id: idConcurrent,
          name: "并发重加密端点",
          url: "https://hooks.example.com/concurrent",
          secretEncrypted: encryptWebhookSecret(sRaceOld.secret, envKey2),
          secretPrefix: sRaceOld.secretPrefix,
          events: JSON.stringify(["user.registered"]),
          status: "active",
          description: "concurrent",
          timeoutMs: 5000,
          maxRetries: 3,
        },
      ]);

      // 并发模拟：更新 idRace 为新密钥密文，同时并发启动两轮 reencryptWebhookSecrets 抢占 idConcurrent
      const [, runA, runB] = await Promise.all([
        db
          .update(webhookEndpoints)
          .set({
            secretEncrypted: concurrentNewCipher,
            secretPrefix: sRaceNew.secretPrefix,
          })
          .where(eq(webhookEndpoints.id, idRace)),
        reencryptWebhookSecrets({
          dryRun: false,
          batchSize: 10,
          env: rotationEnv,
        }),
        reencryptWebhookSecrets({
          dryRun: false,
          batchSize: 10,
          env: rotationEnv,
        }),
      ]);

      expect(runA.failedCount).toBe(0);
      expect(runB.failedCount).toBe(0);
      expect(runA.remainingOldKeyCount).toBe(0);
      expect(runB.remainingOldKeyCount).toBe(0);

      const [afterRace] = await db
        .select({ secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, idRace));
      const [afterConcurrent] = await db
        .select({ secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, idConcurrent));
      // 最新并发轮换的新密钥密文完好保留，未被旧快照覆盖
      expect(decryptWebhookSecret(afterRace.secretEncrypted, envKey3)).toBe(
        sRaceNew.secret
      );
      expect(
        decryptWebhookSecret(afterConcurrent.secretEncrypted, envKey3)
      ).toBe(sRaceOld.secret);
    } finally {
      await db.delete(webhookEndpoints);
    }
  });
});

describe("@account-system/shared Metrics 双令牌轮换、Env 与 Preflight 同步预检", () => {
  it("createMetricsHandler 应支持主/多旧令牌轮换，且无主令牌时严格返回 404", async () => {
    const handler = createMetricsHandler();

    // 仅配旧令牌、未配主令牌 -> 必须 404 METRICS_DISABLED
    await withEnvOverrides(
      {
        METRICS_BEARER_TOKEN: undefined,
        METRICS_BEARER_TOKEN_PREVIOUS: STRONG_METRICS_TOKEN_2,
      },
      async () => {
        const res = await handler(
          new Request("http://localhost:3000/api/metrics", {
            headers: { authorization: `Bearer ${STRONG_METRICS_TOKEN_2}` },
          })
        );
        expect(res.status).toBe(404);
      }
    );

    // 主令牌 + 逗号分隔旧令牌均应通过校验，非法令牌返回 401
    await withEnvOverrides(
      {
        METRICS_BEARER_TOKEN: STRONG_METRICS_TOKEN_1,
        METRICS_BEARER_TOKEN_PREVIOUS: ` ${STRONG_METRICS_TOKEN_2} , ${STRONG_METRICS_TOKEN_1} `,
      },
      async () => {
        const env = getServerEnv();
        expect(env.METRICS_BEARER_TOKEN).toBe(STRONG_METRICS_TOKEN_1);
        expect(env.METRICS_BEARER_TOKEN_PREVIOUS).toBe(
          `${STRONG_METRICS_TOKEN_2} , ${STRONG_METRICS_TOKEN_1}`
        );

        const primaryOk = await handler(
          new Request("http://localhost:3000/api/metrics", {
            headers: { authorization: `Bearer ${STRONG_METRICS_TOKEN_1}` },
          })
        );
        expect(primaryOk.status).toBe(200);

        const prevOk = await handler(
          new Request("http://localhost:3000/api/metrics", {
            headers: { authorization: `Bearer ${STRONG_METRICS_TOKEN_2}` },
          })
        );
        expect(prevOk.status).toBe(200);

        const wrong = await handler(
          new Request("http://localhost:3000/api/metrics", {
            headers: { authorization: "Bearer invalid-token-value" },
          })
        );
        expect(wrong.status).toBe(401);
      }
    );

    // 自定义 tokenEnvKey + previousTokenEnvKey
    const customHandler = createMetricsHandler({
      tokenEnvKey: "CUSTOM_METRICS_TOK",
      previousTokenEnvKey: "CUSTOM_METRICS_TOK_PREV",
    });
    await withEnvOverrides(
      {
        CUSTOM_METRICS_TOK: STRONG_METRICS_TOKEN_1,
        CUSTOM_METRICS_TOK_PREV: STRONG_METRICS_TOKEN_2,
      },
      async () => {
        const res = await customHandler(
          new Request("http://localhost:3000/api/metrics", {
            headers: { authorization: `Bearer ${STRONG_METRICS_TOKEN_2}` },
          })
        );
        expect(res.status).toBe(200);
      }
    );
  });

  it("runProductionPreflight 应同步校验非对称密钥、迁移过渡期与全部 *_PREVIOUS 安全规则", () => {
    const ed = makeEd25519Pair();
    const rsa = makeRsaPair();

    const baseProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      ADMIN_JWT_SECRET: STRONG_ADMIN_SECRET_1,
      DATABASE_URL: "postgresql://portal:strong_pass@db:5432/account_portal",
      REDIS_URL: "redis://redis:6379",
    };

    // 1. 纯非对称 Ed25519（免配 JWT_SECRET）应完全通过且无迁移 warning
    const pureAsym = runProductionPreflight(
      {
        ...baseProdEnv,
        JWT_PRIVATE_KEY: ed.privatePem.replace(/\n/g, "\\n"),
        JWT_SIGNING_ALG: "EdDSA",
        JWT_ISSUER: "https://portal.example.com",
        JWT_PUBLIC_KEYS_PREVIOUS: JSON.stringify({ keys: [rsa.publicJwk] }),
      },
      { requireAdminSecret: true }
    );
    expect(pureAsym.ok).toBe(true);
    expect(pureAsym.errors).toHaveLength(0);
    expect(pureAsym.warnings.map((w) => w.code)).not.toContain(
      "JWT_HS256_MIGRATION_ACTIVE"
    );

    // 2. 非对称 + 对称迁移窗口期：强对称密钥允许通过并给出 JWT_HS256_MIGRATION_ACTIVE 告警
    const migrationReport = runProductionPreflight(
      {
        ...baseProdEnv,
        JWT_PRIVATE_KEY: JSON.stringify(rsa.privateJwk),
        JWT_SIGNING_ALG: "RS256",
        JWT_SECRET: STRONG_PORTAL_SECRET_1,
      },
      { requireAdminSecret: true }
    );
    expect(migrationReport.ok).toBe(true);
    expect(migrationReport.warnings.map((w) => w.code)).toContain(
      "JWT_HS256_MIGRATION_ACTIVE"
    );

    // 3. 非法 JWT_PRIVATE_KEY（算法冲突 / 公钥误填 / 损坏文本）报 JWT_PRIVATE_KEY_INVALID
    const algMismatch = runProductionPreflight({
      ...baseProdEnv,
      JWT_PRIVATE_KEY: ed.privatePem,
      JWT_SIGNING_ALG: "RS256",
    });
    expect(algMismatch.ok).toBe(false);
    expect(algMismatch.errors.map((e) => e.code)).toContain(
      "JWT_PRIVATE_KEY_INVALID"
    );

    const pubPassedAsPriv = runProductionPreflight({
      ...baseProdEnv,
      JWT_PRIVATE_KEY: ed.publicPem,
    });
    expect(pubPassedAsPriv.ok).toBe(false);
    expect(pubPassedAsPriv.errors.map((e) => e.code)).toContain(
      "JWT_PRIVATE_KEY_INVALID"
    );

    // 4. 指定非对称算法但缺少私钥报 JWT_PRIVATE_KEY_MISSING
    const missingPriv = runProductionPreflight({
      ...baseProdEnv,
      JWT_SECRET: STRONG_PORTAL_SECRET_1,
      JWT_SIGNING_ALG: "EdDSA",
    });
    expect(missingPriv.ok).toBe(false);
    expect(missingPriv.errors.map((e) => e.code)).toContain(
      "JWT_PRIVATE_KEY_MISSING"
    );

    // 5. 非法 JWT_PUBLIC_KEYS_PREVIOUS 报 JWT_PUBLIC_KEYS_PREVIOUS_INVALID
    const badPrevPub = runProductionPreflight({
      ...baseProdEnv,
      JWT_PRIVATE_KEY: ed.privatePem,
      JWT_PUBLIC_KEYS_PREVIOUS: JSON.stringify({ kty: "oct", k: "abc" }),
    });
    expect(badPrevPub.ok).toBe(false);
    expect(badPrevPub.errors.map((e) => e.code)).toContain(
      "JWT_PUBLIC_KEYS_PREVIOUS_INVALID"
    );

    // 6. 全部 *_PREVIOUS 弱密钥、后台与门户串用、与当前密钥重复告警
    const badPreviousProd = runProductionPreflight(
      {
        ...baseProdEnv,
        JWT_SECRET: STRONG_PORTAL_SECRET_1,
        JWT_SECRET_PREVIOUS: `short-weak,${STRONG_PORTAL_SECRET_1}`,
        ADMIN_JWT_SECRET_PREVIOUS: `replace-with-weak-admin-secret-value-12345,${STRONG_PORTAL_SECRET_1},${STRONG_ADMIN_SECRET_1}`,
        WEBHOOK_ENCRYPTION_KEY: STRONG_WEBHOOK_KEY_1,
        WEBHOOK_ENCRYPTION_KEY_PREVIOUS: `short-wh,${STRONG_WEBHOOK_KEY_1}`,
        METRICS_BEARER_TOKEN: STRONG_METRICS_TOKEN_1,
        METRICS_BEARER_TOKEN_PREVIOUS: `short-met,${STRONG_METRICS_TOKEN_1}`,
      },
      { requireAdminSecret: true }
    );
    expect(badPreviousProd.ok).toBe(false);
    const errCodes = badPreviousProd.errors.map((e) => e.code);
    const warnCodes = badPreviousProd.warnings.map((w) => w.code);
    expect(errCodes).toContain("JWT_SECRET_PREVIOUS_WEAK");
    expect(errCodes).toContain("ADMIN_JWT_SECRET_PREVIOUS_WEAK");
    expect(errCodes).toContain("ADMIN_JWT_SECRET_PREVIOUS_SAME_AS_USER");
    expect(errCodes).toContain("WEBHOOK_ENCRYPTION_KEY_PREVIOUS_WEAK");
    expect(errCodes).toContain("METRICS_BEARER_TOKEN_PREVIOUS_WEAK");

    expect(warnCodes).toContain("JWT_SECRET_PREVIOUS_DUPLICATES_CURRENT");
    expect(warnCodes).toContain("ADMIN_JWT_SECRET_PREVIOUS_DUPLICATES_CURRENT");
    expect(warnCodes).toContain(
      "WEBHOOK_ENCRYPTION_KEY_PREVIOUS_DUPLICATES_CURRENT"
    );
    expect(warnCodes).toContain(
      "METRICS_BEARER_TOKEN_PREVIOUS_DUPLICATES_CURRENT"
    );

    // 开发态弱旧密钥降级为 warning 不阻断
    const devPrevious = runProductionPreflight({
      NODE_ENV: "development",
      DATABASE_URL: "pglite://memory",
      JWT_SECRET: STRONG_PORTAL_SECRET_1,
      JWT_SECRET_PREVIOUS: "dev-short",
    });
    expect(devPrevious.ok).toBe(true);
    expect(devPrevious.warnings.map((w) => w.code)).toContain(
      "JWT_SECRET_PREVIOUS_WEAK"
    );
  });

  it("scripts/generate-jwt-keys.mjs --json 生成的 EdDSA 与 RS256 密钥可直接用于签发、验签与 JWKS 发现", async () => {
    const workspaceRoot = findWorkspaceRoot();
    const scriptPath = path.join(workspaceRoot, "scripts/generate-jwt-keys.mjs");

    for (const alg of ["EdDSA", "RS256"] as const) {
      const stdout = execFileSync(
        process.execPath,
        [scriptPath, `--alg=${alg}`, "--json"],
        { encoding: "utf8" }
      );
      const generated = JSON.parse(stdout) as {
        alg: string;
        kid: string;
        privateKeyEnv: string;
        publicJwk: Record<string, unknown>;
        jwks: { keys: Array<Record<string, unknown>> };
        env: {
          JWT_SIGNING_ALG: string;
          JWT_KEY_ID: string;
          JWT_PRIVATE_KEY: string;
        };
      };

      expect(generated.alg).toBe(alg);
      expect(generated.kid).toBeTruthy();
      for (const forbidden of PRIVATE_JWK_FORBIDDEN_FIELDS) {
        expect(generated.publicJwk).not.toHaveProperty(forbidden);
      }

      const userId = uuidv7();
      await withEnvOverrides(
        {
          JWT_SIGNING_ALG: generated.env.JWT_SIGNING_ALG,
          JWT_PRIVATE_KEY: generated.env.JWT_PRIVATE_KEY,
          JWT_KEY_ID: undefined,
          JWT_PUBLIC_KEYS_PREVIOUS: undefined,
          JWT_SECRET: undefined,
          JWT_SECRET_PREVIOUS: undefined,
        },
        async () => {
          // 未设置 JWT_KEY_ID 时，jwt.ts 自动派生的 kid 必须与脚本 RFC 7638 kid 100% 一致
          const jwks = await getPortalPublicJwks();
          expect(jwks.keys).toHaveLength(1);
          expect(jwks.keys[0]?.kid).toBe(generated.kid);
          expect(jwks.keys[0]?.alg).toBe(alg);

          const signed = await signSessionToken({ userId, sessionVersion: 1 });
          expect(decodeProtectedHeader(signed.token)).toMatchObject({
            alg,
            kid: generated.kid,
          });
          expect((await verifySessionToken(signed.token))?.sub).toBe(userId);
          expect(
            (
              await verifyPortalAccessTokenWithJwks({
                token: signed.token,
                jwks: generated.jwks,
              })
            )?.sub
          ).toBe(userId);
        }
      );
    }
  });
});
