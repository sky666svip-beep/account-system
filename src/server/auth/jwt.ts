import { SignJWT } from "jose/jwt/sign";
import { jwtVerify } from "jose/jwt/verify";

/** 默认会话 Cookie 名称（保留导出以兼容旧引用；运行时优先使用 getAuthCookieName()） */
export const AUTH_COOKIE_NAME = "portal_session";

const COOKIE_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * 动态读取当前项目的会话 Cookie 名称（Edge 与 Node 运行时通用）
 * 多项目共享主域名部署时，通过环境变量 SESSION_COOKIE_NAME 隔离 Cookie 防止串号
 */
export function getAuthCookieName(): string {
  const configured = process.env.SESSION_COOKIE_NAME?.trim();
  if (configured && COOKIE_NAME_PATTERN.test(configured)) {
    return configured;
  }
  return AUTH_COOKIE_NAME;
}

const DEFAULT_EXPIRES_IN = "24h";
const DEFAULT_EXPIRES_SECONDS = 86_400;
const DEV_FALLBACK_JWT_SECRET =
  "dev-fallback-jwt-secret-key-at-least-32-bytes-long";

/** JWT 会话载荷契约（精简无状态，支撑 0 查库路由守卫） */
export interface SessionPayload {
  /** 用户主键 UUIDv7 */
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

export interface SignedSessionToken {
  token: string;
  jti: string;
  expiresInSeconds: number;
}

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  secure: boolean;
  maxAge: number;
}

const textEncoder = new TextEncoder();

/** 解析有效期配置字符串（如 24h、30m、7d、3600s）为秒数 */
export function parseExpiresInSeconds(
  rawValue: string | undefined = process.env.JWT_EXPIRES_IN
): number {
  const normalized = (rawValue ?? DEFAULT_EXPIRES_IN).trim().toLowerCase();
  if (/^\d+$/.test(normalized)) {
    const parsed = Number.parseInt(normalized, 10);
    return parsed > 0 ? parsed : DEFAULT_EXPIRES_SECONDS;
  }

  const match = /^(\d+)([smhd])$/.exec(normalized);
  if (!match) {
    return DEFAULT_EXPIRES_SECONDS;
  }

  const amount = Number.parseInt(match[1], 10);
  const unit = match[2];
  const unitSeconds: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3_600,
    d: 86_400,
  };

  return Math.max(1, amount * (unitSeconds[unit] ?? 1));
}

const TEMPLATE_PLACEHOLDER_PATTERNS = [
  "replace-with",
  "change_me",
  "change-me",
] as const;

function hasTemplatePlaceholderSecret(secret: string): boolean {
  const lower = secret.toLowerCase();
  return TEMPLATE_PLACEHOLDER_PATTERNS.some((pattern) =>
    lower.includes(pattern)
  );
}

function getJwtSecretBytes(): Uint8Array {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && configured.length >= 32) {
    if (
      process.env.NODE_ENV === "production" &&
      hasTemplatePlaceholderSecret(configured)
    ) {
      throw new Error(
        "生产环境严禁使用模板占位 JWT_SECRET（命中 replace-with / change_me），请替换为随机高熵密钥"
      );
    }
    return textEncoder.encode(configured);
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("生产环境必须配置至少 32 字节长度的 JWT_SECRET 环境变量");
  }

  return textEncoder.encode(configured || DEV_FALLBACK_JWT_SECRET);
}

/** 签发 HS256 会话 JWT（Edge 与 Node 运行时通用） */
export async function signSessionToken(params: {
  userId: string;
  sessionVersion: number;
  expiresInSeconds?: number;
}): Promise<SignedSessionToken> {
  const expiresInSeconds =
    params.expiresInSeconds ?? parseExpiresInSeconds(process.env.JWT_EXPIRES_IN);
  const jti = crypto.randomUUID();
  const nowSeconds = Math.floor(Date.now() / 1000);

  const token = await new SignJWT({ ver: params.sessionVersion })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(params.userId)
    .setJti(jti)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + expiresInSeconds)
    .sign(getJwtSecretBytes());

  return { token, jti, expiresInSeconds };
}

/**
 * 验签并解析会话 JWT（纯 Web Crypto 实现，可安全导入 Next.js Edge Middleware）
 * 任意篡改、过期或载荷缺损均静默返回 null
 */
export async function verifySessionToken(
  token: string | undefined | null
): Promise<SessionPayload | null> {
  if (!token || typeof token !== "string") {
    return null;
  }

  try {
    const { payload } = await jwtVerify(token, getJwtSecretBytes(), {
      algorithms: ["HS256"],
    });

    const sub = typeof payload.sub === "string" ? payload.sub : "";
    const jti = typeof payload.jti === "string" ? payload.jti : "";
    const ver = typeof payload.ver === "number" ? payload.ver : NaN;
    const iat = typeof payload.iat === "number" ? payload.iat : 0;
    const exp = typeof payload.exp === "number" ? payload.exp : 0;

    if (!sub || !jti || !Number.isInteger(ver) || ver < 1 || exp <= 0) {
      return null;
    }

    return { sub, ver, jti, iat, exp };
  } catch {
    return null;
  }
}

function isHttpsRequest(request: Request): boolean {
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();

  if (forwardedProto) {
    return forwardedProto === "https";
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

/** 生成登录成功写入的 HttpOnly 会话 Cookie 配置 */
export function buildSessionCookieOptions(
  maxAgeSeconds?: number,
  request?: Request
): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: shouldUseSecureCookie(request),
    maxAge: maxAgeSeconds ?? parseExpiresInSeconds(process.env.JWT_EXPIRES_IN),
  };
}

/** 生成登出时清除会话 Cookie 的配置 */
export function buildClearedSessionCookieOptions(
  request?: Request
): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: shouldUseSecureCookie(request),
    maxAge: 0,
  };
}
