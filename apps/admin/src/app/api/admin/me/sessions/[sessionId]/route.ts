import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { revokeOwnAdminSession } from "@/server/services/admin-auth.service";

export const dynamic = "force-dynamic";

/** 下线当前管理员自身的单条非当前后台设备会话（统一使用 parseUuidPathParam，禁踢当前端） */
export const DELETE = createAdminAuthApiHandler<{
  params: Promise<{ sessionId: string }>;
}>(
  "api/admin/me/sessions/[sessionId]",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { sessionId: rawSessionId } = await routeContext.params;
    const sessionId = parseUuidPathParam(rawSessionId, "无效的会话标识格式");
    const result = await revokeOwnAdminSession({
      admin,
      targetSessionId: sessionId,
      context: { ip, userAgent },
    });

    return apiSuccess<{ revokedId: string; message: string }>(result, {
      status: 200,
      requestId,
    });
  },
  { fallbackMessage: "下线后台会话失败，请稍后重试" }
);
