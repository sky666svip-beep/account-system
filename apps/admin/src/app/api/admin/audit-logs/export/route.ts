import { NextResponse } from "next/server";
import { z } from "zod";
import {
  adminExportFormatSchema,
  AUDIT_EVENT_CATEGORIES,
  AUDIT_EVENT_TYPES,
} from "@account-system/shared/validations";
import {
  createAdminAuthApiHandler,
  parseQueryParams,
  REQUEST_ID_HEADER,
} from "@/server/http/admin-api-handler";
import { exportGlobalSecurityAuditLogs } from "@/server/services/export.service";

export const dynamic = "force-dynamic";

const emptyToUndefined = (value: unknown): unknown =>
  value === "" || value === null ? undefined : value;

const securityAuditExportQuerySchema = z.object({
  format: z.preprocess(
    (value) =>
      value === "" || value === null || value === undefined ? "csv" : value,
    adminExportFormatSchema
  ),
  search: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(128, "搜索关键词不能超过 128 个字符").optional()
  ),
  userId: z.preprocess(
    emptyToUndefined,
    z.string().trim().uuid("无效的用户 ID 格式").optional()
  ),
  category: z.preprocess(
    emptyToUndefined,
    z.enum(AUDIT_EVENT_CATEGORIES).default("all")
  ),
  eventType: z.preprocess(
    emptyToUndefined,
    z.enum(AUDIT_EVENT_TYPES).optional()
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["all", "success", "failure"]).default("all")
  ),
});

/** 流式导出全站用户安全审计日志（CSV 防公式注入 / JSONL，auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/audit-logs/export",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const query = parseQueryParams(
      request,
      securityAuditExportQuerySchema,
      "安全审计日志导出参数无效"
    );

    const { stream, contentType, filename } =
      await exportGlobalSecurityAuditLogs({
        operator: admin,
        format: query.format,
        filter: {
          search: query.search,
          userId: query.userId,
          category: query.category,
          eventType: query.eventType,
          status: query.status,
        },
        context: { ip, userAgent },
      });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        [REQUEST_ID_HEADER]: requestId,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
  {
    permission: "audit:read",
    fallbackMessage: "导出全站安全审计日志失败，请稍后重试",
  }
);
