import {
  buildClearedCookieOptions,
  buildCookieOptions,
  getAdminAuthCookieName,
  signJwtToken,
  verifyJwtToken,
  type SessionCookieOptions,
  type SignedSessionToken,
} from "@account-system/shared/auth/jwt";
import type { AdminRole } from "@account-system/shared/types";
import { ADMIN_ROLES } from "@account-system/shared/validations";

/** 管理员 JWT 签名密钥环境变量名（与门户 JWT_SECRET 严格隔离） */
export const ADMIN_JWT_SECRET_ENV_KEY = "ADMIN_JWT_SECRET";

/** 管理员 JWT 历史轮换密钥环境变量名（逗号分隔，仅用于零停机验签过渡） */
export const ADMIN_JWT_SECRET_PREVIOUS_ENV_KEY = "ADMIN_JWT_SECRET_PREVIOUS";

/** 管理员 JWT 有效期环境变量名与默认值（默认 12 小时） */
export const ADMIN_JWT_EXPIRES_IN_ENV_KEY = "ADMIN_JWT_EXPIRES_IN";
export const ADMIN_JWT_DEFAULT_EXPIRES_IN = "12h";

/** 管理员 JWT 强制受众标识（确保门户 Token 绝对无法通过后台验签） */
export const ADMIN_JWT_AUDIENCE = "admin";

const VALID_ADMIN_ROLES = new Set<string>(ADMIN_ROLES);

/** 管理员 JWT 会话载荷契约（纯 Edge 安全，支撑 0 查库路由守卫） */
export interface AdminSessionPayload {
  /** 管理员主键 UUIDv7 */
  sub: string;
  /** 会话版本号，用于改密、停用、改角色后一键吊销旧端 */
  ver: number;
  /** Token 唯一标识，用于登出或强踢时写入 Redis 黑名单 */
  jti: string;
  /** 管理员 RBAC 角色 */
  role: AdminRole;
  /** 强制受众声明 */
  aud: typeof ADMIN_JWT_AUDIENCE;
  /** 签发时间戳（秒） */
  iat: number;
  /** 过期时间戳（秒） */
  exp: number;
}

/** 读取管理后台独立会话 Cookie 名称（默认 admin_session） */
export function getAdminSessionCookieName(): string {
  return getAdminAuthCookieName();
}

/** 签发管理后台 HS256 会话 JWT（强制 aud="admin" 与 role 声明，Edge/Node 通用） */
export async function signAdminSessionToken(params: {
  adminId: string;
  role: AdminRole;
  sessionVersion: number;
  expiresInSeconds?: number;
}): Promise<SignedSessionToken> {
  return signJwtToken({
    subject: params.adminId,
    sessionVersion: params.sessionVersion,
    role: params.role,
    audience: ADMIN_JWT_AUDIENCE,
    secretEnvKey: ADMIN_JWT_SECRET_ENV_KEY,
    expiresInEnvKey: ADMIN_JWT_EXPIRES_IN_ENV_KEY,
    defaultExpiresIn: ADMIN_JWT_DEFAULT_EXPIRES_IN,
    expiresInSeconds: params.expiresInSeconds,
  });
}

/**
 * 验签并解析管理后台会话 JWT（纯 Web Crypto 实现，可安全导入 Edge Middleware）
 * - 强制使用 ADMIN_JWT_SECRET 主密钥及可选 ADMIN_JWT_SECRET_PREVIOUS 历史轮换密钥（纯 HS256）
 * - 强制要求 aud="admin" 且包含合法 AdminRole
 * - 门户 Token 或任意篡改、过期令牌均静默返回 null
 */
export async function verifyAdminSessionToken(
  token: string | undefined | null
): Promise<AdminSessionPayload | null> {
  const verified = await verifyJwtToken(token, {
    secretEnvKey: ADMIN_JWT_SECRET_ENV_KEY,
    previousSecretEnvKey: ADMIN_JWT_SECRET_PREVIOUS_ENV_KEY,
    audience: ADMIN_JWT_AUDIENCE,
    requireRole: true,
  });

  if (!verified || verified.aud !== ADMIN_JWT_AUDIENCE) {
    return null;
  }

  if (!verified.role || !VALID_ADMIN_ROLES.has(verified.role)) {
    return null;
  }

  return {
    sub: verified.sub,
    ver: verified.ver,
    jti: verified.jti,
    role: verified.role as AdminRole,
    aud: ADMIN_JWT_AUDIENCE,
    iat: verified.iat,
    exp: verified.exp,
  };
}

/** 生成管理后台登录/重签写入的 HttpOnly 会话 Cookie 配置 */
export function buildAdminSessionCookieOptions(
  maxAgeSeconds?: number,
  request?: Request
): SessionCookieOptions {
  return buildCookieOptions({
    maxAgeSeconds,
    expiresInEnvKey: ADMIN_JWT_EXPIRES_IN_ENV_KEY,
    defaultExpiresIn: ADMIN_JWT_DEFAULT_EXPIRES_IN,
    request,
    sameSite: "lax",
  });
}

/** 生成管理后台登出时清除会话 Cookie 的配置 */
export function buildClearedAdminSessionCookieOptions(
  request?: Request
): SessionCookieOptions {
  return buildClearedCookieOptions({ request, sameSite: "lax" });
}
