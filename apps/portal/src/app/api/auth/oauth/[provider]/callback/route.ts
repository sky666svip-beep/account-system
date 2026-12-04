import { NextResponse } from "next/server";
import {
  buildClearedCookieOptions,
  buildSessionCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
import { DomainServiceError, logger } from "@account-system/shared/http";
import {
  getOAuthStateCookieName,
  resolveAppBaseUrl,
  verifyOAuthStateCookie,
} from "@/server/auth/oauth";
import { createPublicApiHandler } from "@/server/http/api-handler";
import { getAuthenticatedUser } from "@/server/services/auth.service";
import { completeOAuthCallback } from "@/server/services/oauth.service";

export const dynamic = "force-dynamic";

interface OAuthCallbackRouteContext {
  params: Promise<{ provider: string }>;
}

function buildErrorRedirectUrl(params: {
  baseUrl: string;
  mode: "login" | "link";
  errorCode: string;
}): URL {
  const targetPath = params.mode === "link" ? "/dashboard/security" : "/login";
  const url = new URL(targetPath, params.baseUrl);
  url.searchParams.set("oauth_error", params.errorCode);
  return url;
}

/**
 * OAuth 2.0 / OIDC 授权回调处理路由：
 * - 校验 HMAC 签名 State Cookie 与 PKCE / Nonce 后完成登录建会话或绑定外部身份
 * - 无论成功或失败均立刻清除一次性 State Cookie，并安全 302 回跳站内净化路径
 */
export const GET = createPublicApiHandler<OAuthCallbackRouteContext>(
  "api/auth/oauth/[provider]/callback",
  async ({ request, requestId, ip, userAgent }, routeContext) => {
    const { provider } = await routeContext.params;
    const stateCookieName = getOAuthStateCookieName();
    const rawStateCookie = request.cookies.get(stateCookieName)?.value;
    const peekedState = verifyOAuthStateCookie(rawStateCookie);
    const fallbackMode = peekedState?.mode === "link" ? "link" : "login";
    const baseUrl = resolveAppBaseUrl(request);

    const searchParams = request.nextUrl.searchParams;
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const oauthError = searchParams.get("error");

    const sessionToken = request.cookies.get(getAuthCookieName())?.value;
    const currentUser =
      fallbackMode === "link" ? await getAuthenticatedUser(sessionToken) : null;

    const clearStateCookie = (res: NextResponse) => {
      res.cookies.set(
        stateCookieName,
        "",
        buildClearedCookieOptions({ request, sameSite: "lax" })
      );
    };

    try {
      const outcome = await completeOAuthCallback({
        provider,
        code,
        state,
        oauthError,
        stateCookieValue: rawStateCookie,
        currentUserId: currentUser?.id ?? null,
        request,
        context: { ip, userAgent },
      });

      const targetUrl = new URL(outcome.redirectTo, baseUrl);
      if (outcome.mode === "link") {
        targetUrl.searchParams.set("oauth_linked", outcome.provider);
      }

      const response = NextResponse.redirect(targetUrl, { status: 302 });
      clearStateCookie(response);

      if (outcome.mode === "login") {
        response.cookies.set(
          getAuthCookieName(),
          outcome.token,
          buildSessionCookieOptions(outcome.expiresInSeconds, request)
        );
      }

      return response;
    } catch (error) {
      let errorCode = "OAUTH_CALLBACK_FAILED";
      if (error instanceof DomainServiceError) {
        errorCode = error.code;
      } else {
        logger.error(
          "api/auth/oauth/[provider]/callback",
          "第三方登录回调发生未预期异常",
          { error, provider },
          requestId
        );
      }

      const errorUrl = buildErrorRedirectUrl({
        baseUrl,
        mode: fallbackMode,
        errorCode,
      });
      const response = NextResponse.redirect(errorUrl, { status: 302 });
      clearStateCookie(response);
      return response;
    }
  },
  { fallbackMessage: "处理第三方登录回调失败，请稍后重试" }
);
