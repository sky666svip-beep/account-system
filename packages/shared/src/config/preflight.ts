import {
  createPrivateKey,
  createPublicKey,
  type JsonWebKey as NodeJsonWebKey,
  type KeyObject,
} from "node:crypto";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import {
  ADMIN_AUTH_COOKIE_NAME,
  AUTH_COOKIE_NAME,
  isWeakOrPlaceholderSecret,
  parseSecretList,
} from "../auth/jwt";
import { logger } from "../http/logger";
import { getServerEnv, inspectAllowedOrigins, safeParseServerEnv } from "./env";
import { findWorkspaceRoot } from "./workspace";

export { isWeakOrPlaceholderSecret };

export interface PreflightIssue {
  code: string;
  field: string;
  message: string;
}

export interface PreflightReport {
  ok: boolean;
  isProduction: boolean;
  errors: PreflightIssue[];
  warnings: PreflightIssue[];
  checkedAt: string;
}

export interface PreflightOptions {
  /** 是否强制要求配置门户 JWT_SECRET（默认 true；管理后台最小权限独立容器可设为 false） */
  requireUserSecret?: boolean;
  /** 是否强制要求配置 ADMIN_JWT_SECRET（CLI 预检与管理后台启动时开启） */
  requireAdminSecret?: boolean;
}

const PEM_BLOCK_PATTERN =
  /-----BEGIN (PUBLIC|PRIVATE) KEY-----[\s\S]*?-----END \1 KEY-----/g;
const BASE64_LIKE_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function pushSeverityIssue(
  isProduction: boolean,
  errors: PreflightIssue[],
  warnings: PreflightIssue[],
  issue: PreflightIssue
): void {
  if (isProduction) {
    errors.push(issue);
  } else {
    warnings.push(issue);
  }
}

function normalizePemNewlines(raw: string): string {
  return raw
    .trim()
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n");
}

function tryDecodeBase64Utf8(raw: string): string | null {
  const compact = raw.replace(/\s+/g, "");
  if (!compact || !BASE64_LIKE_PATTERN.test(compact)) {
    return null;
  }
  try {
    const standard = compact.replace(/-/g, "+").replace(/_/g, "/");
    const padded = standard.padEnd(
      standard.length + ((4 - (standard.length % 4)) % 4),
      "="
    );
    const bytes = Buffer.from(padded, "base64");
    return utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inspectAsymmetricKeyObject(
  keyObject: KeyObject,
  fieldLabel: string
): { ok: true; alg: "EdDSA" | "RS256" } | { ok: false; reason: string } {
  const keyType = keyObject.asymmetricKeyType;
  if (keyType === "ed25519") {
    return { ok: true, alg: "EdDSA" };
  }
  if (keyType === "rsa") {
    const modulusLength = keyObject.asymmetricKeyDetails?.modulusLength;
    if (modulusLength !== undefined && modulusLength < 2048) {
      return {
        ok: false,
        reason: `${fieldLabel} RSA 密钥长度仅 ${modulusLength} 位，至少需要 2048 位`,
      };
    }
    return { ok: true, alg: "RS256" };
  }
  return {
    ok: false,
    reason: `${fieldLabel} 密钥类型（${keyType ?? "unknown"}）不受支持，仅允许 Ed25519（EdDSA）或 RSA（RS256）`,
  };
}

function validatePrivateJwkSync(
  obj: Record<string, unknown>
): { ok: true; alg: "EdDSA" | "RS256" } | { ok: false; reason: string } {
  const kty = obj.kty;
  if (kty === "OKP") {
    if (
      obj.crv !== "Ed25519" ||
      typeof obj.x !== "string" ||
      !obj.x ||
      typeof obj.d !== "string" ||
      !obj.d
    ) {
      return {
        ok: false,
        reason:
          "JWT_PRIVATE_KEY JWK 格式无效：OKP 私钥必须包含 crv=Ed25519、x 与 d",
      };
    }
  } else if (kty === "RSA") {
    if (
      typeof obj.n !== "string" ||
      !obj.n ||
      typeof obj.e !== "string" ||
      !obj.e ||
      typeof obj.d !== "string" ||
      !obj.d
    ) {
      return {
        ok: false,
        reason: "JWT_PRIVATE_KEY JWK 格式无效：RSA 私钥必须包含 n、e 与 d",
      };
    }
  } else {
    return {
      ok: false,
      reason: `JWT_PRIVATE_KEY 不支持 kty=${String(kty)}，仅允许 Ed25519（OKP）或 RSA 非对称私钥`,
    };
  }

  try {
    const keyObj = createPrivateKey({
      key: obj as unknown as NodeJsonWebKey,
      format: "jwk",
    });
    const inspected = inspectAsymmetricKeyObject(keyObj, "JWT_PRIVATE_KEY");
    if (!inspected.ok) {
      return inspected;
    }
    if (
      typeof obj.alg === "string" &&
      obj.alg.trim() &&
      obj.alg.trim() !== inspected.alg
    ) {
      return {
        ok: false,
        reason: `JWT_PRIVATE_KEY 内置 alg=${obj.alg} 与密钥类型（${inspected.alg}）冲突`,
      };
    }
    return inspected;
  } catch {
    return {
      ok: false,
      reason: "JWT_PRIVATE_KEY JWK 参数损坏，无法通过密码学私钥解析",
    };
  }
}

/** 同步校验 JWT_PRIVATE_KEY 格式与可选 JWT_SIGNING_ALG 一致性 */
function validateAsymmetricPrivateKeySync(
  raw: string,
  explicitAlgRaw: string
): { ok: true; alg: "EdDSA" | "RS256" } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  const normalizedPem = normalizePemNewlines(trimmed);
  let inspected:
    | { ok: true; alg: "EdDSA" | "RS256" }
    | { ok: false; reason: string };

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: "JWT_PRIVATE_KEY 不是合法的 JWK JSON 格式" };
    }
    if (!isRecord(parsed)) {
      return { ok: false, reason: "JWT_PRIVATE_KEY JWK 必须为 JSON 对象" };
    }
    inspected = validatePrivateJwkSync(parsed);
  } else if (normalizedPem.includes("-----BEGIN PRIVATE KEY-----")) {
    try {
      const keyObj = createPrivateKey({ key: normalizedPem, format: "pem" });
      inspected = inspectAsymmetricKeyObject(keyObj, "JWT_PRIVATE_KEY");
    } catch {
      return {
        ok: false,
        reason: "JWT_PRIVATE_KEY PKCS#8 PEM 解析失败，请检查私钥格式与换行转义",
      };
    }
  } else if (normalizedPem.includes("-----BEGIN PUBLIC KEY-----")) {
    return {
      ok: false,
      reason: "JWT_PRIVATE_KEY 必须配置非对称私钥，不能传入公钥",
    };
  } else {
    const decoded = tryDecodeBase64Utf8(trimmed);
    if (!decoded) {
      return {
        ok: false,
        reason:
          "JWT_PRIVATE_KEY 格式无效，请提供 PKCS#8 PEM、Base64 编码 PEM 或非对称 JWK JSON",
      };
    }
    const decodedTrimmed = decoded.trim();
    const decodedPem = normalizePemNewlines(decodedTrimmed);
    if (decodedTrimmed.startsWith("{")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(decodedTrimmed);
      } catch {
        return {
          ok: false,
          reason: "JWT_PRIVATE_KEY Base64url 解码后不是合法的 JWK JSON",
        };
      }
      if (!isRecord(parsed)) {
        return {
          ok: false,
          reason: "JWT_PRIVATE_KEY Base64url 解码后的 JWK 必须为 JSON 对象",
        };
      }
      inspected = validatePrivateJwkSync(parsed);
    } else if (decodedPem.includes("-----BEGIN PRIVATE KEY-----")) {
      try {
        const keyObj = createPrivateKey({ key: decodedPem, format: "pem" });
        inspected = inspectAsymmetricKeyObject(keyObj, "JWT_PRIVATE_KEY");
      } catch {
        return {
          ok: false,
          reason: "JWT_PRIVATE_KEY Base64 解码后的 PKCS#8 PEM 无效",
        };
      }
    } else {
      return {
        ok: false,
        reason: "JWT_PRIVATE_KEY 解码后既非 PKCS#8 PEM 亦非合法非对称 JWK",
      };
    }
  }

  if (!inspected.ok) {
    return inspected;
  }

  if (explicitAlgRaw && explicitAlgRaw !== inspected.alg) {
    return {
      ok: false,
      reason: `JWT_SIGNING_ALG=${explicitAlgRaw} 与 JWT_PRIVATE_KEY 密钥算法（${inspected.alg}）不匹配`,
    };
  }

  return inspected;
}

function validatePublicJwkItemSync(
  obj: Record<string, unknown>
): { ok: true } | { ok: false; reason: string } {
  const kty = obj.kty;
  let sanitized: Record<string, unknown>;
  let expectedAlg: "EdDSA" | "RS256";

  if (kty === "OKP") {
    if (obj.crv !== "Ed25519" || typeof obj.x !== "string" || !obj.x) {
      return {
        ok: false,
        reason:
          "JWT_PUBLIC_KEYS_PREVIOUS 中存在无效的 OKP 公钥（要求 crv=Ed25519 且包含 x）",
      };
    }
    expectedAlg = "EdDSA";
    sanitized = { kty: "OKP", crv: "Ed25519", x: obj.x };
  } else if (kty === "RSA") {
    if (
      typeof obj.n !== "string" ||
      !obj.n ||
      typeof obj.e !== "string" ||
      !obj.e
    ) {
      return {
        ok: false,
        reason:
          "JWT_PUBLIC_KEYS_PREVIOUS 中存在无效的 RSA 公钥（必须包含 n 与 e）",
      };
    }
    expectedAlg = "RS256";
    sanitized = { kty: "RSA", n: obj.n, e: obj.e };
  } else {
    return {
      ok: false,
      reason: `JWT_PUBLIC_KEYS_PREVIOUS 不支持 kty=${String(kty)}，仅允许 Ed25519 或 RSA 公钥`,
    };
  }

  if (
    typeof obj.alg === "string" &&
    obj.alg.trim() &&
    obj.alg.trim() !== expectedAlg
  ) {
    return {
      ok: false,
      reason: `JWT_PUBLIC_KEYS_PREVIOUS 中的 alg=${obj.alg} 与密钥类型（${expectedAlg}）冲突`,
    };
  }

  try {
    const keyObj = createPublicKey({
      key: sanitized as unknown as NodeJsonWebKey,
      format: "jwk",
    });
    const inspected = inspectAsymmetricKeyObject(
      keyObj,
      "JWT_PUBLIC_KEYS_PREVIOUS"
    );
    return inspected.ok ? { ok: true } : inspected;
  } catch {
    return {
      ok: false,
      reason: "JWT_PUBLIC_KEYS_PREVIOUS 中存在无法通过密码学解析的 JWK 公钥",
    };
  }
}

/** 同步校验 JWT_PUBLIC_KEYS_PREVIOUS 轮换公钥集全部条目可解析 */
function validatePreviousPublicKeysSync(
  raw: string
): { ok: true } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true };
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        reason: "JWT_PUBLIC_KEYS_PREVIOUS 不是合法的 JSON 格式",
      };
    }
    let items: unknown[];
    if (Array.isArray(parsed)) {
      items = parsed;
    } else if (isRecord(parsed) && Array.isArray(parsed.keys)) {
      items = parsed.keys;
    } else if (isRecord(parsed)) {
      items = [parsed];
    } else {
      return {
        ok: false,
        reason: "JWT_PUBLIC_KEYS_PREVIOUS JSON 结构不受支持",
      };
    }

    for (const item of items) {
      if (!isRecord(item)) {
        return {
          ok: false,
          reason: "JWT_PUBLIC_KEYS_PREVIOUS 中存在非对象的 JWK 条目",
        };
      }
      const checked = validatePublicJwkItemSync(item);
      if (!checked.ok) {
        return checked;
      }
    }
    return { ok: true };
  }

  const normalizedPem = normalizePemNewlines(trimmed);
  const pemMatches = Array.from(normalizedPem.matchAll(PEM_BLOCK_PATTERN));
  if (pemMatches.length > 0) {
    const leftover = normalizedPem
      .replace(PEM_BLOCK_PATTERN, "")
      .replace(/[\s,;]+/g, "");
    if (leftover.length > 0) {
      return {
        ok: false,
        reason: "JWT_PUBLIC_KEYS_PREVIOUS 包含无法识别的 PEM 残留内容",
      };
    }
    for (const match of pemMatches) {
      const kind = match[1] as "PUBLIC" | "PRIVATE";
      try {
        const keyObj =
          kind === "PUBLIC"
            ? createPublicKey({ key: match[0], format: "pem" })
            : createPublicKey(
                createPrivateKey({ key: match[0], format: "pem" })
              );
        const inspected = inspectAsymmetricKeyObject(
          keyObj,
          "JWT_PUBLIC_KEYS_PREVIOUS"
        );
        if (!inspected.ok) {
          return inspected;
        }
      } catch {
        return {
          ok: false,
          reason:
            "JWT_PUBLIC_KEYS_PREVIOUS 中的 PEM 密钥解析失败，仅支持合法的 Ed25519 或 RSA PEM",
        };
      }
    }
    return { ok: true };
  }

  const decoded = tryDecodeBase64Utf8(trimmed);
  if (decoded) {
    const decodedTrimmed = decoded.trim();
    if (
      decodedTrimmed.startsWith("{") ||
      decodedTrimmed.startsWith("[") ||
      normalizePemNewlines(decodedTrimmed).includes("-----BEGIN ")
    ) {
      return validatePreviousPublicKeysSync(decodedTrimmed);
    }
  }

  if (trimmed.includes(",")) {
    const segments = trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length > 1) {
      for (const segment of segments) {
        const checked = validatePreviousPublicKeysSync(segment);
        if (!checked.ok) {
          return checked;
        }
      }
      return { ok: true };
    }
  }

  return {
    ok: false,
    reason:
      "JWT_PUBLIC_KEYS_PREVIOUS 格式无效，请提供 JWK/JWKS JSON 或 SPKI/PKCS#8 PEM",
  };
}

/**
 * 执行环境变量生产级预检（保持严格同步签名）：
 * - 生产态（NODE_ENV=production）：拒绝弱/占位主密钥与旧密钥、禁止门户与后台密钥串用、拒绝 pglite://
 * - 支持可选非对称 JWT_PRIVATE_KEY（Ed25519/RSA）与 JWT_PUBLIC_KEYS_PREVIOUS 同步合法性校验
 * - 非生产态：输出安全提醒不阻断开发运行（非对称私钥/公钥格式损坏始终报错阻断）
 */
export function runProductionPreflight(
  env: NodeJS.ProcessEnv = process.env,
  options?: PreflightOptions
): PreflightReport {
  const isProduction = env.NODE_ENV === "production";
  const errors: PreflightIssue[] = [];
  const warnings: PreflightIssue[] = [];

  // 1. 门户 JWT 密钥校验（支持纯对称 HS256、纯非对称 EdDSA/RS256 与迁移双轨期）
  const requireUserSecret = options?.requireUserSecret !== false;
  const jwtSecret = env.JWT_SECRET?.trim() ?? "";
  const jwtSecretPreviousList = parseSecretList(env.JWT_SECRET_PREVIOUS);
  const jwtPrivateKeyRaw = env.JWT_PRIVATE_KEY?.trim() ?? "";
  const jwtSigningAlgRaw = env.JWT_SIGNING_ALG?.trim() ?? "";
  const jwtPublicKeysPreviousRaw = env.JWT_PUBLIC_KEYS_PREVIOUS?.trim() ?? "";

  let hasValidAsymmetricPortalKey = false;
  if (jwtPrivateKeyRaw) {
    const privateCheck = validateAsymmetricPrivateKeySync(
      jwtPrivateKeyRaw,
      jwtSigningAlgRaw
    );
    if (!privateCheck.ok) {
      errors.push({
        code: "JWT_PRIVATE_KEY_INVALID",
        field: "JWT_PRIVATE_KEY",
        message: privateCheck.reason,
      });
    } else {
      hasValidAsymmetricPortalKey = true;
    }
  } else if (jwtSigningAlgRaw === "EdDSA" || jwtSigningAlgRaw === "RS256") {
    errors.push({
      code: "JWT_PRIVATE_KEY_MISSING",
      field: "JWT_PRIVATE_KEY",
      message: `已指定 JWT_SIGNING_ALG=${jwtSigningAlgRaw}，但未配置对应的非对称 JWT_PRIVATE_KEY`,
    });
  }

  if (jwtPublicKeysPreviousRaw) {
    const prevPubCheck = validatePreviousPublicKeysSync(
      jwtPublicKeysPreviousRaw
    );
    if (!prevPubCheck.ok) {
      errors.push({
        code: "JWT_PUBLIC_KEYS_PREVIOUS_INVALID",
        field: "JWT_PUBLIC_KEYS_PREVIOUS",
        message: prevPubCheck.reason,
      });
    }
  }

  if (hasValidAsymmetricPortalKey) {
    // 纯非对称模式不再强制要求配置 JWT_SECRET；若处于迁移窗口期同时配置了对称密钥则校验其强度并给出提醒
    if (jwtSecret) {
      if (jwtSecret.length < 32) {
        pushSeverityIssue(isProduction, errors, warnings, {
          code: "JWT_SECRET_TOO_SHORT",
          field: "JWT_SECRET",
          message: "JWT_SECRET 长度不足 32 字节，请使用高熵随机密钥或直接移除",
        });
      } else if (isWeakOrPlaceholderSecret(jwtSecret)) {
        pushSeverityIssue(isProduction, errors, warnings, {
          code: "JWT_SECRET_PLACEHOLDER",
          field: "JWT_SECRET",
          message:
            "JWT_SECRET 命中示例或开发占位词，迁移期请使用高熵密钥并在迁移完成后移除",
        });
      }
    }
    if (jwtSecret || jwtSecretPreviousList.length > 0) {
      warnings.push({
        code: "JWT_HS256_MIGRATION_ACTIVE",
        field: "JWT_SECRET",
        message:
          "当前已启用非对称 JWT_PRIVATE_KEY 且保留了对称 JWT_SECRET/JWT_SECRET_PREVIOUS，处于 HS256 平滑迁移期；待存量会话自然过期后请及时移除对称密钥",
      });
    }
  } else if (requireUserSecret && !jwtPrivateKeyRaw) {
    if (!jwtSecret || jwtSecret.length < 32) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "JWT_SECRET_TOO_SHORT",
        field: "JWT_SECRET",
        message: "JWT_SECRET 未配置或长度不足 32 字节，请使用高熵随机密钥",
      });
    } else if (isWeakOrPlaceholderSecret(jwtSecret)) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "JWT_SECRET_PLACEHOLDER",
        field: "JWT_SECRET",
        message:
          "JWT_SECRET 命中示例或开发占位词，上线前务必替换为随机高熵密钥（可运行 pnpm project:init 生成）",
      });
    }
  }

  // 1.5 门户历史对称密钥 JWT_SECRET_PREVIOUS 强度与重复告警
  if (jwtSecretPreviousList.length > 0) {
    if (jwtSecretPreviousList.some((item) => isWeakOrPlaceholderSecret(item))) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "JWT_SECRET_PREVIOUS_WEAK",
        field: "JWT_SECRET_PREVIOUS",
        message:
          "JWT_SECRET_PREVIOUS 包含长度不足 32 字节或命中占位词的弱密钥，请检查历史密钥列表",
      });
    }
    if (jwtSecret && jwtSecretPreviousList.includes(jwtSecret)) {
      warnings.push({
        code: "JWT_SECRET_PREVIOUS_DUPLICATES_CURRENT",
        field: "JWT_SECRET_PREVIOUS",
        message:
          "JWT_SECRET_PREVIOUS 中包含与当前主 JWT_SECRET 相同的密钥，请及时清理冗余旧密钥",
      });
    }
  }

  // 2. 管理后台 ADMIN_JWT_SECRET 与 ADMIN_JWT_SECRET_PREVIOUS 强度、占位词及密钥隔离检查
  const hasAdminSecretKey =
    options?.requireAdminSecret === true ||
    Object.prototype.hasOwnProperty.call(env, "ADMIN_JWT_SECRET");
  const adminJwtSecret = env.ADMIN_JWT_SECRET?.trim() ?? "";
  const adminJwtSecretPreviousList = parseSecretList(
    env.ADMIN_JWT_SECRET_PREVIOUS
  );

  if (hasAdminSecretKey) {
    if (!adminJwtSecret || adminJwtSecret.length < 32) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_TOO_SHORT",
        field: "ADMIN_JWT_SECRET",
        message:
          "ADMIN_JWT_SECRET 未配置或长度不足 32 字节，请使用与 JWT_SECRET 独立的高熵随机密钥",
      });
    } else if (isWeakOrPlaceholderSecret(adminJwtSecret)) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_PLACEHOLDER",
        field: "ADMIN_JWT_SECRET",
        message:
          "ADMIN_JWT_SECRET 命中示例或开发占位词，上线前务必替换为随机高熵密钥",
      });
    } else if (
      (jwtSecret && adminJwtSecret === jwtSecret) ||
      jwtSecretPreviousList.includes(adminJwtSecret)
    ) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_SAME_AS_USER",
        field: "ADMIN_JWT_SECRET",
        message:
          "生产环境严禁 ADMIN_JWT_SECRET 与 JWT_SECRET 或 JWT_SECRET_PREVIOUS 相同，请为管理后台配置完全独立的签名密钥",
      });
    }
  }

  if (adminJwtSecretPreviousList.length > 0) {
    if (
      adminJwtSecretPreviousList.some((item) => isWeakOrPlaceholderSecret(item))
    ) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_PREVIOUS_WEAK",
        field: "ADMIN_JWT_SECRET_PREVIOUS",
        message:
          "ADMIN_JWT_SECRET_PREVIOUS 包含长度不足 32 字节或命中占位词的弱密钥，请检查历史密钥列表",
      });
    }
    if (
      adminJwtSecretPreviousList.some(
        (item) =>
          (jwtSecret && item === jwtSecret) ||
          jwtSecretPreviousList.includes(item)
      )
    ) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_PREVIOUS_SAME_AS_USER",
        field: "ADMIN_JWT_SECRET_PREVIOUS",
        message:
          "严禁 ADMIN_JWT_SECRET_PREVIOUS 与门户 JWT_SECRET 或 JWT_SECRET_PREVIOUS 相同，必须保持双端密钥物理隔离",
      });
    }
    if (adminJwtSecret && adminJwtSecretPreviousList.includes(adminJwtSecret)) {
      warnings.push({
        code: "ADMIN_JWT_SECRET_PREVIOUS_DUPLICATES_CURRENT",
        field: "ADMIN_JWT_SECRET_PREVIOUS",
        message:
          "ADMIN_JWT_SECRET_PREVIOUS 中包含与当前主 ADMIN_JWT_SECRET 相同的密钥，请及时清理冗余旧密钥",
      });
    }
  }

  // 3. DATABASE_URL 模式检查
  const databaseUrl = env.DATABASE_URL?.trim() ?? "";
  if (!databaseUrl) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "DATABASE_URL_MISSING",
      field: "DATABASE_URL",
      message: "未配置 DATABASE_URL 数据库连接地址",
    });
  } else if (databaseUrl.startsWith("pglite://")) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "PRODUCTION_PGLITE_FORBIDDEN",
      field: "DATABASE_URL",
      message:
        "生产环境严禁使用嵌入式 pglite://，请配置 PostgreSQL 19（postgresql://...）",
    });
  } else if (
    !databaseUrl.startsWith("postgres://") &&
    !databaseUrl.startsWith("postgresql://")
  ) {
    errors.push({
      code: "DATABASE_URL_INVALID",
      field: "DATABASE_URL",
      message: "DATABASE_URL 协议不受支持，仅允许 postgresql:// 或 postgres://",
    });
  }

  // 4. REDIS_URL 多实例扩容提示
  const redisUrl = env.REDIS_URL?.trim() ?? "";
  if (!redisUrl || redisUrl === "memory") {
    warnings.push({
      code: "REDIS_MEMORY_MODE",
      field: "REDIS_URL",
      message:
        "当前缓存处于单机内存模式（REDIS_URL=memory）；生产多副本水平扩容请接入 Redis 7",
    });
  }

  // 5. 会话 Cookie 隔离检查与集中式运行时配置格式校验
  const portalCookieName = env.SESSION_COOKIE_NAME?.trim() || AUTH_COOKIE_NAME;
  const adminCookieName =
    env.ADMIN_SESSION_COOKIE_NAME?.trim() || ADMIN_AUTH_COOKIE_NAME;
  if (portalCookieName === adminCookieName) {
    errors.push({
      code: "SESSION_COOKIE_NAME_CONFLICT",
      field: "ADMIN_SESSION_COOKIE_NAME",
      message:
        "SESSION_COOKIE_NAME 与 ADMIN_SESSION_COOKIE_NAME 不能相同，必须保持门户与管理后台会话 Cookie 物理隔离",
    });
  }

  const parsedEnv = safeParseServerEnv(env);
  if (!parsedEnv.success) {
    for (const issue of parsedEnv.error.issues) {
      errors.push({
        code: "SERVER_ENV_INVALID",
        field: issue.path.join(".") || "ENV",
        message: issue.message,
      });
    }
  } else if (env === process.env) {
    // 当直接预检当前进程环境变量时同步触发 getServerEnv() 缓存校验
    try {
      getServerEnv();
    } catch (error) {
      errors.push({
        code: "SERVER_ENV_INVALID",
        field: "ENV",
        message:
          error instanceof Error ? error.message : "服务端运行时环境变量格式无效",
      });
    }
  }

  // 5.5 校验 ALLOWED_ORIGINS 配置项合法性（非法项运行时已忽略，预检显式告警防误配）
  const allowedOriginsInspection = inspectAllowedOrigins(env.ALLOWED_ORIGINS);
  if (allowedOriginsInspection.invalid.length > 0) {
    warnings.push({
      code: "ALLOWED_ORIGINS_INVALID",
      field: "ALLOWED_ORIGINS",
      message: `ALLOWED_ORIGINS 包含 ${allowedOriginsInspection.invalid.length} 项格式无效的来源（已自动忽略），请使用完整 http:// 或 https:// Origin`,
    });
  }

  // 6. 演示模式与 SMTP 占位词提醒
  if (
    isProduction &&
    (env.APP_DEMO_MODE?.trim().toLowerCase() === "true" ||
      env.NEXT_PUBLIC_APP_DEMO_MODE?.trim().toLowerCase() === "true")
  ) {
    warnings.push({
      code: "DEMO_MODE_ENABLED_IN_PRODUCTION",
      field: "APP_DEMO_MODE",
      message:
        "生产环境建议将 APP_DEMO_MODE 与 NEXT_PUBLIC_APP_DEMO_MODE 设为 false",
    });
  }

  if (
    isProduction &&
    hasAdminSecretKey &&
    (env.ADMIN_DEMO_MODE?.trim().toLowerCase() === "true" ||
      env.NEXT_PUBLIC_ADMIN_DEMO_MODE?.trim().toLowerCase() === "true")
  ) {
    warnings.push({
      code: "ADMIN_DEMO_MODE_ENABLED_IN_PRODUCTION",
      field: "ADMIN_DEMO_MODE",
      message:
        "生产环境建议将 ADMIN_DEMO_MODE 与 NEXT_PUBLIC_ADMIN_DEMO_MODE 设为 false",
    });
  }

  const smtpPass = env.SMTP_PASS?.trim().toLowerCase() ?? "";
  if (
    smtpPass &&
    (smtpPass.includes("replace-with") ||
      smtpPass.includes("your_smtp") ||
      smtpPass.includes("change_me"))
  ) {
    warnings.push({
      code: "SMTP_PASS_PLACEHOLDER",
      field: "SMTP_PASS",
      message: "检测到 SMTP_PASS 仍为模板占位值，验证码邮件发送将无法工作",
    });
  }

  // 7. Webhook SSRF 放宽开关生产态安全告警与显式加密密钥（含历史轮换密钥）强度校验
  const webhookAllowPrivateRaw =
    env.WEBHOOK_ALLOW_PRIVATE_URLS?.trim().toLowerCase() ?? "";
  if (
    isProduction &&
    (webhookAllowPrivateRaw === "true" ||
      webhookAllowPrivateRaw === "1" ||
      webhookAllowPrivateRaw === "yes")
  ) {
    warnings.push({
      code: "WEBHOOK_ALLOW_PRIVATE_URLS_IN_PRODUCTION",
      field: "WEBHOOK_ALLOW_PRIVATE_URLS",
      message:
        "生产环境已开启 WEBHOOK_ALLOW_PRIVATE_URLS=true，将允许 Webhook 访问 HTTP 与私有内网地址，存在 SSRF 风险",
    });
  }

  const webhookEncryptionKey = env.WEBHOOK_ENCRYPTION_KEY?.trim() ?? "";
  if (webhookEncryptionKey && isWeakOrPlaceholderSecret(webhookEncryptionKey)) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "WEBHOOK_ENCRYPTION_KEY_WEAK",
      field: "WEBHOOK_ENCRYPTION_KEY",
      message:
        "WEBHOOK_ENCRYPTION_KEY 长度不足 32 字节或命中占位弱密钥，请替换为随机高熵密钥",
    });
  }

  const webhookEncryptionPreviousList = parseSecretList(
    env.WEBHOOK_ENCRYPTION_KEY_PREVIOUS
  );
  if (webhookEncryptionPreviousList.length > 0) {
    if (
      webhookEncryptionPreviousList.some((item) =>
        isWeakOrPlaceholderSecret(item)
      )
    ) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "WEBHOOK_ENCRYPTION_KEY_PREVIOUS_WEAK",
        field: "WEBHOOK_ENCRYPTION_KEY_PREVIOUS",
        message:
          "WEBHOOK_ENCRYPTION_KEY_PREVIOUS 包含长度不足 32 字节或命中占位词的弱密钥，请检查历史密钥列表",
      });
    }
    if (
      webhookEncryptionKey &&
      webhookEncryptionPreviousList.includes(webhookEncryptionKey)
    ) {
      warnings.push({
        code: "WEBHOOK_ENCRYPTION_KEY_PREVIOUS_DUPLICATES_CURRENT",
        field: "WEBHOOK_ENCRYPTION_KEY_PREVIOUS",
        message:
          "WEBHOOK_ENCRYPTION_KEY_PREVIOUS 中包含与当前主 WEBHOOK_ENCRYPTION_KEY 相同的密钥，请及时清理旧密钥配置",
      });
    }
  }

  // 8. Prometheus 指标 Bearer 鉴权主令牌与历史轮换令牌强度检查
  const metricsBearerToken = env.METRICS_BEARER_TOKEN?.trim() ?? "";
  if (metricsBearerToken && isWeakOrPlaceholderSecret(metricsBearerToken)) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "METRICS_BEARER_TOKEN_WEAK",
      field: "METRICS_BEARER_TOKEN",
      message:
        "METRICS_BEARER_TOKEN 长度不足 32 字节或命中占位弱密钥，请使用高熵随机令牌",
    });
  }

  const metricsBearerPreviousList = parseSecretList(
    env.METRICS_BEARER_TOKEN_PREVIOUS
  );
  if (metricsBearerPreviousList.length > 0) {
    if (
      metricsBearerPreviousList.some((item) => isWeakOrPlaceholderSecret(item))
    ) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "METRICS_BEARER_TOKEN_PREVIOUS_WEAK",
        field: "METRICS_BEARER_TOKEN_PREVIOUS",
        message:
          "METRICS_BEARER_TOKEN_PREVIOUS 包含长度不足 32 字节或命中占位词的弱令牌，请检查历史令牌列表",
      });
    }
    if (
      metricsBearerToken &&
      metricsBearerPreviousList.includes(metricsBearerToken)
    ) {
      warnings.push({
        code: "METRICS_BEARER_TOKEN_PREVIOUS_DUPLICATES_CURRENT",
        field: "METRICS_BEARER_TOKEN_PREVIOUS",
        message:
          "METRICS_BEARER_TOKEN_PREVIOUS 中包含与当前主 METRICS_BEARER_TOKEN 相同的令牌，请及时清理旧令牌配置",
      });
    }
    if (!metricsBearerToken) {
      warnings.push({
        code: "METRICS_BEARER_TOKEN_PREVIOUS_ORPHANED",
        field: "METRICS_BEARER_TOKEN_PREVIOUS",
        message:
          "已配置 METRICS_BEARER_TOKEN_PREVIOUS 但未配置主 METRICS_BEARER_TOKEN，指标端点保持禁用状态，建议清理残留旧令牌",
      });
    }
  }

  // 9. HTTPS 反向代理 TRUST_PROXY 启发式检查（防范代理后全员共享 127.0.0.1 限流桶与 CSRF 失配）
  const appBaseUrl = env.APP_BASE_URL?.trim().toLowerCase() ?? "";
  const isTrustProxy = parsedEnv.success
    ? parsedEnv.data.TRUST_PROXY
    : ["true", "1", "yes"].includes(
        env.TRUST_PROXY?.trim().toLowerCase() ?? ""
      );
  if (isProduction && appBaseUrl.startsWith("https://") && !isTrustProxy) {
    warnings.push({
      code: "HTTPS_WITHOUT_TRUST_PROXY",
      field: "TRUST_PROXY",
      message:
        "生产环境 APP_BASE_URL 为 https:// 但未开启 TRUST_PROXY=true；若应用部署于反向代理后，务必开启以免客户端 IP 退化为 127.0.0.1 或触发 CSRF 失配",
    });
  }

  // 10. 初始超管默认/弱口令残留告警
  const adminInitPass = env.ADMIN_INIT_PASSWORD?.trim() ?? "";
  const adminInitLower = adminInitPass.toLowerCase();
  if (
    isProduction &&
    adminInitPass &&
    (adminInitPass === "AdminPass123!" ||
      adminInitPass.length < 8 ||
      adminInitLower.includes("replace-with") ||
      adminInitLower.includes("change_me") ||
      adminInitLower.includes("change-me"))
  ) {
    warnings.push({
      code: "ADMIN_INIT_PASSWORD_DEFAULT",
      field: "ADMIN_INIT_PASSWORD",
      message:
        "检测到生产环境 ADMIN_INIT_PASSWORD 为默认或弱口令，请立即替换并在初始化后移除",
    });
  }

  return {
    ok: errors.length === 0,
    isProduction,
    errors,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

function formatIssuesForLog(
  issues: readonly PreflightIssue[]
): Array<{ rule: string; field: string; message: string }> {
  return issues.map((item) => ({
    rule: item.code,
    field: item.field,
    message: item.message,
  }));
}

function main(): void {
  const rootDir = findWorkspaceRoot();
  loadEnv({ path: path.join(rootDir, ".env.local") });
  loadEnv({ path: path.join(rootDir, ".env") });

  const report = runProductionPreflight(process.env, {
    requireAdminSecret: true,
  });

  if (report.errors.length > 0) {
    logger.error("env/check", "环境变量预检发现阻断项", {
      isProduction: report.isProduction,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
      errors: formatIssuesForLog(report.errors),
      warnings: formatIssuesForLog(report.warnings),
    });
    process.exit(1);
  }

  if (report.warnings.length > 0) {
    logger.warn("env/check", "环境变量预检通过（含非阻断生产建议）", {
      isProduction: report.isProduction,
      warningCount: report.warnings.length,
      warnings: formatIssuesForLog(report.warnings),
    });
    return;
  }

  logger.info("env/check", "环境变量生产预检全部通过", {
    isProduction: report.isProduction,
  });
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("config/preflight.ts");

if (isDirectExecution) {
  main();
}
