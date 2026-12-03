import type { AdminGlobalSecurityLogListResult } from "@account-system/shared/types";
import { adminSecurityLogQuerySchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseQueryParams,
} from "@/server/http/admin-api-handler";
import { listGlobalSecurityAuditLogs } from "@/server/services/overview-system.service";

export const dynamic = "force-dynamic";

/** 分页检索全站用户安全审计日志（联查 users 邮箱与显示名，auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/audit-logs",
  async ({ request, requestId }) => {
    const query = parseQueryParams(
      request,
      adminSecurityLogQuerySchema,
      "全站安全审计日志查询参数无效"
    );
    const result = await listGlobalSecurityAuditLogs(query);
    return apiSuccess<AdminGlobalSecurityLogListResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "audit:read",
    fallbackMessage: "查询全站安全审计日志失败，请稍后重试",
  }
);
