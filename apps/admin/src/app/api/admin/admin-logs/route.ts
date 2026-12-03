import type { AdminAuditLogListResult } from "@account-system/shared/types";
import { adminAuditLogQuerySchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseQueryParams,
} from "@/server/http/admin-api-handler";
import { listAdminAuditLogs } from "@/server/services/overview-system.service";

export const dynamic = "force-dynamic";

/** 分页查询管理员操作审计日志（联查 admin_users 邮箱与显示名，auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/admin-logs",
  async ({ request, requestId }) => {
    const query = parseQueryParams(
      request,
      adminAuditLogQuerySchema,
      "管理员操作日志查询参数无效"
    );
    const result = await listAdminAuditLogs(query);
    return apiSuccess<AdminAuditLogListResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "audit:read",
    fallbackMessage: "查询管理员操作日志失败，请稍后重试",
  }
);
