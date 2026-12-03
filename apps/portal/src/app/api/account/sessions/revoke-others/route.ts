import type { RevokeOtherSessionsResult } from "@account-system/shared/types";
import {
  buildSessionCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
import { apiSuccess, createAuthApiHandler } from "@/server/http/api-handler";
import { revokeOtherSessions } from "@/server/services/security.service";

export const dynamic = "force-dynamic";

/** 一键下线其他所有设备：批量吊销旧会话 + 递增 sessionVersion + 为当前设备重签 HttpOnly Cookie */
export const POST = createAuthApiHandler(
  "api/account/sessions/revoke-others",
  async ({ request, user, requestId, ip, userAgent }) => {
    const outcome = await revokeOtherSessions({
      userId: user.id,
      currentJti: user.sessionId,
      context: { ip, userAgent },
    });

    const response = apiSuccess<RevokeOtherSessionsResult>(outcome.result, {
      status: 200,
      requestId,
    });

    response.cookies.set(
      getAuthCookieName(),
      outcome.token,
      buildSessionCookieOptions(outcome.expiresInSeconds, request)
    );

    return response;
  },
  { fallbackMessage: "一键下线其他设备失败，请稍后重试" }
);
