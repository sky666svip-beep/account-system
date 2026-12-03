import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { revokePortalUserSingleSessionByAdmin } from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 后台强踢门户用户的单条活跃会话并写门户黑名单（admin+） */
export const DELETE = createAdminAuthApiHandler<{
  params: Promise<{ userId: string; sessionId: string }>;
}>(
  "api/admin/users/[userId]/sessions/[sessionId]",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { userId: rawUserId, sessionId: rawSessionId } =
      await routeContext.params;
    const userId = parseUuidPathParam(rawUserId, "无效的用户 ID 格式");
    const sessionId = parseUuidPathParam(rawSessionId, "无效的会话 ID 格式");

    const result = await revokePortalUserSingleSessionByAdmin({
      operator: admin,
      userId,
      sessionId,
      context: { ip, userAgent },
    });

    return apiSuccess<{ revokedId: string; message: string }>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "users:write",
    fallbackMessage: "强制下线该用户设备失败，请稍后重试",
  }
);
