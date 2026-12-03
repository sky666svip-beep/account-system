import type { ResetPasswordResult } from "@account-system/shared/types";
import {
  buildClearedSessionCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
import {
  apiSuccess,
  createPublicApiHandler,
  parseJsonBody,
} from "@/server/http/api-handler";
import { resetPassword } from "@/server/services/auth.service";

export const dynamic = "force-dynamic";

/** 找回并重置密码接口：校验邮箱验证码与强密码，递增 sessionVersion 并清除旧 Cookie 强制踢全端 */
export const POST = createPublicApiHandler(
  "api/auth/reset-password",
  async ({ request, requestId, ip, userAgent }) => {
    const rawBody = await parseJsonBody(request);
    const result = await resetPassword(rawBody, ip, userAgent);

    const response = apiSuccess<ResetPasswordResult>(result, {
      status: 200,
      requestId,
    });

    response.cookies.set(
      getAuthCookieName(),
      "",
      buildClearedSessionCookieOptions(request)
    );

    return response;
  },
  { fallbackMessage: "密码重置服务暂时不可用，请稍后重试" }
);
