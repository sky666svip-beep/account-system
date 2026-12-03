import type { AccountProfile } from "@account-system/shared/types";
import {
  apiSuccess,
  createAuthApiHandler,
  parseJsonBody,
} from "@/server/http/api-handler";
import { toAccountProfile } from "@/server/repositories/user.repository";
import { updateCurrentAccount } from "@/server/services/account.service";

export const dynamic = "force-dynamic";

/** 获取当前登录用户的完整账户资料（优先命中缓存） */
export const GET = createAuthApiHandler(
  "api/account:GET",
  async ({ user, requestId }) => {
    return apiSuccess<AccountProfile>(toAccountProfile(user), {
      status: 200,
      requestId,
    });
  },
  { fallbackMessage: "获取账户资料失败，请稍后重试" }
);

/** 更新当前登录用户的基本资料（CSRF 校验 + Zod 校验 + 先写库后删缓存） */
export const PATCH = createAuthApiHandler(
  "api/account:PATCH",
  async ({ request, user, requestId, ip, userAgent }) => {
    const rawBody = await parseJsonBody(request);
    const updatedProfile = await updateCurrentAccount(user.id, rawBody, {
      ip,
      userAgent,
    });

    return apiSuccess<AccountProfile>(updatedProfile, {
      status: 200,
      requestId,
    });
  },
  { fallbackMessage: "保存资料失败，请稍后重试" }
);
