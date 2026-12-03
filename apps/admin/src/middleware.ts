import { NextResponse, type NextRequest } from "next/server";
import { resolveEdgeRequestId } from "@account-system/shared/auth/jwt";
import { sanitizeRedirectPath } from "@account-system/shared/validations";
import {
  buildClearedAdminSessionCookieOptions,
  getAdminSessionCookieName,
  verifyAdminSessionToken,
} from "@/server/auth/admin-jwt";

/** 公开白名单页面路径（仅登录页无需鉴权，其余控制台页面与下游新增业务管理页均默认受守卫保护） */
const PUBLIC_ROUTES = new Set<string>(["/login"]);
const ADMIN_DISALLOWED_REDIRECT_PREFIXES = ["/login", "/api"] as const;
const STATIC_ASSET_PATTERN =
  /\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|mjs|map|woff|woff2|ttf|eot|txt|xml|json)$/i;

function isBypassedPath(pathname: string): boolean {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next/") ||
    STATIC_ASSET_PATTERN.test(pathname)
  );
}

/**
 * 管理后台 Next.js Edge 路由守卫（反向排除模式，零数据库查询，全链路 X-Request-Id）：
 * - 自动排除 /api、/_next 与静态资源文件，公开白名单仅限 /login
 * - 未登录访问任意控制台页面（含下游项目新增的业务管理路由）-> 302 跳转至 /login（深层路由经 sanitizeRedirectPath 携带 ?next=...）
 * - 已登录访问 /login -> 302 跳转至 /overview
 */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  const requestId = resolveEdgeRequestId(request);

  if (isBypassedPath(pathname)) {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-request-id", requestId);
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    response.headers.set("X-Request-Id", requestId);
    return response;
  }

  const cookieName = getAdminSessionCookieName();
  const token = request.cookies.get(cookieName)?.value;
  const session = token ? await verifyAdminSessionToken(token) : null;

  const isPublicRoute = PUBLIC_ROUTES.has(pathname);

  if (!isPublicRoute && !session) {
    const loginUrl = new URL("/login", request.url);
    const safeNext = sanitizeRedirectPath(
      `${pathname}${search}`,
      "/overview",
      ADMIN_DISALLOWED_REDIRECT_PREFIXES
    );
    if (safeNext !== "/overview" && safeNext !== "/") {
      loginUrl.searchParams.set("next", safeNext);
    }

    const response = NextResponse.redirect(loginUrl, { status: 302 });
    if (token) {
      response.cookies.set(
        cookieName,
        "",
        buildClearedAdminSessionCookieOptions(request)
      );
    }
    response.headers.set("X-Request-Id", requestId);
    return response;
  }

  if (isPublicRoute && session) {
    const overviewUrl = new URL("/overview", request.url);
    const response = NextResponse.redirect(overviewUrl, { status: 302 });
    response.headers.set("X-Request-Id", requestId);
    return response;
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);
  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("X-Request-Id", requestId);
  return response;
}

export const config = {
  matcher: [
    // 反向排除 API、Next 内部静态资源与常见静态文件，自动守护下游新增的任意业务管理路由
    "/((?!api|_next/static|_next/image|favicon\\.ico|icon\\.svg|robots\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|mjs|map|woff|woff2|ttf|eot|txt|xml|json)$).*)",
  ],
};
