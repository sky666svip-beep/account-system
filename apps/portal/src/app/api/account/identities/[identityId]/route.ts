import type { UnlinkIdentityResult } from "@account-system/shared/types";
import {
  apiSuccess,
  createAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/api-handler";
import { unlinkUserIdentity } from "@/server/services/oauth.service";

export const dynamic = "force-dynamic";

interface UnlinkIdentityRouteContext {
  params: Promise<{ identityId: string }>;
}

/** 解绑当前用户的指定第三方身份（含防自锁校验，禁止移除唯一登录方式） */
export const DELETE = createAuthApiHandler<UnlinkIdentityRouteContext>(
  "api/account/identities/[identityId]",
  async ({ user, requestId, ip, userAgent }, routeContext) => {
    const { identityId } = await routeContext.params;
    const validIdentityId = parseUuidPathParam(
      identityId,
      "无效的外部身份标识格式"
    );

    const result = await unlinkUserIdentity({
      userId: user.id,
      identityId: validIdentityId,
      context: { ip, userAgent },
    });

    return apiSuccess<UnlinkIdentityResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "解绑第三方身份失败，请稍后重试" }
);
