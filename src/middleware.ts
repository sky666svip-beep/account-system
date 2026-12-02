import { NextResponse, type NextRequest } from "next/server";
import { sanitizeRedirectPath } from "@/lib/validations/redirect";
import { getAuthCookieName, verifySessionToken } from "@/server/auth/jwt";

const PUBLIC_AUTH_ROUTES = new Set(["/login", "/register", "/forgot-password"]);
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

function resolveEdgeRequestId(request: NextRequest): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && SAFE_REQUEST_ID_PATTERN.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

/**
 * Next.js Edge 路由守卫（零数据库查询，毫秒级无闪烁重定向 + 深层链接安全回跳 + 全链路 X-Request-Id）
 * - 未登录访问 /dashboard 及子路由 -> 302 跳转至 /login（深层子路径自动附加经净化的 ?next=...）
 * - 已登录访问 /login、/register、/forgot-password -> 302 跳转至 /dashboard
 */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  const cookieName = getAuthCookieName();
  const requestId = resolveEdgeRequestId(request);
  const token = request.cookies.get(cookieName)?.value;
  const session = token ? await verifySessionToken(token) : null;

  const isDashboardRoute =
    pathname === "/dashboard" || pathname.startsWith("/dashboard/");
  const isPublicAuthRoute = PUBLIC_AUTH_ROUTES.has(pathname);

  if (isDashboardRoute && !session) {
    const loginUrl = new URL("/login", request.url);
    const safeNext = sanitizeRedirectPath(`${pathname}${search}`, "/dashboard");
    if (safeNext !== "/dashboard") {
      loginUrl.searchParams.set("next", safeNext);
    }

    const response = NextResponse.redirect(loginUrl, { status: 302 });
    if (token) {
      response.cookies.delete(cookieName);
    }
    response.headers.set("X-Request-Id", requestId);
    return response;
  }

  if (isPublicAuthRoute && session) {
    const dashboardUrl = new URL("/dashboard", request.url);
    const response = NextResponse.redirect(dashboardUrl, { status: 302 });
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
    "/dashboard",
    "/dashboard/:path*",
    "/login",
    "/register",
    "/forgot-password",
  ],
};
