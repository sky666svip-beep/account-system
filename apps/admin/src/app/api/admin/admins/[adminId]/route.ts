import type { AdminAccountListItem } from "@account-system/shared/types";
import { adminUpdateAccountSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { updateAdminAccount } from "@/server/services/admin-management.service";

export const dynamic = "force-dynamic";

/** 更新管理员账号信息/角色/状态（含防自我降权与最后一位超管保护，仅 super_admin） */
export const PATCH = createAdminAuthApiHandler<{
  params: Promise<{ adminId: string }>;
}>(
  "api/admin/admins/[adminId]",
  async ({ admin, request, requestId, ip, userAgent }, routeContext) => {
    const { adminId: rawAdminId } = await routeContext.params;
    const targetAdminId = parseUuidPathParam(
      rawAdminId,
      "无效的管理员 ID 格式"
    );
    const input = await parseJsonBody(
      request,
      adminUpdateAccountSchema,
      "请检查更新管理员的提交参数"
    );

    const updated = await updateAdminAccount({
      operator: admin,
      targetAdminId,
      input,
      context: { ip, userAgent },
    });

    return apiSuccess<{ admin: AdminAccountListItem }>(
      { admin: updated },
      { status: 200, requestId }
    );
  },
  {
    permission: "admins:write",
    fallbackMessage: "更新管理员信息失败，请稍后重试",
  }
);
