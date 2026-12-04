import type { UserIdentitiesResult } from "@account-system/shared/types";
import { apiSuccess, createAuthApiHandler } from "@/server/http/api-handler";
import { getUserIdentities } from "@/server/services/oauth.service";

export const dynamic = "force-dynamic";

/** 获取当前已登录用户的第三方关联身份列表、本地设密状态及可绑定提供商 */
export const GET = createAuthApiHandler(
  "api/account/identities",
  async ({ user, requestId }) => {
    const result = await getUserIdentities(user.id);
    return apiSuccess<UserIdentitiesResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "获取已关联第三方身份失败，请稍后重试" }
);
