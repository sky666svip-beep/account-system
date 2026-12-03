import type { NextRequest, NextResponse } from "next/server";
import {
  buildClearedSessionCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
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
import {
  getAuthenticatedUser,
  type AuthenticatedUser,
} from "@/server/services/auth.service";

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

/** 公开 API 路由统一包装器（直接复用共享底座基础边界） */
export const createPublicApiHandler = createBasePublicApiHandler;

export interface AuthenticatedApiHandlerContext extends ApiHandlerContext {
  user: AuthenticatedUser;
}

/**
 * 需门户用户登录鉴权的 API 路由统一包装器：
 * - Request-Id + CSRF Origin 校验 + 401 会话鉴权 + 统一异常处理
 * - 鉴权失败返回 401 且请求携带会话 Cookie 时立即下发 Max-Age=0 清除失效 Cookie，杜绝 /dashboard <-> /login 死循环
 */
export function createAuthApiHandler<TExtra = unknown>(
  scope: string,
  handler: (
    ctx: AuthenticatedApiHandlerContext,
    routeContext: TExtra
  ) => Promise<NextResponse>,
  options?: { fallbackMessage?: string }
): (request: NextRequest, routeContext: TExtra) => Promise<NextResponse> {
  return createPublicApiHandler<TExtra>(
    scope,
    async (ctx, routeContext) => {
      const cookieName = getAuthCookieName();
      const token = ctx.request.cookies.get(cookieName)?.value;
      const user = await getAuthenticatedUser(token);
      if (!user) {
        const response = apiError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "登录状态已失效，请重新登录",
          requestId: ctx.requestId,
        });
        if (token) {
          response.cookies.set(
            cookieName,
            "",
            buildClearedSessionCookieOptions(ctx.request)
          );
        }
        return response;
      }
      return handler({ ...ctx, user }, routeContext);
    },
    options
  );
}
