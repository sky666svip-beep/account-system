import type { LoginResult } from "@/lib/types";
import { loginSchema } from "@/lib/validations/auth";
import {
  buildSessionCookieOptions,
  getAuthCookieName,
} from "@/server/auth/jwt";
import {
  apiSuccess,
  createPublicApiHandler,
  parseJsonBody,
} from "@/server/http/api-handler";
import { loginWithPassword } from "@/server/services/auth.service";

export const dynamic = "force-dynamic";

/** 账户邮箱密码登录接口：CSRF 校验 + 限流 + Argon2id 验密 + 签发 HttpOnly JWT Cookie */
export const POST = createPublicApiHandler(
  "api/auth/login",
  async ({ request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      loginSchema,
      "请检查输入的邮箱与密码格式"
    );

    const result = await loginWithPassword({
      email: input.email,
      password: input.password,
      ip,
      userAgent,
    });

    const response = apiSuccess<LoginResult>(
      { user: result.user },
      { status: 200, requestId }
    );

    response.cookies.set(
      getAuthCookieName(),
      result.token,
      buildSessionCookieOptions(result.expiresInSeconds, request)
    );

    return response;
  }
);
