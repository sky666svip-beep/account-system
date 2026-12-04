import type { AdminBatchUserStatusResult } from "@account-system/shared/types";
import { adminBatchUserStatusSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
} from "@/server/http/admin-api-handler";
import { batchUpdatePortalUsersStatusByAdmin } from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 后台批量启用/禁用门户用户（单事务收口 + 跨端缓存失效与黑名单写入，admin+） */
export const POST = createAdminAuthApiHandler(
  "api/admin/users/batch-status",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      adminBatchUserStatusSchema,
      "批量更新用户状态参数无效"
    );
    const result = await batchUpdatePortalUsersStatusByAdmin({
      operator: admin,
      input,
      context: { ip, userAgent },
    });
    return apiSuccess<AdminBatchUserStatusResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "users:write",
    fallbackMessage: "批量调整用户状态失败，请稍后重试",
  }
);
