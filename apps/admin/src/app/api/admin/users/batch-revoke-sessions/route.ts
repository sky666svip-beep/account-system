import type { AdminBatchRevokeSessionsResult } from "@account-system/shared/types";
import { adminBatchRevokeSessionsSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
} from "@/server/http/admin-api-handler";
import { batchRevokePortalUsersSessionsByAdmin } from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 后台批量强制下线门户用户全端会话（单事务升版吊销 + 跨端缓存失效与黑名单写入，admin+） */
export const POST = createAdminAuthApiHandler(
  "api/admin/users/batch-revoke-sessions",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      adminBatchRevokeSessionsSchema,
      "批量强制下线会话参数无效"
    );
    const result = await batchRevokePortalUsersSessionsByAdmin({
      operator: admin,
      input,
      context: { ip, userAgent },
    });
    return apiSuccess<AdminBatchRevokeSessionsResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "users:write",
    fallbackMessage: "批量强制下线用户会话失败，请稍后重试",
  }
);
