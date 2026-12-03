import {
  buildClearedAdminSessionCookieOptions,
  getAdminSessionCookieName,
} from "@/server/auth/admin-jwt";
import {
  apiSuccess,
  createAdminPublicApiHandler,
} from "@/server/http/admin-api-handler";
import { logoutAdmin } from "@/server/services/admin-auth.service";

export const dynamic = "force-dynamic";

/** 管理员退出登录（写入后台黑名单 + 吊销数据库会话 + 清除 admin_session Cookie） */
export const POST = createAdminPublicApiHandler(
  "api/admin/auth/logout",
  async ({ request, requestId, ip, userAgent }) => {
    const cookieName = getAdminSessionCookieName();
    const token = request.cookies.get(cookieName)?.value;

    await logoutAdmin(token, { ip, userAgent });

    const response = apiSuccess<{ loggedOut: true }>(
      { loggedOut: true },
      { status: 200, requestId }
    );

    response.cookies.set(
      cookieName,
      "",
      buildClearedAdminSessionCookieOptions(request)
    );

    return response;
  },
  { fallbackMessage: "退出登录失败，请稍后重试" }
);
