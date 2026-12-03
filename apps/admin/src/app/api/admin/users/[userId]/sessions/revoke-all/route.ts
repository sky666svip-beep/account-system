import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { revokeAllPortalUserSessionsByAdmin } from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 后台一键强制下线门户用户全端会话（递增 session_version + DEL 缓存 + 门户黑名单，admin+） */
export const POST = createAdminAuthApiHandler<{
  params: Promise<{ userId: string }>;
}>(
  "api/admin/users/[userId]/sessions/revoke-all",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { userId: rawUserId } = await routeContext.params;
    const userId = parseUuidPathParam(rawUserId, "无效的用户 ID 格式");

    const result = await revokeAllPortalUserSessionsByAdmin({
      operator: admin,
      userId,
      context: { ip, userAgent },
    });

    return apiSuccess<{
      revokedCount: number;
      sessionVersion: number;
      message: string;
    }>(result, { status: 200, requestId });
  },
  {
    permission: "users:write",
    fallbackMessage: "强制下线用户全端会话失败，请稍后重试",
  }
);
