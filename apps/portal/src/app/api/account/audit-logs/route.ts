import type { AuditLogListResult } from "@account-system/shared/types";
import { apiSuccess, createAuthApiHandler } from "@/server/http/api-handler";
import { getAuditLogs } from "@/server/services/security.service";

export const dynamic = "force-dynamic";

/** 按分类与分页查询当前登录用户的安全审计日志 */
export const GET = createAuthApiHandler(
  "api/account/audit-logs",
  async ({ request, user, requestId }) => {
    const searchParams = request.nextUrl.searchParams;
    const result = await getAuditLogs(user.id, {
      limit: searchParams.get("limit"),
      offset: searchParams.get("offset"),
      category: searchParams.get("category"),
      cursor: searchParams.get("cursor"),
    });

    return apiSuccess<AuditLogListResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "获取安全审计日志失败，请稍后重试" }
);
