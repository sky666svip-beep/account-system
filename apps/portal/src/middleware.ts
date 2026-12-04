import { NextResponse, type NextRequest } from "next/server";
import { sanitizeRedirectPath } from "@account-system/shared/validations";
import {
  buildClearedSessionCookieOptions,
  getAuthCookieName,
  resolveEdgeRequestId,
  verifySessionToken,
} from "@account-system/shared/auth/jwt";

const PUBLIC_AUTH_ROUTES = new Set(["/login", "/register", "/forgot-password"]);
const SAFE_HOST_PATTERN = /^[a-z0-9.\-:\[\]]+$/i;

function isTrustProxyEnabled(): boolean {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

/**
 * Edge 安全外部 Origin 解析器（修复 Next.js 15 Standalone 将 request.url 固定为 localhost/0.0.0.0 导致的跨 Host 重定向与 CSP 违例）：
 * - 仅在显式开启 TRUST_PROXY 时采信 x-forwarded-proto / x-forwarded-host 首项
 * - 默认按 Host 请求头构造真实访问 Origin，并严格校验 Host 字符集与 URL 结构以防 Host Header 注入
 */
function buildRedirectUrl(request: NextRequest, targetPath: string): URL {
  const trustProxy = isTrustProxyEnabled();
  let requestUrl: URL | null = null;
  try {
    requestUrl = new URL(request.url);
  } catch {
    requestUrl = null;
  }

  let proto: string | null = null;
  if (trustProxy) {
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto === "http" || forwardedProto === "https") {
      proto = `${forwardedProto}:`;
    }
  }
  if (
    !proto &&
    requestUrl &&
    (requestUrl.protocol === "http:" || requestUrl.protocol === "https:")
  ) {
    proto = requestUrl.protocol;
  }

  let host: string | null = null;
  if (trustProxy) {
    const forwardedHost = request.headers
      .get("x-forwarded-host")
      ?.split(",")[0]
      ?.trim();
    if (forwardedHost) {
      host = forwardedHost;
    }
  }
  if (!host) {
    const headerHost = request.headers.get("host")?.trim();
    if (headerHost) {
      host = headerHost;
    }
  }

  if (proto && host && SAFE_HOST_PATTERN.test(host)) {
    try {
      const originUrl = new URL(`${proto}//${host}`);
      if (
        originUrl.username === "" &&
        originUrl.password === "" &&
        originUrl.pathname === "/"
      ) {
        return new URL(targetPath, originUrl.origin);
      }
    } catch {
      // 非法 Host 组合安全回落
    }
  }

  return new URL(targetPath, request.url);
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
    const loginUrl = buildRedirectUrl(request, "/login");
    const safeNext = sanitizeRedirectPath(`${pathname}${search}`, "/dashboard");
    if (safeNext !== "/dashboard") {
      loginUrl.searchParams.set("next", safeNext);
    }

    const response = NextResponse.redirect(loginUrl, { status: 302 });
    if (token) {
      response.cookies.set(
        cookieName,
        "",
        buildClearedSessionCookieOptions(request)
      );
    }
    response.headers.set("X-Request-Id", requestId);
    return response;
  }

  if (isPublicAuthRoute && session) {
    const dashboardUrl = buildRedirectUrl(request, "/dashboard");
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
