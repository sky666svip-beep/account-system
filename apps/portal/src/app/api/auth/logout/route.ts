import {
  buildClearedSessionCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
import { apiSuccess, createPublicApiHandler } from "@/server/http/api-handler";
import { logoutSession } from "@/server/services/auth.service";

export const dynamic = "force-dynamic";

/** 安全登出接口：将当前 Token JTI 写入黑名单、标记会话吊销并立即清除会话 Cookie */
export const POST = createPublicApiHandler(
  "api/auth/logout",
  async ({ request, requestId, ip, userAgent }) => {
    const cookieName = getAuthCookieName();
    const token = request.cookies.get(cookieName)?.value;

    await logoutSession(token, { ip, userAgent });

    const response = apiSuccess<{ loggedOut: true }>(
      { loggedOut: true },
      { status: 200, requestId }
    );

    response.cookies.set(
      cookieName,
      "",
      buildClearedSessionCookieOptions(request)
    );

    return response;
  },
  { fallbackMessage: "退出登录失败，请稍后重试" }
);
