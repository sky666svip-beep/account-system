import type { ActiveSessionsResult } from "@account-system/shared/types";
import { apiSuccess, createAuthApiHandler } from "@/server/http/api-handler";
import { getActiveSessions } from "@/server/services/security.service";

export const dynamic = "force-dynamic";

/** 查询当前登录用户的多端活跃会话列表 */
export const GET = createAuthApiHandler(
  "api/account/sessions",
  async ({ user, requestId }) => {
    const result = await getActiveSessions(
      user.id,
      user.sessionId,
      user.sessionVersion
    );
    return apiSuccess<ActiveSessionsResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "获取活跃设备列表失败，请稍后重试" }
);
