import type { CryptoKey, JWK, JSONWebKeySet } from "jose";
import { decodeProtectedHeader } from "jose/decode/protected_header";
import { calculateJwkThumbprint } from "jose/jwk/thumbprint";
import { createLocalJWKSet } from "jose/jwks/local";
import { SignJWT } from "jose/jwt/sign";
import { jwtVerify } from "jose/jwt/verify";
import { exportJWK } from "jose/key/export";
import { importJWK, importPKCS8, importSPKI } from "jose/key/import";

/** 默认门户会话 Cookie 名称（保留导出以兼容旧引用；运行时优先使用 getAuthCookieName()） */
export const AUTH_COOKIE_NAME = "portal_session";

/** 默认管理后台会话 Cookie 名称（运行时优先使用 getAdminAuthCookieName()） */
export const ADMIN_AUTH_COOKIE_NAME = "admin_session";

/** 门户会话 JWT 标准受众声明（用于与管理后台 aud="admin" 双向隔离） */
export const PORTAL_JWT_AUDIENCE = "portal";

/** 支持的非对称 JWT 签名算法 */
export type JwtAsymmetricAlg = "EdDSA" | "RS256";

/** 支持的全部 JWT 签名算法 */
export type JwtSigningAlg = "HS256" | JwtAsymmetricAlg;

const COOKIE_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const DEFAULT_EXPIRES_IN = "24h";
const DEFAULT_EXPIRES_SECONDS = 86_400;
const DEV_FALLBACK_JWT_SECRET =
  "dev-fallback-jwt-secret-key-at-least-32-bytes-long";
const DEV_FALLBACK_ADMIN_JWT_SECRET =
  "dev-fallback-admin-jwt-secret-key-at-least-32-bytes";

const WEAK_SECRET_PATTERNS = [
  "replace-with",
  "dev-local",
  "dev-fallback",
  "change-me",
  "change_me",
  "example-secret",
  "your-secret",
] as const;

const REPEATED_CHAR_PATTERN = /^(.)\1+$/;
const PEM_BLOCK_PATTERN =
  /-----BEGIN (PUBLIC|PRIVATE) KEY-----[\s\S]*?-----END \1 KEY-----/g;
const BASE64_LIKE_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const MAX_KEY_CACHE_ENTRIES = 32;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

/** 检测密钥是否过短、低熵（单字符重复）或命中模板/开发占位词（Edge 安全） */
export function isWeakOrPlaceholderSecret(
  secret: string | undefined | null
): boolean {
  const trimmed = secret?.trim() ?? "";
  if (trimmed.length < 32) {
    return true;
  }
  if (REPEATED_CHAR_PATTERN.test(trimmed)) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return WEAK_SECRET_PATTERNS.some((pattern) => lower.includes(pattern));
}

/** 解析逗号分隔的密钥/令牌列表（自动去空白、去空项、去重并保持原始顺序，Edge 安全） */
export function parseSecretList(raw: string | undefined | null): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/** 纯 Edge 安全的链路 X-Request-Id 解析器（零 Node 依赖，供双端 middleware.ts 复用） */
export function resolveEdgeRequestId(
  request: Pick<Request, "headers">
): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && SAFE_REQUEST_ID_PATTERN.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

/** 按指定环境变量读取合规 Cookie 名称（Edge 与 Node 运行时通用） */
export function getCookieNameFromEnv(envKey: string, fallback: string): string {
  const configured = process.env[envKey]?.trim();
  if (configured && COOKIE_NAME_PATTERN.test(configured)) {
    return configured;
  }
  return fallback;
}

/**
 * 动态读取门户项目的会话 Cookie 名称（Edge 与 Node 运行时通用）
 * 多项目共享主域名部署时，通过环境变量 SESSION_COOKIE_NAME 隔离 Cookie 防止串号
 */
export function getAuthCookieName(): string {
  return getCookieNameFromEnv("SESSION_COOKIE_NAME", AUTH_COOKIE_NAME);
}

/**
 * 动态读取管理后台的会话 Cookie 名称（Edge 与 Node 运行时通用）
 * 与用户门户 Cookie 物理隔离，防止同域名会话串号
 */
export function getAdminAuthCookieName(): string {
  return getCookieNameFromEnv(
    "ADMIN_SESSION_COOKIE_NAME",
    ADMIN_AUTH_COOKIE_NAME
  );
}

/** 门户 JWT 会话载荷契约（精简无状态，支撑 0 查库路由守卫） */
export interface SessionPayload {
  /** 主体主键 UUIDv7 */
  sub: string;
  /** 会话版本号，用于修改密码后一键踢下线旧端 */
  ver: number;
  /** Token 唯一标识，用于登出即时加入 Redis 黑名单 */
  jti: string;
  /** 签发时间戳（秒） */
  iat: number;
  /** 过期时间戳（秒） */
  exp: number;
}

/** 通用参数化 JWT 载荷契约（支持受众 aud 与角色 role 声明） */
export interface JwtTokenPayload extends SessionPayload {
  aud?: string;
  role?: string;
}

export interface SignedSessionToken {
  token: string;
  jti: string;
  expiresInSeconds: number;
}

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax" | "strict";
  path: "/";
  secure: boolean;
  maxAge: number;
}

/** 严格脱敏后的门户公开 JWK 结构（仅白名单公开字段，零私钥泄漏） */
export interface PortalPublicJwk {
  kty: string;
  use: "sig";
  alg: JwtAsymmetricAlg;
  kid: string;
  crv?: string;
  x?: string;
  n?: string;
  e?: string;
}

/** 门户 JWKS 公钥发现端点响应契约 */
export interface PortalPublicJwks {
  keys: PortalPublicJwk[];
}

/** JWT 签名运行态脱敏摘要（供健康诊断、管理后台总览与运维排障使用，零密钥泄露） */
export interface JwtSigningStatus {
  mode: "hs256" | "asymmetric";
  alg: JwtSigningAlg;
  activeKid: string | null;
  previousSymmetricCount: number;
  previousAsymmetricCount: number;
  jwksEnabled: boolean;
}

export interface SignJwtTokenParams {
  subject: string;
  sessionVersion: number;
  secretEnvKey?: string;
  audience?: string;
  role?: string;
  expiresInEnvKey?: string;
  defaultExpiresIn?: string;
  expiresInSeconds?: number;
  /** 可选非对称私钥环境变量名（如 "JWT_PRIVATE_KEY"） */
  privateKeyEnvKey?: string;
  /** 可选轮换旧公钥环境变量名（如 "JWT_PUBLIC_KEYS_PREVIOUS"） */
  previousPublicKeysEnvKey?: string;
  /** 可选显式密钥标识 kid 环境变量名（如 "JWT_KEY_ID"） */
  keyIdEnvKey?: string;
  /** 可选签名算法约束环境变量名（如 "JWT_SIGNING_ALG"） */
  signingAlgEnvKey?: string;
  /** 可选签发者 iss 环境变量名（如 "JWT_ISSUER"） */
  issuerEnvKey?: string;
}

export interface VerifyJwtTokenOptions {
  secretEnvKey?: string;
  /** 可选旧对称密钥环境变量名（secretEnvKey === "JWT_SECRET" 时默认 "JWT_SECRET_PREVIOUS"） */
  previousSecretEnvKey?: string;
  audience?: string;
  requireRole?: boolean;
  /** 可选非对称私钥环境变量名（如 "JWT_PRIVATE_KEY"） */
  privateKeyEnvKey?: string;
  /** 可选轮换旧公钥环境变量名（如 "JWT_PUBLIC_KEYS_PREVIOUS"） */
  previousPublicKeysEnvKey?: string;
  /** 可选显式密钥标识 kid 环境变量名（如 "JWT_KEY_ID"） */
  keyIdEnvKey?: string;
  /** 可选签名算法约束环境变量名（如 "JWT_SIGNING_ALG"） */
  signingAlgEnvKey?: string;
  /** 可选签发者 iss 环境变量名（如 "JWT_ISSUER"） */
  issuerEnvKey?: string;
}

export interface BuildCookieOptionsParams {
  maxAgeSeconds?: number;
  expiresInEnvKey?: string;
  defaultExpiresIn?: string;
  request?: Request;
  sameSite?: "lax" | "strict";
}

interface ResolvedPublicKeyEntry {
  jwk: PortalPublicJwk;
  verifyKey: CryptoKey;
  dedupeKey: string;
}

interface ResolvedActiveAsymmetricKey extends ResolvedPublicKeyEntry {
  alg: JwtAsymmetricAlg;
  signingKey: CryptoKey;
}

const activeKeyCache = new Map<string, ResolvedActiveAsymmetricKey>();
const previousPublicKeysCache = new Map<string, ResolvedPublicKeyEntry[]>();

function setBoundedCache<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.size >= MAX_KEY_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function parseDurationString(value: string): number | null {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  if (/^\d+$/.test(normalized)) {
    const parsed = Number.parseInt(normalized, 10);
    return parsed > 0 ? parsed : null;
  }

  const match = /^(\d+)([smhd])$/.exec(normalized);
  if (!match) {
    return null;
  }

  const amount = Number.parseInt(match[1], 10);
  if (amount <= 0) {
    return null;
  }

  const unitSeconds: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3_600,
    d: 86_400,
  };

  return amount * (unitSeconds[match[2]] ?? 1);
}

/** 解析有效期配置字符串（如 24h、12h、30m、7d、3600s）为秒数；空串或非法值优先回退 defaultExpiresIn */
export function parseExpiresInSeconds(
  rawValue?: string,
  defaultExpiresIn = DEFAULT_EXPIRES_IN
): number {
  const trimmedRaw = rawValue?.trim();
  if (trimmedRaw) {
    const parsed = parseDurationString(trimmedRaw);
    if (parsed !== null) {
      return parsed;
    }
  } else if (
    rawValue === undefined &&
    defaultExpiresIn === DEFAULT_EXPIRES_IN
  ) {
    const envRaw = process.env.JWT_EXPIRES_IN?.trim();
    if (envRaw) {
      const parsedEnv = parseDurationString(envRaw);
      if (parsedEnv !== null) {
        return parsedEnv;
      }
    }
  }

  const parsedDefault = parseDurationString(defaultExpiresIn);
  return parsedDefault ?? DEFAULT_EXPIRES_SECONDS;
}

function resolveDevFallbackSecret(secretEnvKey: string): string {
  if (secretEnvKey === "JWT_SECRET") {
    return DEV_FALLBACK_JWT_SECRET;
  }
  if (secretEnvKey === "ADMIN_JWT_SECRET") {
    return DEV_FALLBACK_ADMIN_JWT_SECRET;
  }
  return `dev-fallback-${secretEnvKey.toLowerCase()}-secret-at-least-32-bytes`;
}

function getJwtSecretBytes(
  secretEnvKey = "JWT_SECRET",
  env: NodeJS.ProcessEnv = process.env
): Uint8Array {
  const configured = env[secretEnvKey]?.trim();
  if (configured && configured.length >= 32) {
    if (
      env.NODE_ENV === "production" &&
      isWeakOrPlaceholderSecret(configured)
    ) {
      throw new Error(
        `生产环境严禁使用弱密钥或模板占位 ${secretEnvKey}，请替换为随机高熵密钥`
      );
    }
    return textEncoder.encode(configured);
  }

  if (env.NODE_ENV === "production") {
    throw new Error(
      `生产环境必须配置至少 32 字节长度的 ${secretEnvKey} 环境变量`
    );
  }

  return textEncoder.encode(
    configured || resolveDevFallbackSecret(secretEnvKey)
  );
}

function resolvePreviousSecretEnvKey(
  secretEnvKey: string,
  explicitPreviousKey?: string
): string | undefined {
  if (explicitPreviousKey !== undefined) {
    return explicitPreviousKey.trim() || undefined;
  }
  return secretEnvKey === "JWT_SECRET" ? "JWT_SECRET_PREVIOUS" : undefined;
}

/**
 * 构建 HS256 对称验签密钥环（主密钥在前，依次尝试历史密钥）：
 * - 当已配置非对称 JWT_PRIVATE_KEY 且未显式配置对称主/旧密钥时，返回空数组（绝不回退开发占位密钥）
 */
function getSymmetricVerifySecrets(params: {
  secretEnvKey: string;
  previousSecretEnvKey?: string;
  hasAsymmetricPrivateKey: boolean;
  env?: NodeJS.ProcessEnv;
}): Uint8Array[] {
  const env = params.env ?? process.env;
  const isProduction = env.NODE_ENV === "production";
  const previousSecrets = params.previousSecretEnvKey
    ? parseSecretList(env[params.previousSecretEnvKey])
    : [];

  if (params.hasAsymmetricPrivateKey) {
    const primaryRaw = env[params.secretEnvKey]?.trim() ?? "";
    const candidates = [
      ...(primaryRaw ? [primaryRaw] : []),
      ...previousSecrets.filter((item) => item !== primaryRaw),
    ];
    if (candidates.length === 0) {
      return [];
    }
    const filtered = isProduction
      ? candidates.filter((item) => !isWeakOrPlaceholderSecret(item))
      : candidates;
    return filtered.map((item) => textEncoder.encode(item));
  }

  const primaryBytes = getJwtSecretBytes(params.secretEnvKey, env);
  const primaryRaw = env[params.secretEnvKey]?.trim() ?? "";
  const extraSecrets = previousSecrets.filter((item) => {
    if (item === primaryRaw) {
      return false;
    }
    return !(isProduction && isWeakOrPlaceholderSecret(item));
  });

  return [primaryBytes, ...extraSecrets.map((item) => textEncoder.encode(item))];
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
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return textDecoder.decode(bytes);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConfiguredSigningAlg(
  rawAlg: string | undefined
): JwtSigningAlg | undefined {
  const trimmed = rawAlg?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed === "HS256" || trimmed === "EdDSA" || trimmed === "RS256") {
    return trimmed;
  }
  throw new Error(
    `JWT_SIGNING_ALG 配置不受支持（当前值：${trimmed}），仅允许 HS256、EdDSA 或 RS256`
  );
}

function clonePublicJwk(jwk: PortalPublicJwk): PortalPublicJwk {
  return { ...jwk };
}

/** 严格白名单构造脱敏公钥 JWK（彻底剥离 d/p/q/dp/dq/qi/oth/k 等私钥或对称字段） */
async function buildSanitizedPublicEntry(params: {
  exportedJwk: JWK;
  alg: JwtAsymmetricAlg;
  explicitKid?: string;
}): Promise<ResolvedPublicKeyEntry> {
  const { exportedJwk, alg } = params;
  const trimmedKid = params.explicitKid?.trim() || undefined;

  if (alg === "EdDSA") {
    if (
      exportedJwk.kty !== "OKP" ||
      exportedJwk.crv !== "Ed25519" ||
      typeof exportedJwk.x !== "string" ||
      !exportedJwk.x
    ) {
      throw new Error("EdDSA 公钥格式无效，必须为 OKP/Ed25519 密钥");
    }
    const basePublic: JWK = {
      kty: "OKP",
      crv: "Ed25519",
      x: exportedJwk.x,
    };
    const thumbprint = await calculateJwkThumbprint(basePublic, "sha256");
    const kid = trimmedKid ?? thumbprint;
    const jwk: PortalPublicJwk = {
      kty: "OKP",
      crv: "Ed25519",
      x: exportedJwk.x,
      use: "sig",
      alg: "EdDSA",
      kid,
    };
    const verifyKey = (await importJWK(jwk, "EdDSA")) as CryptoKey;
    return {
      jwk,
      verifyKey,
      dedupeKey: `${kid}|${thumbprint}`,
    };
  }

  if (
    exportedJwk.kty !== "RSA" ||
    typeof exportedJwk.n !== "string" ||
    !exportedJwk.n ||
    typeof exportedJwk.e !== "string" ||
    !exportedJwk.e
  ) {
    throw new Error("RS256 公钥格式无效，必须为合法的 RSA 密钥");
  }
  const basePublic: JWK = {
    kty: "RSA",
    n: exportedJwk.n,
    e: exportedJwk.e,
  };
  const thumbprint = await calculateJwkThumbprint(basePublic, "sha256");
  const kid = trimmedKid ?? thumbprint;
  const jwk: PortalPublicJwk = {
    kty: "RSA",
    n: exportedJwk.n,
    e: exportedJwk.e,
    use: "sig",
    alg: "RS256",
    kid,
  };
  const verifyKey = (await importJWK(jwk, "RS256")) as CryptoKey;
  return {
    jwk,
    verifyKey,
    dedupeKey: `${kid}|${thumbprint}`,
  };
}

async function importPrivateKeyFromPem(
  pem: string,
  expectedAlg?: JwtAsymmetricAlg
): Promise<{ signingKey: CryptoKey; exportedJwk: JWK; alg: JwtAsymmetricAlg }> {
  const candidates: JwtAsymmetricAlg[] = expectedAlg
    ? [expectedAlg]
    : ["EdDSA", "RS256"];

  for (const alg of candidates) {
    try {
      const signingKey = await importPKCS8(pem, alg, { extractable: true });
      const exportedJwk = await exportJWK(signingKey);
      if (
        (alg === "EdDSA" &&
          exportedJwk.kty === "OKP" &&
          exportedJwk.crv === "Ed25519") ||
        (alg === "RS256" && exportedJwk.kty === "RSA")
      ) {
        return { signingKey, exportedJwk, alg };
      }
    } catch {
      // 尝试下一候选算法
    }
  }

  if (expectedAlg) {
    throw new Error(
      `JWT_PRIVATE_KEY 无法按 ${expectedAlg} 导入，请确认私钥格式为 PKCS#8 且与 JWT_SIGNING_ALG 匹配`
    );
  }
  throw new Error(
    "JWT_PRIVATE_KEY 解析失败，仅支持 Ed25519（EdDSA）或 RSA（RS256）PKCS#8 私钥"
  );
}

async function importPrivateKeyFromJwkObject(
  rawObj: Record<string, unknown>,
  expectedAlg?: JwtAsymmetricAlg
): Promise<{ signingKey: CryptoKey; exportedJwk: JWK; alg: JwtAsymmetricAlg }> {
  const kty = rawObj.kty;
  let inferredAlg: JwtAsymmetricAlg;

  if (kty === "OKP") {
    if (
      rawObj.crv !== "Ed25519" ||
      typeof rawObj.x !== "string" ||
      !rawObj.x ||
      typeof rawObj.d !== "string" ||
      !rawObj.d
    ) {
      throw new Error(
        "JWT_PRIVATE_KEY JWK 格式无效：OKP 私钥必须包含 crv=Ed25519、x 与私钥分量 d"
      );
    }
    inferredAlg = "EdDSA";
  } else if (kty === "RSA") {
    if (
      typeof rawObj.n !== "string" ||
      !rawObj.n ||
      typeof rawObj.e !== "string" ||
      !rawObj.e ||
      typeof rawObj.d !== "string" ||
      !rawObj.d
    ) {
      throw new Error(
        "JWT_PRIVATE_KEY JWK 格式无效：RSA 私钥必须包含 n、e 与私钥分量 d"
      );
    }
    inferredAlg = "RS256";
  } else {
    throw new Error(
      `JWT_PRIVATE_KEY 不支持 kty=${String(kty)}，仅允许 Ed25519（OKP）或 RSA 非对称私钥`
    );
  }

  if (
    typeof rawObj.alg === "string" &&
    rawObj.alg.trim() &&
    rawObj.alg.trim() !== inferredAlg
  ) {
    throw new Error(
      `JWT_PRIVATE_KEY 内置 alg=${rawObj.alg} 与密钥类型推导算法（${inferredAlg}）冲突`
    );
  }

  if (expectedAlg && expectedAlg !== inferredAlg) {
    throw new Error(
      `JWT_SIGNING_ALG=${expectedAlg} 与 JWT_PRIVATE_KEY 密钥类型（${inferredAlg}）不匹配`
    );
  }

  const importableJwk: JWK = { ...(rawObj as JWK), alg: inferredAlg };
  delete importableJwk.key_ops;
  delete importableJwk.use;

  const imported = await importJWK(importableJwk, inferredAlg, {
    extractable: true,
  });
  if (imported instanceof Uint8Array) {
    throw new Error("JWT_PRIVATE_KEY 不能为对称密钥，请配置非对称私钥");
  }
  const exportedJwk = await exportJWK(imported);
  return { signingKey: imported, exportedJwk, alg: inferredAlg };
}

/** 自适应解析非对称私钥（支持 PKCS#8 PEM / 转义单行 PEM / Base64 PEM / JWK JSON / Base64url JWK） */
async function parseActivePrivateKeyMaterial(
  rawPrivateKey: string,
  configuredAlg: JwtSigningAlg | undefined,
  configuredKid: string | undefined
): Promise<ResolvedActiveAsymmetricKey> {
  if (configuredAlg === "HS256") {
    throw new Error(
      "已配置非对称 JWT_PRIVATE_KEY，但 JWT_SIGNING_ALG 显式指定为 HS256，二者冲突"
    );
  }

  const trimmed = rawPrivateKey.trim();
  const normalizedPem = normalizePemNewlines(trimmed);

  let parsedKey: {
    signingKey: CryptoKey;
    exportedJwk: JWK;
    alg: JwtAsymmetricAlg;
  };

  if (trimmed.startsWith("{")) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch {
      throw new Error("JWT_PRIVATE_KEY 不是合法的 JWK JSON 格式");
    }
    if (!isRecord(parsedJson)) {
      throw new Error("JWT_PRIVATE_KEY JWK 必须为 JSON 对象");
    }
    parsedKey = await importPrivateKeyFromJwkObject(parsedJson, configuredAlg);
  } else if (normalizedPem.includes("-----BEGIN PRIVATE KEY-----")) {
    parsedKey = await importPrivateKeyFromPem(normalizedPem, configuredAlg);
  } else if (normalizedPem.includes("-----BEGIN PUBLIC KEY-----")) {
    throw new Error(
      "JWT_PRIVATE_KEY 必须配置私钥（PKCS#8 PEM 或私有 JWK），不能传入公钥"
    );
  } else {
    const decoded = tryDecodeBase64Utf8(trimmed);
    if (!decoded) {
      throw new Error(
        "JWT_PRIVATE_KEY 格式不受支持，请提供 PKCS#8 PEM、Base64 编码 PEM 或 JWK JSON"
      );
    }
    const decodedTrimmed = decoded.trim();
    const decodedPem = normalizePemNewlines(decodedTrimmed);
    if (decodedTrimmed.startsWith("{")) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(decodedTrimmed);
      } catch {
        throw new Error("JWT_PRIVATE_KEY Base64url 解码后不是合法的 JWK JSON");
      }
      if (!isRecord(parsedJson)) {
        throw new Error("JWT_PRIVATE_KEY 解码后的 JWK 必须为 JSON 对象");
      }
      parsedKey = await importPrivateKeyFromJwkObject(
        parsedJson,
        configuredAlg
      );
    } else if (decodedPem.includes("-----BEGIN PRIVATE KEY-----")) {
      parsedKey = await importPrivateKeyFromPem(decodedPem, configuredAlg);
    } else {
      throw new Error(
        "JWT_PRIVATE_KEY 解码后既非 PKCS#8 PEM 亦非合法非对称 JWK"
      );
    }
  }

  const publicEntry = await buildSanitizedPublicEntry({
    exportedJwk: parsedKey.exportedJwk,
    alg: parsedKey.alg,
    explicitKid: configuredKid,
  });

  return {
    ...publicEntry,
    alg: parsedKey.alg,
    signingKey: parsedKey.signingKey,
  };
}

async function resolveActiveAsymmetricKey(params: {
  privateKeyEnvKey?: string;
  keyIdEnvKey?: string;
  signingAlgEnvKey?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<ResolvedActiveAsymmetricKey | null> {
  const env = params.env ?? process.env;
  const rawPrivateKey = params.privateKeyEnvKey
    ? env[params.privateKeyEnvKey]?.trim() ?? ""
    : "";
  const rawSigningAlg = params.signingAlgEnvKey
    ? env[params.signingAlgEnvKey]?.trim() ?? ""
    : "";
  const configuredAlg = parseConfiguredSigningAlg(rawSigningAlg);

  if (!rawPrivateKey) {
    if (configuredAlg === "EdDSA" || configuredAlg === "RS256") {
      throw new Error(
        `已配置 ${params.signingAlgEnvKey ?? "JWT_SIGNING_ALG"}=${configuredAlg}，但未配置对应的 ${params.privateKeyEnvKey ?? "JWT_PRIVATE_KEY"}`
      );
    }
    return null;
  }

  const rawKeyId = params.keyIdEnvKey
    ? env[params.keyIdEnvKey]?.trim() ?? ""
    : "";
  const fingerprint = [
    params.privateKeyEnvKey ?? "",
    rawPrivateKey,
    params.keyIdEnvKey ?? "",
    rawKeyId,
    params.signingAlgEnvKey ?? "",
    rawSigningAlg,
  ].join("\u0000");

  const cached = activeKeyCache.get(fingerprint);
  if (cached) {
    return cached;
  }

  const resolved = await parseActivePrivateKeyMaterial(
    rawPrivateKey,
    configuredAlg,
    rawKeyId || undefined
  );
  setBoundedCache(activeKeyCache, fingerprint, resolved);
  return resolved;
}

async function parsePublicKeyFromJwkObject(
  rawObj: Record<string, unknown>
): Promise<ResolvedPublicKeyEntry> {
  const kty = rawObj.kty;
  let alg: JwtAsymmetricAlg;

  if (kty === "OKP") {
    if (
      rawObj.crv !== "Ed25519" ||
      typeof rawObj.x !== "string" ||
      !rawObj.x
    ) {
      throw new Error("历史公钥 JWK 格式无效：OKP 公钥必须包含 crv=Ed25519 与 x");
    }
    alg = "EdDSA";
  } else if (kty === "RSA") {
    if (
      typeof rawObj.n !== "string" ||
      !rawObj.n ||
      typeof rawObj.e !== "string" ||
      !rawObj.e
    ) {
      throw new Error("历史公钥 JWK 格式无效：RSA 公钥必须包含 n 与 e");
    }
    alg = "RS256";
  } else {
    throw new Error(
      `历史公钥集不支持 kty=${String(kty)}，仅允许 Ed25519（OKP）或 RSA 非对称公钥`
    );
  }

  if (
    typeof rawObj.alg === "string" &&
    rawObj.alg.trim() &&
    rawObj.alg.trim() !== alg
  ) {
    throw new Error(
      `历史公钥 JWK 的 alg=${rawObj.alg} 与密钥类型（${alg}）不匹配`
    );
  }

  const explicitKid =
    typeof rawObj.kid === "string" && rawObj.kid.trim()
      ? rawObj.kid.trim()
      : undefined;

  return buildSanitizedPublicEntry({
    exportedJwk: rawObj as JWK,
    alg,
    explicitKid,
  });
}

async function parsePublicKeyFromPemBlock(
  pem: string,
  kind: "PUBLIC" | "PRIVATE"
): Promise<ResolvedPublicKeyEntry> {
  const candidates: JwtAsymmetricAlg[] = ["EdDSA", "RS256"];
  for (const alg of candidates) {
    try {
      const key =
        kind === "PUBLIC"
          ? await importSPKI(pem, alg, { extractable: true })
          : await importPKCS8(pem, alg, { extractable: true });
      const exportedJwk = await exportJWK(key);
      if (
        (alg === "EdDSA" &&
          exportedJwk.kty === "OKP" &&
          exportedJwk.crv === "Ed25519") ||
        (alg === "RS256" && exportedJwk.kty === "RSA")
      ) {
        return buildSanitizedPublicEntry({ exportedJwk, alg });
      }
    } catch {
      // 尝试下一算法
    }
  }
  throw new Error(
    "JWT_PUBLIC_KEYS_PREVIOUS 中的 PEM 密钥解析失败，仅支持 Ed25519 或 RSA 的 SPKI/PKCS#8 PEM"
  );
}

async function parsePreviousPublicKeysRaw(
  raw: string
): Promise<ResolvedPublicKeyEntry[]> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }

  // 1. JSON 格式：单 JWK、JWK 数组或 {"keys":[...]} JWKS
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("JWT_PUBLIC_KEYS_PREVIOUS 不是合法的 JSON 格式");
    }

    let jwkList: unknown[];
    if (Array.isArray(parsed)) {
      jwkList = parsed;
    } else if (isRecord(parsed) && Array.isArray(parsed.keys)) {
      jwkList = parsed.keys;
    } else if (isRecord(parsed)) {
      jwkList = [parsed];
    } else {
      throw new Error("JWT_PUBLIC_KEYS_PREVIOUS JSON 结构不受支持");
    }

    const entries: ResolvedPublicKeyEntry[] = [];
    for (const item of jwkList) {
      if (!isRecord(item)) {
        throw new Error("JWT_PUBLIC_KEYS_PREVIOUS 中存在非对象的 JWK 条目");
      }
      entries.push(await parsePublicKeyFromJwkObject(item));
    }
    return entries;
  }

  // 2. PEM 格式：支持单个或多个 SPKI/PKCS#8 PEM（真实换行或单行 \n 转义）
  const normalizedPem = normalizePemNewlines(trimmed);
  const pemMatches = Array.from(normalizedPem.matchAll(PEM_BLOCK_PATTERN));
  if (pemMatches.length > 0) {
    const leftover = normalizedPem
      .replace(PEM_BLOCK_PATTERN, "")
      .replace(/[\s,;]+/g, "");
    if (leftover.length > 0) {
      throw new Error("JWT_PUBLIC_KEYS_PREVIOUS 包含无法识别的 PEM 残留片段");
    }
    const entries: ResolvedPublicKeyEntry[] = [];
    for (const match of pemMatches) {
      const kind = match[1] as "PUBLIC" | "PRIVATE";
      entries.push(await parsePublicKeyFromPemBlock(match[0], kind));
    }
    return entries;
  }

  // 3. Base64 / Base64url 编码的整体 JSON/JWKS/PEM
  const decoded = tryDecodeBase64Utf8(trimmed);
  if (decoded) {
    const decodedTrimmed = decoded.trim();
    if (
      decodedTrimmed.startsWith("{") ||
      decodedTrimmed.startsWith("[") ||
      normalizePemNewlines(decodedTrimmed).includes("-----BEGIN ")
    ) {
      return parsePreviousPublicKeysRaw(decodedTrimmed);
    }
  }

  // 4. 逗号分隔的多个 Base64/Base64url 编码条目
  if (trimmed.includes(",")) {
    const segments = trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length > 1) {
      const entries: ResolvedPublicKeyEntry[] = [];
      for (const segment of segments) {
        entries.push(...(await parsePreviousPublicKeysRaw(segment)));
      }
      return entries;
    }
  }

  throw new Error(
    "JWT_PUBLIC_KEYS_PREVIOUS 格式无效，请提供 JWK/JWKS JSON 或 SPKI/PKCS#8 PEM"
  );
}

function dedupePublicEntries(
  entries: readonly ResolvedPublicKeyEntry[]
): ResolvedPublicKeyEntry[] {
  const seenKey = new Set<string>();
  const seenKid = new Set<string>();
  const result: ResolvedPublicKeyEntry[] = [];
  for (const entry of entries) {
    if (seenKey.has(entry.dedupeKey) || seenKid.has(entry.jwk.kid)) {
      continue;
    }
    seenKey.add(entry.dedupeKey);
    seenKid.add(entry.jwk.kid);
    result.push(entry);
  }
  return result;
}

async function resolvePreviousPublicKeys(params: {
  previousPublicKeysEnvKey?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<ResolvedPublicKeyEntry[]> {
  const env = params.env ?? process.env;
  const raw = params.previousPublicKeysEnvKey
    ? env[params.previousPublicKeysEnvKey]?.trim() ?? ""
    : "";
  if (!raw) {
    return [];
  }

  const fingerprint = `${params.previousPublicKeysEnvKey ?? ""}\u0000${raw}`;
  const cached = previousPublicKeysCache.get(fingerprint);
  if (cached) {
    return cached;
  }

  const parsed = dedupePublicEntries(await parsePreviousPublicKeysRaw(raw));
  setBoundedCache(previousPublicKeysCache, fingerprint, parsed);
  return parsed;
}

function resolveSigningIssuer(params: {
  issuerEnvKey?: string;
  isAsymmetric: boolean;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = params.env ?? process.env;
  if (!params.issuerEnvKey) {
    return undefined;
  }
  const configured = env[params.issuerEnvKey]?.trim();
  if (configured) {
    return configured;
  }
  if (params.isAsymmetric) {
    const appBaseUrl = env.APP_BASE_URL?.trim().replace(/\/+$/, "");
    return appBaseUrl || undefined;
  }
  return undefined;
}

function extractValidatedPayload(
  payload: Record<string, unknown>,
  options?: { requireRole?: boolean; expectedIssuer?: string }
): JwtTokenPayload | null {
  if (
    options?.expectedIssuer &&
    payload.iss !== undefined &&
    payload.iss !== options.expectedIssuer
  ) {
    return null;
  }

  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const jti = typeof payload.jti === "string" ? payload.jti : "";
  const ver = typeof payload.ver === "number" ? payload.ver : NaN;
  const iat = typeof payload.iat === "number" ? payload.iat : 0;
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  const role =
    typeof payload.role === "string" && payload.role.trim()
      ? payload.role
      : undefined;
  let aud: string | undefined;
  if (typeof payload.aud === "string") {
    aud = payload.aud;
  } else if (Array.isArray(payload.aud) && payload.aud.length > 0) {
    aud =
      payload.aud.length === 1 && typeof payload.aud[0] === "string"
        ? payload.aud[0]
        : payload.aud.join(",");
  }

  if (!sub || !jti || !Number.isInteger(ver) || ver < 1 || exp <= 0) {
    return null;
  }

  if (options?.requireRole && !role) {
    return null;
  }

  return {
    sub,
    ver,
    jti,
    iat,
    exp,
    ...(aud ? { aud } : {}),
    ...(role ? { role } : {}),
  };
}

/** 参数化签发 JWT（支持 HS256 对称密钥与可选 EdDSA/RS256 非对称私钥，纯 Web Crypto 实现） */
export async function signJwtToken(
  params: SignJwtTokenParams
): Promise<SignedSessionToken> {
  const secretEnvKey = params.secretEnvKey ?? "JWT_SECRET";
  const expiresInEnvKey = params.expiresInEnvKey ?? "JWT_EXPIRES_IN";
  const defaultExpiresIn = params.defaultExpiresIn ?? DEFAULT_EXPIRES_IN;
  const expiresInSeconds =
    params.expiresInSeconds ??
    parseExpiresInSeconds(process.env[expiresInEnvKey], defaultExpiresIn);

  const activeAsymmetric = await resolveActiveAsymmetricKey({
    privateKeyEnvKey: params.privateKeyEnvKey,
    keyIdEnvKey: params.keyIdEnvKey,
    signingAlgEnvKey: params.signingAlgEnvKey,
  });

  const jti = crypto.randomUUID();
  const nowSeconds = Math.floor(Date.now() / 1000);

  const claims: Record<string, unknown> = {
    ver: params.sessionVersion,
    ...(params.role ? { role: params.role } : {}),
  };

  let signer = new SignJWT(claims)
    .setSubject(params.subject)
    .setJti(jti)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + expiresInSeconds);

  if (params.audience) {
    signer = signer.setAudience(params.audience);
  }

  const issuer = resolveSigningIssuer({
    issuerEnvKey: params.issuerEnvKey,
    isAsymmetric: activeAsymmetric !== null,
  });
  if (issuer) {
    signer = signer.setIssuer(issuer);
  }

  if (activeAsymmetric) {
    signer = signer.setProtectedHeader({
      alg: activeAsymmetric.alg,
      typ: "JWT",
      kid: activeAsymmetric.jwk.kid,
    });
    const token = await signer.sign(activeAsymmetric.signingKey);
    return { token, jti, expiresInSeconds };
  }

  signer = signer.setProtectedHeader({ alg: "HS256", typ: "JWT" });
  const token = await signer.sign(getJwtSecretBytes(secretEnvKey));
  return { token, jti, expiresInSeconds };
}

/**
 * 参数化验签并解析 JWT（纯 Web Crypto 实现，可安全导入 Edge Middleware）：
 * - 严格按受保护头 alg 分流验签，彻底杜绝 alg="none" 与非对称/对称算法混淆攻击
 * - HS256 支持 [主密钥, ...旧密钥] 零停机轮换
 * - EdDSA/RS256 支持 [当前公钥, ...旧公钥] 按 kid 优先匹配与同算法集合回退验签
 */
export async function verifyJwtToken(
  token: string | undefined | null,
  options?: VerifyJwtTokenOptions
): Promise<JwtTokenPayload | null> {
  if (!token || typeof token !== "string") {
    return null;
  }

  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    return null;
  }

  const alg = header.alg;
  if (alg !== "HS256" && alg !== "EdDSA" && alg !== "RS256") {
    return null;
  }

  const explicitIssuer = options?.issuerEnvKey
    ? process.env[options.issuerEnvKey]?.trim() || undefined
    : undefined;

  try {
    if (alg === "EdDSA" || alg === "RS256") {
      if (!options?.privateKeyEnvKey && !options?.previousPublicKeysEnvKey) {
        return null;
      }

      const active = options.privateKeyEnvKey
        ? await resolveActiveAsymmetricKey({
            privateKeyEnvKey: options.privateKeyEnvKey,
            keyIdEnvKey: options.keyIdEnvKey,
            signingAlgEnvKey: options.signingAlgEnvKey,
          })
        : null;
      const previous = options.previousPublicKeysEnvKey
        ? await resolvePreviousPublicKeys({
            previousPublicKeysEnvKey: options.previousPublicKeysEnvKey,
          })
        : [];

      const allPublicKeys = dedupePublicEntries([
        ...(active ? [active] : []),
        ...previous,
      ]).filter((entry) => entry.jwk.alg === alg);

      if (allPublicKeys.length === 0) {
        return null;
      }

      const tokenKid =
        typeof header.kid === "string" && header.kid.trim()
          ? header.kid.trim()
          : undefined;
      const orderedCandidates = tokenKid
        ? [
            ...allPublicKeys.filter((entry) => entry.jwk.kid === tokenKid),
            ...allPublicKeys.filter((entry) => entry.jwk.kid !== tokenKid),
          ]
        : allPublicKeys;

      for (const candidate of orderedCandidates) {
        try {
          const { payload } = await jwtVerify(token, candidate.verifyKey, {
            algorithms: [alg],
            ...(options.audience ? { audience: options.audience } : {}),
          });
          return extractValidatedPayload(payload as Record<string, unknown>, {
            requireRole: options.requireRole,
            expectedIssuer: explicitIssuer,
          });
        } catch {
          // 尝试密钥环中的下一把同算法公钥
        }
      }
      return null;
    }

    // HS256 分支：严格仅使用对称密钥环，绝不混用非对称公钥
    const secretEnvKey = options?.secretEnvKey ?? "JWT_SECRET";
    const previousSecretEnvKey = resolvePreviousSecretEnvKey(
      secretEnvKey,
      options?.previousSecretEnvKey
    );
    const hasAsymmetricPrivateKey = Boolean(
      options?.privateKeyEnvKey && process.env[options.privateKeyEnvKey]?.trim()
    );

    const symmetricSecrets = getSymmetricVerifySecrets({
      secretEnvKey,
      previousSecretEnvKey,
      hasAsymmetricPrivateKey,
    });
    if (symmetricSecrets.length === 0) {
      return null;
    }

    for (const secretBytes of symmetricSecrets) {
      try {
        const { payload } = await jwtVerify(token, secretBytes, {
          algorithms: ["HS256"],
          ...(options?.audience ? { audience: options.audience } : {}),
        });
        return extractValidatedPayload(payload as Record<string, unknown>, {
          requireRole: options?.requireRole,
          expectedIssuer: explicitIssuer,
        });
      } catch {
        // 尝试对称密钥环中的下一把密钥
      }
    }

    return null;
  } catch {
    return null;
  }
}

/** 签发门户会话 JWT（默认 HS256；配置 JWT_PRIVATE_KEY 后自动切换 EdDSA/RS256，携带 aud="portal"） */
export async function signSessionToken(params: {
  userId: string;
  sessionVersion: number;
  expiresInSeconds?: number;
}): Promise<SignedSessionToken> {
  return signJwtToken({
    subject: params.userId,
    sessionVersion: params.sessionVersion,
    secretEnvKey: "JWT_SECRET",
    privateKeyEnvKey: "JWT_PRIVATE_KEY",
    previousPublicKeysEnvKey: "JWT_PUBLIC_KEYS_PREVIOUS",
    keyIdEnvKey: "JWT_KEY_ID",
    signingAlgEnvKey: "JWT_SIGNING_ALG",
    issuerEnvKey: "JWT_ISSUER",
    audience: PORTAL_JWT_AUDIENCE,
    expiresInEnvKey: "JWT_EXPIRES_IN",
    defaultExpiresIn: DEFAULT_EXPIRES_IN,
    expiresInSeconds: params.expiresInSeconds,
  });
}

/**
 * 验签并解析门户会话 JWT（纯 Web Crypto 实现，可安全导入 Next.js Edge Middleware）
 * - 严格强制校验 aud="portal"（拒绝缺失 aud 或非 portal 受众的跨端/历史令牌）
 * - 自动支持对称双/多密钥轮换、非对称 EdDSA/RS256 轮换及 HS256 -> 非对称零掉线平滑迁移
 * - 任意篡改、过期或载荷缺损均静默返回 null
 */
export async function verifySessionToken(
  token: string | undefined | null
): Promise<SessionPayload | null> {
  const verified = await verifyJwtToken(token, {
    secretEnvKey: "JWT_SECRET",
    previousSecretEnvKey: "JWT_SECRET_PREVIOUS",
    privateKeyEnvKey: "JWT_PRIVATE_KEY",
    previousPublicKeysEnvKey: "JWT_PUBLIC_KEYS_PREVIOUS",
    keyIdEnvKey: "JWT_KEY_ID",
    signingAlgEnvKey: "JWT_SIGNING_ALG",
    issuerEnvKey: "JWT_ISSUER",
    audience: PORTAL_JWT_AUDIENCE,
  });
  if (!verified || verified.aud !== PORTAL_JWT_AUDIENCE) {
    return null;
  }
  return {
    sub: verified.sub,
    ver: verified.ver,
    jti: verified.jti,
    iat: verified.iat,
    exp: verified.exp,
  };
}

/**
 * 导出门户公开 JWKS 公钥集（严格仅含公开字段，零私钥泄漏）：
 * - 纯 HS256 模式返回 { keys: [] }
 * - 非对称模式返回 [当前公钥, ...轮换旧公钥]（已去重）
 */
export async function getPortalPublicJwks(
  env: NodeJS.ProcessEnv = process.env
): Promise<PortalPublicJwks> {
  const active = await resolveActiveAsymmetricKey({
    privateKeyEnvKey: "JWT_PRIVATE_KEY",
    keyIdEnvKey: "JWT_KEY_ID",
    signingAlgEnvKey: "JWT_SIGNING_ALG",
    env,
  });

  if (!active) {
    return { keys: [] };
  }

  const previous = await resolvePreviousPublicKeys({
    previousPublicKeysEnvKey: "JWT_PUBLIC_KEYS_PREVIOUS",
    env,
  });
  const combined = dedupePublicEntries([active, ...previous]);
  return {
    keys: combined.map((entry) => clonePublicJwk(entry.jwk)),
  };
}

/** 获取门户当前 JWT 签名模式与轮换槽位摘要（零密钥泄漏） */
export async function getJwtSigningStatus(
  env: NodeJS.ProcessEnv = process.env
): Promise<JwtSigningStatus> {
  const active = await resolveActiveAsymmetricKey({
    privateKeyEnvKey: "JWT_PRIVATE_KEY",
    keyIdEnvKey: "JWT_KEY_ID",
    signingAlgEnvKey: "JWT_SIGNING_ALG",
    env,
  });

  const primarySymmetric = env.JWT_SECRET?.trim() ?? "";
  const previousSymmetricList = parseSecretList(env.JWT_SECRET_PREVIOUS);

  if (!active) {
    const previousSymmetricCount = previousSymmetricList.filter(
      (item) => item !== primarySymmetric
    ).length;
    return {
      mode: "hs256",
      alg: "HS256",
      activeKid: null,
      previousSymmetricCount,
      previousAsymmetricCount: 0,
      jwksEnabled: false,
    };
  }

  const previousAsymmetric = await resolvePreviousPublicKeys({
    previousPublicKeysEnvKey: "JWT_PUBLIC_KEYS_PREVIOUS",
    env,
  });
  const uniquePreviousAsymmetric = dedupePublicEntries([
    active,
    ...previousAsymmetric,
  ]).slice(1);

  const legacySymmetricSet = new Set<string>(previousSymmetricList);
  if (primarySymmetric) {
    legacySymmetricSet.add(primarySymmetric);
  }

  return {
    mode: "asymmetric",
    alg: active.alg,
    activeKid: active.jwk.kid,
    previousSymmetricCount: legacySymmetricSet.size,
    previousAsymmetricCount: uniquePreviousAsymmetric.length,
    jwksEnabled: true,
  };
}

/** OIDC JWKS 公钥集最小契约 */
export interface OidcJwkSet {
  keys: Array<Record<string, unknown>>;
}

/** 下游微服务基于 JWKS 离线验签门户访问令牌的参数 */
export interface VerifyPortalAccessTokenWithJwksParams {
  token: string;
  jwks: OidcJwkSet | PortalPublicJwks;
  issuer?: string | string[];
  audience?: string;
}

/** 下游微服务可复用 JWKS 验签器配置 */
export interface PortalJwksVerifierConfig {
  jwks: OidcJwkSet | PortalPublicJwks;
  issuer?: string | string[];
  audience?: string;
}

function sanitizeJwksForAsymmetricVerify(
  jwks: OidcJwkSet | PortalPublicJwks
): JWK[] {
  if (!jwks || !Array.isArray(jwks.keys)) {
    return [];
  }
  const safeKeys: JWK[] = [];
  for (const rawKey of jwks.keys) {
    if (!isRecord(rawKey)) {
      continue;
    }
    const kid =
      typeof rawKey.kid === "string" && rawKey.kid.trim()
        ? rawKey.kid.trim()
        : undefined;
    if (
      rawKey.kty === "OKP" &&
      rawKey.crv === "Ed25519" &&
      typeof rawKey.x === "string" &&
      rawKey.x
    ) {
      if (
        typeof rawKey.alg === "string" &&
        rawKey.alg.trim() &&
        rawKey.alg.trim() !== "EdDSA"
      ) {
        continue;
      }
      safeKeys.push({
        kty: "OKP",
        crv: "Ed25519",
        x: rawKey.x,
        use: "sig",
        alg: "EdDSA",
        ...(kid ? { kid } : {}),
      });
    } else if (
      rawKey.kty === "RSA" &&
      typeof rawKey.n === "string" &&
      rawKey.n &&
      typeof rawKey.e === "string" &&
      rawKey.e
    ) {
      if (
        typeof rawKey.alg === "string" &&
        rawKey.alg.trim() &&
        rawKey.alg.trim() !== "RS256"
      ) {
        continue;
      }
      safeKeys.push({
        kty: "RSA",
        n: rawKey.n,
        e: rawKey.e,
        use: "sig",
        alg: "RS256",
        ...(kid ? { kid } : {}),
      });
    }
  }
  return safeKeys;
}

/**
 * 构建下游微服务零框架依赖的门户 JWKS 离线验签器：
 * - 强制仅接受 EdDSA / RS256 非对称签名，严格拒绝 HS256 与 alg="none"
 * - 强制校验受众 aud（默认 "portal"）、可选 iss 及 sub/ver/jti/exp 完整性
 */
export function createPortalJwksVerifier(
  config: PortalJwksVerifierConfig
): (token: string | undefined | null) => Promise<SessionPayload | null> {
  const safeKeys = sanitizeJwksForAsymmetricVerify(config.jwks);
  const expectedAudience = config.audience ?? PORTAL_JWT_AUDIENCE;
  const keyResolver =
    safeKeys.length > 0
      ? createLocalJWKSet({ keys: safeKeys } as unknown as JSONWebKeySet)
      : null;

  return async (
    token: string | undefined | null
  ): Promise<SessionPayload | null> => {
    if (!token || typeof token !== "string" || !keyResolver) {
      return null;
    }

    let header: ReturnType<typeof decodeProtectedHeader>;
    try {
      header = decodeProtectedHeader(token);
    } catch {
      return null;
    }

    if (header.alg !== "EdDSA" && header.alg !== "RS256") {
      return null;
    }

    try {
      const { payload } = await jwtVerify(token, keyResolver, {
        algorithms: [header.alg],
        audience: expectedAudience,
        ...(config.issuer ? { issuer: config.issuer } : {}),
      });

      const verified = extractValidatedPayload(
        payload as Record<string, unknown>
      );
      if (!verified) {
        return null;
      }

      const rawAud = payload.aud;
      const audMatches =
        rawAud === expectedAudience ||
        (Array.isArray(rawAud) && rawAud.includes(expectedAudience));
      if (!audMatches) {
        return null;
      }

      return {
        sub: verified.sub,
        ver: verified.ver,
        jti: verified.jti,
        iat: verified.iat,
        exp: verified.exp,
      };
    } catch {
      return null;
    }
  };
}

/** 下游微服务基于 JWKS 公钥集离线验签单次门户 EdDSA/RS256 JWT（强制拒绝 HS256 与 none） */
export async function verifyPortalAccessTokenWithJwks(
  params: VerifyPortalAccessTokenWithJwksParams
): Promise<SessionPayload | null> {
  const verifier = createPortalJwksVerifier({
    jwks: params.jwks,
    issuer: params.issuer,
    audience: params.audience,
  });
  return verifier(params.token);
}

/** OIDC ID Token JWS 签名与声明校验参数 */
export interface VerifyOidcIdTokenParams {
  idToken: string;
  jwks: OidcJwkSet;
  issuer?: string | string[];
  audience: string;
}

/**
 * 基于 OIDC 提供商 JWKS 公钥集验证 ID Token 的 JWS 数字签名及 exp/nbf/aud/iss 声明：
 * - 自动拒绝 alg="none" 与无匹配签名密钥的伪造令牌
 * - 纯 Web Crypto 实现，可在共享层安全复用
 */
export async function verifyOidcIdToken(
  params: VerifyOidcIdTokenParams
): Promise<Record<string, unknown>> {
  const keyResolver = createLocalJWKSet(
    params.jwks as unknown as JSONWebKeySet
  );
  const { payload } = await jwtVerify(params.idToken, keyResolver, {
    audience: params.audience,
    ...(params.issuer ? { issuer: params.issuer } : {}),
  });
  return payload as Record<string, unknown>;
}

function isTrustProxyEnabled(): boolean {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

function isHttpsRequest(request: Request): boolean {
  // 仅在显式信任反向代理（TRUST_PROXY=true）时采信 x-forwarded-proto，防止伪造头降级 Cookie Secure 标记
  if (isTrustProxyEnabled()) {
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();

    if (forwardedProto) {
      return forwardedProto === "https";
    }
  }

  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

function shouldUseSecureCookie(request?: Request): boolean {
  if (process.env.COOKIE_SECURE === "true") {
    return true;
  }
  if (process.env.COOKIE_SECURE === "false") {
    return false;
  }
  if (process.env.NODE_ENV !== "production") {
    return false;
  }
  // 生产环境启用 Secure；若本地通过纯 HTTP 运行 pnpm start 验收则自动适配避免 Cookie 无法回传
  return request ? isHttpsRequest(request) : true;
}

/** 参数化生成 HttpOnly 会话 Cookie 配置（支持自定义有效期环境变量与 SameSite 策略） */
export function buildCookieOptions(
  options?: BuildCookieOptionsParams
): SessionCookieOptions {
  const expiresInEnvKey = options?.expiresInEnvKey ?? "JWT_EXPIRES_IN";
  const defaultExpiresIn = options?.defaultExpiresIn ?? DEFAULT_EXPIRES_IN;
  const maxAge =
    options?.maxAgeSeconds ??
    parseExpiresInSeconds(process.env[expiresInEnvKey], defaultExpiresIn);

  return {
    httpOnly: true,
    sameSite: options?.sameSite ?? "lax",
    path: "/",
    secure: shouldUseSecureCookie(options?.request),
    maxAge,
  };
}

/** 参数化生成清除会话 Cookie 的配置 */
export function buildClearedCookieOptions(options?: {
  request?: Request;
  sameSite?: "lax" | "strict";
}): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: options?.sameSite ?? "lax",
    path: "/",
    secure: shouldUseSecureCookie(options?.request),
    maxAge: 0,
  };
}

/** 生成门户登录成功写入的 HttpOnly 会话 Cookie 配置（向后兼容既有签名） */
export function buildSessionCookieOptions(
  maxAgeSeconds?: number,
  request?: Request
): SessionCookieOptions {
  return buildCookieOptions({
    maxAgeSeconds,
    expiresInEnvKey: "JWT_EXPIRES_IN",
    defaultExpiresIn: DEFAULT_EXPIRES_IN,
    request,
    sameSite: "lax",
  });
}

/** 生成门户登出时清除会话 Cookie 的配置（向后兼容既有签名） */
export function buildClearedSessionCookieOptions(
  request?: Request
): SessionCookieOptions {
  return buildClearedCookieOptions({ request, sameSite: "lax" });
}
