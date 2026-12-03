import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { revokeAdminSessionsBySuperAdmin } from "@/server/services/admin-management.service";

export const dynamic = "force-dynamic";

/** 强制下线指定管理员的全部后台活跃会话（仅 super_admin） */
export const POST = createAdminAuthApiHandler<{
  params: Promise<{ adminId: string }>;
}>(
  "api/admin/admins/[adminId]/revoke-sessions",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { adminId: rawAdminId } = await routeContext.params;
    const targetAdminId = parseUuidPathParam(
      rawAdminId,
      "无效的管理员 ID 格式"
    );

    const result = await revokeAdminSessionsBySuperAdmin({
      operator: admin,
      targetAdminId,
      context: { ip, userAgent },
    });

    return apiSuccess<{
      revokedCount: number;
      sessionVersion: number;
      message: string;
    }>(result, { status: 200, requestId });
  },
  {
    permission: "admins:write",
    fallbackMessage: "下线管理员会话失败，请稍后重试",
  }
);
