import { NextResponse } from "next/server";
import { z } from "zod";
import {
  adminAuditActionSchema,
  adminAuditTargetTypeSchema,
  adminExportFormatSchema,
} from "@account-system/shared/validations";
import {
  createAdminAuthApiHandler,
  parseQueryParams,
  REQUEST_ID_HEADER,
} from "@/server/http/admin-api-handler";
import { exportAdminAuditLogs } from "@/server/services/export.service";

export const dynamic = "force-dynamic";

const emptyToUndefined = (value: unknown): unknown =>
  value === "" || value === null ? undefined : value;

const adminAuditExportQuerySchema = z.object({
  format: z.preprocess(
    (value) =>
      value === "" || value === null || value === undefined ? "csv" : value,
    adminExportFormatSchema
  ),
  search: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(128, "搜索关键词不能超过 128 个字符").optional()
  ),
  adminId: z.preprocess(
    emptyToUndefined,
    z.string().trim().uuid("无效的管理员 ID 格式").optional()
  ),
  action: z.preprocess(emptyToUndefined, adminAuditActionSchema.optional()),
  targetType: z.preprocess(
    emptyToUndefined,
    adminAuditTargetTypeSchema.optional()
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["all", "success", "failure"]).default("all")
  ),
});

/** 流式导出管理员操作审计日志（CSV 防公式注入 / JSONL，auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/admin-logs/export",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const query = parseQueryParams(
      request,
      adminAuditExportQuerySchema,
      "管理员操作日志导出参数无效"
    );

    const { stream, contentType, filename } = await exportAdminAuditLogs({
      operator: admin,
      format: query.format,
      filter: {
        search: query.search,
        adminId: query.adminId,
        action: query.action,
        targetType: query.targetType,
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
    fallbackMessage: "导出管理员操作日志失败，请稍后重试",
  }
);
