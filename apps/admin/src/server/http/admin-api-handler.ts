import type { NextRequest, NextResponse } from "next/server";
import {
  ApiBoundaryError,
  apiError,
  apiSuccess,
  attachStandardHeaders,
  createBasePublicApiHandler,
  DEFAULT_MAX_JSON_BODY_BYTES,
  DomainServiceError,
  handleApiError,
  parseJsonBody,
  parseQueryParams,
  parseUuidPathParam,
  REQUEST_ID_HEADER,
  resolveRequestId,
  SLOW_REQUEST_THRESHOLD_MS,
  verifyCsrfOrigin,
  type ApiHandlerContext,
  type ParseJsonBodyOptions,
} from "@account-system/shared/http";
import type { AdminPermission, AdminRole } from "@account-system/shared/types";
import {
  buildClearedAdminSessionCookieOptions,
  getAdminSessionCookieName,
} from "@/server/auth/admin-jwt";
import { hasAdminPermission, hasAllowedAdminRole } from "@/server/auth/rbac";
import {
  getAuthenticatedAdmin,
  type AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";

export {
  ApiBoundaryError,
  DEFAULT_MAX_JSON_BODY_BYTES,
  DomainServiceError,
  REQUEST_ID_HEADER,
  SLOW_REQUEST_THRESHOLD_MS,
  apiError,
  apiSuccess,
  attachStandardHeaders,
  handleApiError,
  parseJsonBody,
  parseQueryParams,
  parseUuidPathParam,
  resolveRequestId,
  verifyCsrfOrigin,
  type ApiHandlerContext,
  type ParseJsonBodyOptions,
};

/** 管理后台公开 API 路由包装器（健康探针与登录/登出接口） */
export const createAdminPublicApiHandler = createBasePublicApiHandler;

export interface AdminAuthenticatedApiHandlerContext extends ApiHandlerContext {
  admin: AuthenticatedAdmin;
}

export interface AdminAuthHandlerOptions {
  /** 基于核心权限能力声明的 RBAC 校验（推荐，与 allowedRoles 二选一；同时传入时须均满足） */
  permission?: AdminPermission;
  /** 允许访问该接口的管理员角色列表（不传表示任意已认证活跃管理员均可访问） */
  allowedRoles?: readonly AdminRole[];
  /** 未捕获 5xx 异常兜底提示 */
  fallbackMessage?: string;
}

/**
 * 管理后台鉴权与 RBAC 路由统一包装器：
 * 1. Request-Id + CSRF Origin 校验 + 慢请求告警 + 统一异常映射
 * 2. 独立 ADMIN_SESSION_COOKIE_NAME 读取与严格后台鉴权（JWT + aud="admin" + 黑名单 + DB 活跃/会话吊销/版本校验）
 * 3. 鉴权失败返回 401 且请求携带会话 Cookie 时立即下发 Max-Age=0 清除失效 Cookie，杜绝 /overview <-> /login 死循环
 * 4. 三级 RBAC 权限校验（支持 permission 或 allowedRoles，不足统一返回 403 FORBIDDEN）
 */
export function createAdminAuthApiHandler<TExtra = unknown>(
  scope: string,
  handler: (
    ctx: AdminAuthenticatedApiHandlerContext,
    routeContext: TExtra
  ) => Promise<NextResponse>,
  options?: AdminAuthHandlerOptions
): (request: NextRequest, routeContext: TExtra) => Promise<NextResponse> {
  return createAdminPublicApiHandler<TExtra>(
    scope,
    async (ctx, routeContext) => {
      const cookieName = getAdminSessionCookieName();
      const token = ctx.request.cookies.get(cookieName)?.value;
      const admin = await getAuthenticatedAdmin(token);
      if (!admin) {
        const response = apiError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "管理员登录状态已失效，请重新登录",
          requestId: ctx.requestId,
        });
        if (token) {
          response.cookies.set(
            cookieName,
            "",
            buildClearedAdminSessionCookieOptions(ctx.request)
          );
        }
        return response;
      }

      const permissionAllowed = options?.permission
        ? hasAdminPermission(admin.role, options.permission)
        : true;
      const roleAllowed = hasAllowedAdminRole(admin.role, options?.allowedRoles);
      if (!permissionAllowed || !roleAllowed) {
        return apiError({
          status: 403,
          code: "FORBIDDEN",
          message: "当前管理员角色无权执行该操作",
          requestId: ctx.requestId,
        });
      }

      return handler({ ...ctx, admin }, routeContext);
    },
    { fallbackMessage: options?.fallbackMessage }
  );
}
