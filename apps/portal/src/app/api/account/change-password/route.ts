import type { ChangePasswordResult } from "@account-system/shared/types";
import {
  buildSessionCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
import {
  apiSuccess,
  createAuthApiHandler,
  parseJsonBody,
} from "@/server/http/api-handler";
import { changePassword } from "@/server/services/account.service";

export const dynamic = "force-dynamic";

/** 安全中心修改密码接口：双重校验通过后递增 sessionVersion，为当前设备重签 Cookie 同时踢出其他旧设备 */
export const POST = createAuthApiHandler(
  "api/account/change-password",
  async ({ request, user, requestId, ip, userAgent }) => {
    const rawBody = await parseJsonBody(request);
    const outcome = await changePassword(user.id, rawBody, {
      currentJti: user.sessionId,
      ip,
      userAgent,
    });

    const response = apiSuccess<ChangePasswordResult>(outcome.result, {
      status: 200,
      requestId,
    });

    response.cookies.set(
      getAuthCookieName(),
      outcome.token,
      buildSessionCookieOptions(outcome.expiresInSeconds, request)
    );

    return response;
  },
  { fallbackMessage: "修改密码失败，请稍后重试" }
);
