import type { RevokeSessionResult } from "@account-system/shared/types";
import { apiSuccess, createAuthApiHandler } from "@/server/http/api-handler";
import { revokeSingleSession } from "@/server/services/security.service";

export const dynamic = "force-dynamic";

/** 远程下线单台非当前设备（校验归属权、禁止踢当前设备、同步写入 Redis 黑名单） */
export const DELETE = createAuthApiHandler<{
  params: Promise<{ sessionId: string }>;
}>(
  "api/account/sessions/[sessionId]",
  async ({ user, requestId, ip, userAgent }, routeContext) => {
    const { sessionId } = await routeContext.params;
    const result = await revokeSingleSession({
      userId: user.id,
      targetSessionId: sessionId,
      currentJti: user.sessionId,
      context: { ip, userAgent },
    });

    return apiSuccess<RevokeSessionResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "下线该设备失败，请稍后重试" }
);
