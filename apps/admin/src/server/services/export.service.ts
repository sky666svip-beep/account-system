import {
  buildAdminCacheKey,
  consumeSlidingWindow,
} from "@account-system/shared/cache";
import {
  createBatchedExportStream,
  DEFAULT_EXPORT_BATCH_SIZE,
  DEFAULT_EXPORT_MAX_ROWS,
  formatCsvRow,
  formatJsonlLine,
  UTF8_BOM,
} from "@account-system/shared/export";
import { logger } from "@account-system/shared/http";
import { recordRateLimitBlockMetric } from "@account-system/shared/observability";
import type {
  AdminAuditLogItem,
  AdminExportFormat,
  AdminGlobalSecurityLogItem,
} from "@account-system/shared/types";
import {
  adminAuditRepository,
  type AdminAuditLogFilter,
} from "@/server/repositories/admin-audit.repository";
import { portalAuditQueryRepository } from "@/server/repositories/portal-audit-query.repository";
import type { GlobalSecurityLogFilter } from "@/server/repositories/portal-governance.shared";
import type {
  AdminClientContext,
  AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";
import { AdminServiceError } from "@/server/services/admin-error";

/** 审计日志导出独立滑动窗口限流：每管理员每 5 分钟最多 10 次，防范拖库滥用 */
export const ADMIN_EXPORT_RATE_LIMIT = {
  maxAttempts: 10,
  windowSeconds: 300,
} as const;

const SECURITY_AUDIT_CSV_HEADERS = [
  "id",
  "createdAt",
  "userId",
  "userEmail",
  "userDisplayName",
  "eventType",
  "eventLabel",
  "status",
  "ipAddress",
  "deviceLabel",
  "detail",
] as const;

const ADMIN_AUDIT_CSV_HEADERS = [
  "id",
  "createdAt",
  "adminId",
  "adminEmail",
  "adminDisplayName",
  "action",
  "actionLabel",
  "targetType",
  "targetId",
  "status",
  "ipAddress",
  "deviceLabel",
  "detail",
] as const;

export interface ExportStreamPayload {
  stream: ReadableStream<Uint8Array>;
  contentType: string;
  filename: string;
}

function getExportContentType(format: AdminExportFormat): string {
  return format === "csv"
    ? "text/csv; charset=utf-8"
    : "application/x-ndjson; charset=utf-8";
}

function buildExportFilename(prefix: string, format: AdminExportFormat): string {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const ext = format === "csv" ? "csv" : "jsonl";
  return `${prefix}-${dateStamp}.${ext}`;
}

function summarizeFilter(entries: ReadonlyArray<[string, string | undefined]>): string {
  const parts: string[] = [];
  for (const [key, value] of entries) {
    if (value && value !== "all") {
      parts.push(`${key}=${value}`);
    }
  }
  return parts.length > 0 ? parts.join(", ") : "无额外筛选";
}

/** 独立导出限流守卫（存储异常时降级放行，防止非核心依赖阻断合规导出） */
async function assertAdminExportRateLimit(adminId: string): Promise<void> {
  const key = buildAdminCacheKey("rl", "export", adminId);
  try {
    const state = await consumeSlidingWindow(
      key,
      ADMIN_EXPORT_RATE_LIMIT.maxAttempts,
      ADMIN_EXPORT_RATE_LIMIT.windowSeconds
    );
    if (!state.allowed) {
      recordRateLimitBlockMetric("admin-export", "admin");
      throw new AdminServiceError(
        429,
        "RATE_LIMITED",
        `导出请求过于频繁，请在 ${state.retryAfterSeconds} 秒后重试`,
        { retryAfterSeconds: state.retryAfterSeconds }
      );
    }
  } catch (error) {
    if (error instanceof AdminServiceError) {
      throw error;
    }
    logger.warn("export.service", "导出限流存储异常，已降级放行", {
      error,
      adminId,
    });
  }
}

function formatSecurityLogRow(
  row: AdminGlobalSecurityLogItem,
  format: AdminExportFormat
): string {
  if (format === "jsonl") {
    return formatJsonlLine(row);
  }
  return formatCsvRow([
    row.id,
    row.createdAt,
    row.userId,
    row.userEmail,
    row.userDisplayName,
    row.eventType,
    row.eventLabel,
    row.status,
    row.ipAddress,
    row.deviceLabel,
    row.detail,
  ]);
}

function formatAdminLogRow(
  row: AdminAuditLogItem,
  format: AdminExportFormat
): string {
  if (format === "jsonl") {
    return formatJsonlLine(row);
  }
  return formatCsvRow([
    row.id,
    row.createdAt,
    row.adminId,
    row.adminEmail,
    row.adminDisplayName,
    row.action,
    row.actionLabel,
    row.targetType,
    row.targetId,
    row.status,
    row.ipAddress,
    row.deviceLabel,
    row.detail,
  ]);
}

/** 流式导出全站用户安全审计日志（独立限流 + 游标分批 O(1) 内存 + CSV 防公式注入 + 强制留痕） */
export async function exportGlobalSecurityAuditLogs(params: {
  operator: AuthenticatedAdmin;
  format: AdminExportFormat;
  filter: GlobalSecurityLogFilter;
  context?: AdminClientContext;
}): Promise<ExportStreamPayload> {
  await assertAdminExportRateLimit(params.operator.id);

  const filterSummary = summarizeFilter([
    ["userId", params.filter.userId],
    ["category", params.filter.category],
    ["eventType", params.filter.eventType],
    ["status", params.filter.status],
    ["search", params.filter.search ? "已设置" : undefined],
  ]);

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "audit_logs_exported",
    targetType: "system",
    targetId: "security_audit_logs",
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `导出全站安全审计日志（格式：${params.format.toUpperCase()}，筛选：${filterSummary}）`,
  });

  const stream = createBatchedExportStream<AdminGlobalSecurityLogItem>({
    batchSize: DEFAULT_EXPORT_BATCH_SIZE,
    maxRows: DEFAULT_EXPORT_MAX_ROWS,
    headerChunk:
      params.format === "csv"
        ? `${UTF8_BOM}${formatCsvRow(SECURITY_AUDIT_CSV_HEADERS)}`
        : undefined,
    fetchBatch: ({ cursor, limit }) =>
      portalAuditQueryRepository.listGlobalSecurityAuditLogsBatch({
        filter: params.filter,
        cursor,
        limit,
      }),
    formatRow: (row) => formatSecurityLogRow(row, params.format),
  });

  return {
    stream,
    contentType: getExportContentType(params.format),
    filename: buildExportFilename("security-audit-logs", params.format),
  };
}

/** 流式导出管理员操作审计日志（独立限流 + 游标分批 O(1) 内存 + CSV 防公式注入 + 强制留痕） */
export async function exportAdminAuditLogs(params: {
  operator: AuthenticatedAdmin;
  format: AdminExportFormat;
  filter: AdminAuditLogFilter;
  context?: AdminClientContext;
}): Promise<ExportStreamPayload> {
  await assertAdminExportRateLimit(params.operator.id);

  const filterSummary = summarizeFilter([
    ["adminId", params.filter.adminId],
    ["action", params.filter.action],
    ["targetType", params.filter.targetType],
    ["status", params.filter.status],
    ["search", params.filter.search ? "已设置" : undefined],
  ]);

  // 前置落盘审计并在本次导出流中排除自身刚生成的这条导出记录，既防取消流漏审计又保持快照干净
  const exportAuditId = await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "audit_logs_exported",
    targetType: "system",
    targetId: "admin_audit_logs",
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `导出管理员操作日志（格式：${params.format.toUpperCase()}，筛选：${filterSummary}）`,
  });

  const stream = createBatchedExportStream<AdminAuditLogItem>({
    batchSize: DEFAULT_EXPORT_BATCH_SIZE,
    maxRows: DEFAULT_EXPORT_MAX_ROWS,
    headerChunk:
      params.format === "csv"
        ? `${UTF8_BOM}${formatCsvRow(ADMIN_AUDIT_CSV_HEADERS)}`
        : undefined,
    fetchBatch: ({ cursor, limit }) =>
      adminAuditRepository.listAuditLogsBatch({
        filter: params.filter,
        cursor,
        limit,
        excludeId: exportAuditId,
      }),
    formatRow: (row) => formatAdminLogRow(row, params.format),
  });

  return {
    stream,
    contentType: getExportContentType(params.format),
    filename: buildExportFilename("admin-audit-logs", params.format),
  };
}
