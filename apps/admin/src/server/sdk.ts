import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { buildAdminCacheKey } from "@account-system/shared/cache";
import {
  createBatchedExportStream,
  escapeCsvCell,
} from "@account-system/shared/export";
import { logger, readCookieFromRequest } from "@account-system/shared/http";
import { recordAuthEventMetric } from "@account-system/shared/observability";
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
} from "@account-system/shared/pagination";
import type { AdminPermission, AdminRole } from "@account-system/shared/types";
import {
  createCacheWebhookReplayStore,
  dispatchAccountEvent,
  verifyWebhookDelivery,
  verifyWebhookSignature,
  type VerifyWebhookDeliveryParams,
  type WebhookReplayStore,
} from "@account-system/shared/webhooks";
import { ADMIN_BRAND } from "@/lib/config/admin";
import {
  getAdminSessionCookieName,
  verifyAdminSessionToken,
} from "@/server/auth/admin-jwt";
import {
  CORE_ADMIN_PERMISSIONS,
  hasAdminPermission,
  requireAdminRole,
} from "@/server/auth/rbac";
import {
  apiError,
  apiSuccess,
  createAdminAuthApiHandler,
  createAdminPublicApiHandler,
  parseJsonBody,
  parseQueryParams,
  parseUuidPathParam,
  type AdminAuthHandlerOptions,
} from "@/server/http/admin-api-handler";
import {
  adminAuditRepository,
  type RecordAdminAuditLogInput,
} from "@/server/repositories/admin-audit.repository";
import {
  getAuthenticatedAdmin,
  type AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";
import { AdminServiceError } from "@/server/services/admin-error";

/**
 * 下游业务管理模块获取当前已认证管理员（未登录、停用或令牌失效时静默返回 null）
 * - 传入 Request / NextRequest 时从请求 Cookie 读取
 * - 不传参数时自动从 Next.js Server Component / Server Action 的 cookies() 读取
 */
export async function getOptionalCurrentAdmin(
  request?: NextRequest | Request
): Promise<AuthenticatedAdmin | null> {
  const cookieName = getAdminSessionCookieName();
  const token = request
    ? readCookieFromRequest(request, cookieName)
    : (await cookies()).get(cookieName)?.value;

  return getAuthenticatedAdmin(token);
}

/**
 * 下游业务管理模块强制获取当前已认证管理员（未登录抛出 401，可选校验角色或权限能力不足抛出 403）
 */
export async function requireCurrentAdmin(
  request?: NextRequest | Request,
  allowedOrPermission?: readonly AdminRole[] | AdminPermission
): Promise<AuthenticatedAdmin> {
  const admin = await getOptionalCurrentAdmin(request);
  if (!admin) {
    throw new AdminServiceError(
      401,
      "UNAUTHORIZED",
      "管理员登录状态已失效，请重新登录"
    );
  }
  if (allowedOrPermission) {
    requireAdminRole(admin, allowedOrPermission);
  }
  return admin;
}

/** 写入管理员操作审计日志（支持内置与下游自定义业务 action / targetType） */
export async function recordAdminAuditLog(
  input: RecordAdminAuditLogInput
): Promise<void> {
  await adminAuditRepository.recordAuditLog(input);
}

/**
 * 管理后台稳定服务端 SDK 出口
 * 供下游业务模块二次开发直接引入，屏蔽内部目录结构细节
 */
export {
  ADMIN_BRAND,
  AdminServiceError,
  CORE_ADMIN_PERMISSIONS,
  apiError,
  apiSuccess,
  buildAdminCacheKey,
  createAdminAuthApiHandler,
  createAdminPublicApiHandler,
  createBatchedExportStream,
  createCacheWebhookReplayStore,
  decodeKeysetCursor,
  dispatchAccountEvent,
  encodeKeysetCursor,
  escapeCsvCell,
  getAdminSessionCookieName,
  hasAdminPermission,
  logger,
  parseJsonBody,
  parseQueryParams,
  parseUuidPathParam,
  recordAuthEventMetric,
  requireAdminRole,
  verifyAdminSessionToken,
  verifyWebhookDelivery,
  verifyWebhookSignature,
  type AdminAuthHandlerOptions,
  type AdminPermission,
  type AdminRole,
  type AuthenticatedAdmin,
  type RecordAdminAuditLogInput,
  type VerifyWebhookDeliveryParams,
  type WebhookReplayStore,
};
