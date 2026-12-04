import type { JSONWebKeySet } from "jose";
import { createLocalJWKSet } from "jose/jwks/local";
import { SignJWT } from "jose/jwt/sign";
import { jwtVerify } from "jose/jwt/verify";

/** 默认门户会话 Cookie 名称（保留导出以兼容旧引用；运行时优先使用 getAuthCookieName()） */
export const AUTH_COOKIE_NAME = "portal_session";

/** 默认管理后台会话 Cookie 名称（运行时优先使用 getAdminAuthCookieName()） */
export const ADMIN_AUTH_COOKIE_NAME = "admin_session";

/** 门户会话 JWT 标准受众声明（用于与管理后台 aud="admin" 双向隔离） */
export const PORTAL_JWT_AUDIENCE = "portal";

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

const textEncoder = new TextEncoder();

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

export interface SignJwtTokenParams {
  subject: string;
  sessionVersion: number;
  secretEnvKey?: string;
  audience?: string;
  role?: string;
  expiresInEnvKey?: string;
  defaultExpiresIn?: string;
  expiresInSeconds?: number;
}

export interface VerifyJwtTokenOptions {
  secretEnvKey?: string;
  audience?: string;
  requireRole?: boolean;
}

export interface BuildCookieOptionsParams {
  maxAgeSeconds?: number;
  expiresInEnvKey?: string;
  defaultExpiresIn?: string;
  request?: Request;
  sameSite?: "lax" | "strict";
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

function getJwtSecretBytes(secretEnvKey = "JWT_SECRET"): Uint8Array {
  const configured = process.env[secretEnvKey]?.trim();
  if (configured && configured.length >= 32) {
    if (
      process.env.NODE_ENV === "production" &&
      isWeakOrPlaceholderSecret(configured)
    ) {
      throw new Error(
        `生产环境严禁使用弱密钥或模板占位 ${secretEnvKey}，请替换为随机高熵密钥`
      );
    }
    return textEncoder.encode(configured);
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      `生产环境必须配置至少 32 字节长度的 ${secretEnvKey} 环境变量`
    );
  }

  return textEncoder.encode(
    configured || resolveDevFallbackSecret(secretEnvKey)
  );
}

/** 参数化签发 HS256 JWT（纯 Web Crypto 实现，Edge 与 Node 运行时通用） */
export async function signJwtToken(
  params: SignJwtTokenParams
): Promise<SignedSessionToken> {
  const secretEnvKey = params.secretEnvKey ?? "JWT_SECRET";
  const expiresInEnvKey = params.expiresInEnvKey ?? "JWT_EXPIRES_IN";
  const defaultExpiresIn = params.defaultExpiresIn ?? DEFAULT_EXPIRES_IN;
  const expiresInSeconds =
    params.expiresInSeconds ??
    parseExpiresInSeconds(process.env[expiresInEnvKey], defaultExpiresIn);

  const jti = crypto.randomUUID();
  const nowSeconds = Math.floor(Date.now() / 1000);

  const claims: Record<string, unknown> = {
    ver: params.sessionVersion,
    ...(params.role ? { role: params.role } : {}),
  };

  let signer = new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(params.subject)
    .setJti(jti)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + expiresInSeconds);

  if (params.audience) {
    signer = signer.setAudience(params.audience);
  }

  const token = await signer.sign(getJwtSecretBytes(secretEnvKey));
  return { token, jti, expiresInSeconds };
}

/** 参数化验签并解析 HS256 JWT（纯 Web Crypto 实现，可安全导入 Edge Middleware） */
export async function verifyJwtToken(
  token: string | undefined | null,
  options?: VerifyJwtTokenOptions
): Promise<JwtTokenPayload | null> {
  if (!token || typeof token !== "string") {
    return null;
  }

  try {
    const secretEnvKey = options?.secretEnvKey ?? "JWT_SECRET";
    const { payload } = await jwtVerify(
      token,
      getJwtSecretBytes(secretEnvKey),
      {
        algorithms: ["HS256"],
        ...(options?.audience ? { audience: options.audience } : {}),
      }
    );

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
  } catch {
    return null;
  }
}

/** 签发门户 HS256 会话 JWT（携带 aud="portal" 受众声明，向后兼容门户既有调用） */
export async function signSessionToken(params: {
  userId: string;
  sessionVersion: number;
  expiresInSeconds?: number;
}): Promise<SignedSessionToken> {
  return signJwtToken({
    subject: params.userId,
    sessionVersion: params.sessionVersion,
    secretEnvKey: "JWT_SECRET",
    audience: PORTAL_JWT_AUDIENCE,
    expiresInEnvKey: "JWT_EXPIRES_IN",
    defaultExpiresIn: DEFAULT_EXPIRES_IN,
    expiresInSeconds: params.expiresInSeconds,
  });
}

/**
 * 验签并解析门户会话 JWT（纯 Web Crypto 实现，可安全导入 Next.js Edge Middleware）
 * - 严格强制校验 aud="portal"（拒绝缺失 aud 或非 portal 受众的跨端/历史令牌）
 * - 任意篡改、过期或载荷缺损均静默返回 null
 */
export async function verifySessionToken(
  token: string | undefined | null
): Promise<SessionPayload | null> {
  const verified = await verifyJwtToken(token, {
    secretEnvKey: "JWT_SECRET",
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

/** OIDC JWKS 公钥集最小契约 */
export interface OidcJwkSet {
  keys: Array<Record<string, unknown>>;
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
