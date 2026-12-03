import { adminResetAdminPasswordSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { resetAdminPasswordBySuperAdmin } from "@/server/services/admin-management.service";

export const dynamic = "force-dynamic";

/** 重置指定管理员密码并强制下线其全端后台会话（仅 super_admin） */
export const POST = createAdminAuthApiHandler<{
  params: Promise<{ adminId: string }>;
}>(
  "api/admin/admins/[adminId]/reset-password",
  async ({ admin, request, requestId, ip, userAgent }, routeContext) => {
    const { adminId: rawAdminId } = await routeContext.params;
    const targetAdminId = parseUuidPathParam(
      rawAdminId,
      "无效的管理员 ID 格式"
    );
    const input = await parseJsonBody(
      request,
      adminResetAdminPasswordSchema,
      "请检查重置管理员密码的参数格式"
    );

    const result = await resetAdminPasswordBySuperAdmin({
      operator: admin,
      targetAdminId,
      input,
      context: { ip, userAgent },
    });

    return apiSuccess<{
      reset: true;
      revokedSessionsCount: number;
      message: string;
    }>(result, { status: 200, requestId });
  },
  {
    permission: "admins:write",
    fallbackMessage: "重置管理员密码失败，请稍后重试",
  }
);
