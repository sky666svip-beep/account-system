import type { AccountProfile } from "@account-system/shared/types";
import { adminUpdateUserStatusSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { updatePortalUserStatusByAdmin } from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 后台启用或禁用门户用户（禁用时跨端强制下线并双侧审计，admin+） */
export const PATCH = createAdminAuthApiHandler<{
  params: Promise<{ userId: string }>;
}>(
  "api/admin/users/[userId]/status",
  async ({ admin, request, requestId, ip, userAgent }, routeContext) => {
    const { userId: rawUserId } = await routeContext.params;
    const userId = parseUuidPathParam(rawUserId, "无效的用户 ID 格式");
    const input = await parseJsonBody(
      request,
      adminUpdateUserStatusSchema,
      "请检查账户状态变更参数"
    );

    const result = await updatePortalUserStatusByAdmin({
      operator: admin,
      userId,
      input,
      context: { ip, userAgent },
    });

    return apiSuccess<{
      user: AccountProfile & { sessionVersion: number };
      revokedSessionsCount: number;
    }>(result, { status: 200, requestId });
  },
  {
    permission: "users:write",
    fallbackMessage: "调整用户状态失败，请稍后重试",
  }
);
