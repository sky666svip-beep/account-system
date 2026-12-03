import type { AdminLoginResult } from "@account-system/shared/types";
import { adminLoginSchema } from "@account-system/shared/validations";
import {
  buildAdminSessionCookieOptions,
  getAdminSessionCookieName,
} from "@/server/auth/admin-jwt";
import {
  apiSuccess,
  createAdminPublicApiHandler,
  parseJsonBody,
} from "@/server/http/admin-api-handler";
import { loginAdmin } from "@/server/services/admin-auth.service";

export const dynamic = "force-dynamic";

/** 管理员邮箱密码登录（独立密钥 + 独立 Cookie + IP/邮箱双维度限流 + 审计留痕） */
export const POST = createAdminPublicApiHandler(
  "api/admin/auth/login",
  async ({ request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      adminLoginSchema,
      "请检查登录邮箱与密码格式"
    );

    const result = await loginAdmin({
      email: input.email,
      password: input.password,
      ip,
      userAgent,
    });

    const response = apiSuccess<AdminLoginResult>(
      { admin: result.admin },
      { status: 200, requestId }
    );

    response.cookies.set(
      getAdminSessionCookieName(),
      result.token,
      buildAdminSessionCookieOptions(result.expiresInSeconds, request)
    );

    return response;
  },
  { fallbackMessage: "管理员登录服务暂时不可用，请稍后重试" }
);
