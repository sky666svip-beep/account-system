import type { OAuthProviderInfo } from "@account-system/shared/types";
import { apiSuccess, createPublicApiHandler } from "@/server/http/api-handler";
import { listEnabledOAuthProviders } from "@/server/services/oauth.service";

export const dynamic = "force-dynamic";

/** 获取当前已按需配置启用的第三方 OAuth 2.0 / OIDC 登录提供商列表（未配置时返回空数组） */
export const GET = createPublicApiHandler(
  "api/auth/oauth/providers",
  async ({ requestId }) => {
    const providers = listEnabledOAuthProviders();
    return apiSuccess<{ providers: OAuthProviderInfo[] }>(
      { providers },
      { status: 200, requestId }
    );
  },
  { fallbackMessage: "获取第三方登录方式失败，请稍后重试" }
);
