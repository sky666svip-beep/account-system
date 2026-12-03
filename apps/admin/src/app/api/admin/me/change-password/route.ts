import { adminChangePasswordSchema } from "@account-system/shared/validations";
import {
  buildAdminSessionCookieOptions,
  getAdminSessionCookieName,
} from "@/server/auth/admin-jwt";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
} from "@/server/http/admin-api-handler";
import { changeOwnAdminPassword } from "@/server/services/admin-auth.service";

export const dynamic = "force-dynamic";

/** 管理员自主修改密码（升级会话版本、强制下线其他后台端并重签当前端 Cookie） */
export const POST = createAdminAuthApiHandler(
  "api/admin/me/change-password",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      adminChangePasswordSchema,
      "请检查密码修改输入格式"
    );

    const result = await changeOwnAdminPassword({
      admin,
      input,
      context: { ip, userAgent },
    });

    const response = apiSuccess<{ changed: true; message: string }>(
      { changed: result.changed, message: result.message },
      { status: 200, requestId }
    );

    response.cookies.set(
      getAdminSessionCookieName(),
      result.token,
      buildAdminSessionCookieOptions(result.expiresInSeconds, request)
    );

    return response;
  },
  { fallbackMessage: "修改密码失败，请稍后重试" }
);
