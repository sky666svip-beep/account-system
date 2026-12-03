import { adminResetUserPasswordSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { resetPortalUserPasswordByAdmin } from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 后台重置门户用户登录密码并强制全端下线（admin+） */
export const POST = createAdminAuthApiHandler<{
  params: Promise<{ userId: string }>;
}>(
  "api/admin/users/[userId]/reset-password",
  async ({ admin, request, requestId, ip, userAgent }, routeContext) => {
    const { userId: rawUserId } = await routeContext.params;
    const userId = parseUuidPathParam(rawUserId, "无效的用户 ID 格式");
    const input = await parseJsonBody(
      request,
      adminResetUserPasswordSchema,
      "请检查重置密码参数格式"
    );

    const result = await resetPortalUserPasswordByAdmin({
      operator: admin,
      userId,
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
    permission: "users:write",
    fallbackMessage: "重置用户密码失败，请稍后重试",
  }
);
