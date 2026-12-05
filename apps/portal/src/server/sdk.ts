import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { PORTAL_BRAND } from "@/lib/config/portal";
import {
  createPortalJwksVerifier,
  getAuthCookieName,
  getJwtSigningStatus,
  getPortalPublicJwks,
  verifyPortalAccessTokenWithJwks,
  verifySessionToken,
  type JwtSigningStatus,
  type PortalJwksVerifierConfig,
  type PortalPublicJwk,
  type PortalPublicJwks,
  type VerifyPortalAccessTokenWithJwksParams,
} from "@account-system/shared/auth/jwt";
import { buildCacheKey } from "@account-system/shared/cache";
import {
  apiError,
  apiSuccess,
  createAuthApiHandler,
  createPublicApiHandler,
  parseJsonBody,
  parseQueryParams,
  parseUuidPathParam,
} from "@/server/http/api-handler";
import { logger, readCookieFromRequest } from "@account-system/shared/http";
import { recordAuthEventMetric } from "@account-system/shared/observability";
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
} from "@account-system/shared/pagination";
import {
  createCacheWebhookReplayStore,
  dispatchAccountEvent,
  verifyWebhookDelivery,
  verifyWebhookSignature,
  type VerifyWebhookDeliveryParams,
  type WebhookReplayStore,
} from "@account-system/shared/webhooks";
import {
  auditLogRepository,
  type RecordAuditLogInput,
} from "@/server/repositories/audit-log.repository";
import {
  AuthServiceError,
  getAuthenticatedUser,
  type AuthenticatedUser,
} from "@/server/services/auth.service";

/**
 * 下游业务模块获取当前已认证用户（未登录或令牌失效时静默返回 null）
 * - 传入 Request / NextRequest 时从请求 Cookie 读取
 * - 不传参数时自动从 Next.js Server Component / Server Action 的 cookies() 读取
 */
export async function getOptionalCurrentUser(
  request?: NextRequest | Request
): Promise<AuthenticatedUser | null> {
  const cookieName = getAuthCookieName();
  const token = request
    ? readCookieFromRequest(request, cookieName)
    : (await cookies()).get(cookieName)?.value;

  return getAuthenticatedUser(token);
}

/**
 * 下游业务模块强制获取当前已认证用户；未登录或已吊销时抛出 401 AuthServiceError
 */
export async function requireCurrentUser(
  request?: NextRequest | Request
): Promise<AuthenticatedUser> {
  const user = await getOptionalCurrentUser(request);
  if (!user) {
    throw new AuthServiceError(
      401,
      "UNAUTHORIZED",
      "登录状态已失效，请重新登录"
    );
  }
  return user;
}

/** 容错非阻断写入安全审计日志（供下游业务扩展模块复用审计体系） */
export async function recordAuditLog(
  input: RecordAuditLogInput
): Promise<void> {
  return auditLogRepository.recordAuditLog(input);
}

/**
 * 账户门户稳定服务端 SDK 出口
 * 供多项目二次开发直接引入，屏蔽内部目录重构细节
 */
export {
  PORTAL_BRAND,
  apiError,
  apiSuccess,
  buildCacheKey,
  createAuthApiHandler,
  createCacheWebhookReplayStore,
  createPortalJwksVerifier,
  createPublicApiHandler,
  decodeKeysetCursor,
  dispatchAccountEvent,
  encodeKeysetCursor,
  getAuthCookieName,
  getJwtSigningStatus,
  getPortalPublicJwks,
  logger,
  parseJsonBody,
  parseQueryParams,
  parseUuidPathParam,
  recordAuthEventMetric,
  verifyPortalAccessTokenWithJwks,
  verifySessionToken,
  verifyWebhookDelivery,
  verifyWebhookSignature,
  type AuthenticatedUser,
  type JwtSigningStatus,
  type PortalJwksVerifierConfig,
  type PortalPublicJwk,
  type PortalPublicJwks,
  type RecordAuditLogInput,
  type VerifyPortalAccessTokenWithJwksParams,
  type VerifyWebhookDeliveryParams,
  type WebhookReplayStore,
};
