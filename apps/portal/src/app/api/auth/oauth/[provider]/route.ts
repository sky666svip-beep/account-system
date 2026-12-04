import { NextResponse } from "next/server";
import {
  buildCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
import {
  getOAuthStateCookieName,
  OAUTH_STATE_MAX_AGE_SECONDS,
} from "@/server/auth/oauth";
import { createPublicApiHandler } from "@/server/http/api-handler";
import { getAuthenticatedUser } from "@/server/services/auth.service";
import { startOAuthFlow } from "@/server/services/oauth.service";

export const dynamic = "force-dynamic";

interface OAuthStartRouteContext {
  params: Promise<{ provider: string }>;
}

/**
 * 发起 OAuth 2.0 / OIDC 授权跳转：
 * - 支持 ?mode=login|link 与 ?next=/...（mode=link 强制要求当前已登录）
 * - 生成标准 PKCE S256 与防篡改 HMAC State Cookie（10 分钟有效期，HttpOnly + SameSite=Lax）
 */
export const GET = createPublicApiHandler<OAuthStartRouteContext>(
  "api/auth/oauth/[provider]",
  async ({ request }, routeContext) => {
    const { provider } = await routeContext.params;
    const mode = request.nextUrl.searchParams.get("mode");
    const next = request.nextUrl.searchParams.get("next");

    let currentUserId: string | null = null;
    if (mode === "link") {
      const token = request.cookies.get(getAuthCookieName())?.value;
      const currentUser = await getAuthenticatedUser(token);
      currentUserId = currentUser?.id ?? null;
    }

    const flow = await startOAuthFlow({
      provider,
      mode,
      next,
      currentUserId,
      request,
    });

    const response = NextResponse.redirect(flow.authorizationUrl, {
      status: 302,
    });
    response.cookies.set(
      getOAuthStateCookieName(),
      flow.stateCookieValue,
      buildCookieOptions({
        maxAgeSeconds:
          flow.stateCookieMaxAgeSeconds ?? OAUTH_STATE_MAX_AGE_SECONDS,
        request,
        sameSite: "lax",
      })
    );

    return response;
  },
  { fallbackMessage: "发起第三方授权跳转失败，请稍后重试" }
);
