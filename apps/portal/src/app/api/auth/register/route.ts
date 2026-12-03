import type { RegisterResult } from "@account-system/shared/types";
import {
  buildSessionCookieOptions,
  getAuthCookieName,
} from "@account-system/shared/auth/jwt";
import {
  apiSuccess,
  createPublicApiHandler,
  parseJsonBody,
} from "@/server/http/api-handler";
import { registerUser } from "@/server/services/auth.service";

export const dynamic = "force-dynamic";

/** 新用户自助注册接口：校验主流邮箱白名单、强密码与 OTP，创建账户并自动签发 HttpOnly Cookie */
export const POST = createPublicApiHandler(
  "api/auth/register",
  async ({ request, requestId, ip, userAgent }) => {
    const rawBody = await parseJsonBody(request);
    const result = await registerUser(rawBody, { ip, userAgent });

    const response = apiSuccess<RegisterResult>(
      { user: result.user },
      { status: 201, requestId }
    );

    response.cookies.set(
      getAuthCookieName(),
      result.token,
      buildSessionCookieOptions(result.expiresInSeconds, request)
    );

    return response;
  },
  { fallbackMessage: "注册服务暂时不可用，请稍后重试" }
);
