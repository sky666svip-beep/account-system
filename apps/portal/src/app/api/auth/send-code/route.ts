import type { SendCodeResult } from "@account-system/shared/types";
import { sendCodeSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createPublicApiHandler,
  parseJsonBody,
} from "@/server/http/api-handler";
import { resolveRequestLocale } from "@account-system/shared/http";
import { sendPublicVerificationCode } from "@/server/services/auth.service";

export const dynamic = "force-dynamic";

/** 公开认证场景发送 6 位邮箱验证码（支持注册与找回密码，注册强制主流邮箱白名单） */
export const POST = createPublicApiHandler(
  "api/auth/send-code",
  async ({ request, requestId, ip }) => {
    const input = await parseJsonBody(
      request,
      sendCodeSchema,
      "请检查输入的邮箱地址与请求类型"
    );

    const result = await sendPublicVerificationCode({
      email: input.email,
      purpose: input.purpose,
      ip,
      locale: resolveRequestLocale(request),
    });

    return apiSuccess<SendCodeResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "验证码服务暂时不可用，请稍后重试" }
);
