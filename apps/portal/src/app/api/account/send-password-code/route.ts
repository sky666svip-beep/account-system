import type { SendCodeResult } from "@account-system/shared/types";
import { apiSuccess, createAuthApiHandler } from "@/server/http/api-handler";
import { resolveRequestLocale } from "@account-system/shared/http";
import { sendChangePasswordCode } from "@/server/services/account.service";

export const dynamic = "force-dynamic";

/** 安全中心发送改密验证码：仅向当前已登录用户数据库绑定邮箱投递（未登录返回 401） */
export const POST = createAuthApiHandler(
  "api/account/send-password-code",
  async ({ request, user, requestId, ip }) => {
    const result = await sendChangePasswordCode(
      user.id,
      ip,
      resolveRequestLocale(request)
    );
    return apiSuccess<SendCodeResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "验证码发送失败，请稍后重试" }
);
