import { and, desc, eq, ilike, ne, or, sql, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import {
  db,
  ensureDatabaseReady,
  escapeLikePattern,
} from "@account-system/shared/db";
import {
  adminAuditLogs,
  adminUsers,
} from "@account-system/shared/db/schema";
import type {
  AdminAuditAction,
  AdminAuditLogItem,
  AdminAuditLogListResult,
  AdminAuditTargetType,
  AuditEventStatus,
} from "@account-system/shared/types";
import {
  adminAuditActionSchema,
  adminAuditTargetTypeSchema,
  getAdminAuditActionLabel,
  parseUserAgent,
  type AdminAuditLogQueryInput,
} from "@account-system/shared/validations";
import {
  buildTimestampDescKeysetCondition,
  decodeTimestampDescCursor,
  encodeTimestampDescCursor,
} from "@/server/repositories/keyset-helper";
import { AdminServiceError } from "@/server/services/admin-error";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RecordAdminAuditLogInput {
  adminId: string;
  action: AdminAuditAction;
  targetType: AdminAuditTargetType;
  targetId?: string;
  status: AuditEventStatus;
  ipAddress?: string;
  userAgent?: string | null;
  detail?: string;
}

const ADMIN_AUDIT_LOG_SELECT = {
  id: adminAuditLogs.id,
  adminId: adminAuditLogs.adminId,
  adminEmail: adminUsers.email,
  adminDisplayName: adminUsers.displayName,
  action: adminAuditLogs.action,
  targetType: adminAuditLogs.targetType,
  targetId: adminAuditLogs.targetId,
  status: adminAuditLogs.status,
  ipAddress: adminAuditLogs.ipAddress,
  deviceLabel: adminAuditLogs.deviceLabel,
  detail: adminAuditLogs.detail,
  createdAt: adminAuditLogs.createdAt,
};

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function mapAdminAuditLogRow(row: {
  id: string;
  adminId: string;
  adminEmail: string | null;
  adminDisplayName: string | null;
  action: AdminAuditAction;
  targetType: AdminAuditTargetType;
  targetId: string;
  status: AuditEventStatus;
  ipAddress: string;
  deviceLabel: string;
  detail: string;
  createdAt: Date;
}): AdminAuditLogItem {
  return {
    id: row.id,
    adminId: row.adminId,
    adminEmail: row.adminEmail ?? "",
    // 关联管理员为空时返回空串，由前端按当前语言渲染双语兜底文案
    adminDisplayName: row.adminDisplayName ?? "",
    action: row.action,
    actionLabel: getAdminAuditActionLabel(row.action),
    targetType: row.targetType,
    targetId: row.targetId,
    status: row.status,
    ipAddress: row.ipAddress,
    deviceLabel: row.deviceLabel,
    detail: row.detail,
    createdAt: row.createdAt.toISOString(),
  };
}

export type AdminAuditLogFilter = Pick<
  AdminAuditLogQueryInput,
  "search" | "adminId" | "action" | "targetType" | "status"
>;

function buildAdminAuditLogConditions(filter: AdminAuditLogFilter): {
  conditions: SQL[];
  needsAdminJoinForCount: boolean;
} {
  const conditions: SQL[] = [];
  let needsAdminJoinForCount = false;

  if (filter.adminId) {
    conditions.push(eq(adminAuditLogs.adminId, filter.adminId));
  }
  if (filter.action) {
    conditions.push(eq(adminAuditLogs.action, filter.action));
  }
  if (filter.targetType) {
    conditions.push(eq(adminAuditLogs.targetType, filter.targetType));
  }
  if (filter.status !== "all") {
    conditions.push(eq(adminAuditLogs.status, filter.status));
  }
  if (filter.search) {
    const keyword = filter.search.trim();
    if (UUID_PATTERN.test(keyword)) {
      // 命中 UUID 直接走等值匹配，规避关联 admin_users 的多列 OR ILIKE 全表扫描
      const normalizedUuid = keyword.toLowerCase();
      conditions.push(
        or(
          eq(adminAuditLogs.id, normalizedUuid),
          eq(adminAuditLogs.adminId, normalizedUuid),
          eq(adminAuditLogs.targetId, normalizedUuid)
        )!
      );
    } else {
      needsAdminJoinForCount = true;
      const pattern = `%${escapeLikePattern(keyword)}%`;
      conditions.push(
        or(
          ilike(adminUsers.email, pattern),
          ilike(adminUsers.displayName, pattern),
          ilike(adminAuditLogs.targetId, pattern),
          ilike(adminAuditLogs.ipAddress, pattern),
          ilike(adminAuditLogs.detail, pattern)
        )!
      );
    }
  }

  return { conditions, needsAdminJoinForCount };
}

/** 管理员操作审计日志数据访问层 */
export const adminAuditRepository = {
  /** 写入单条管理员操作审计日志（支持内置与合规自定义业务 action/targetType，严禁包含密码等明文凭据） */
  async recordAuditLog(params: RecordAdminAuditLogInput): Promise<string> {
    const parsedAction = adminAuditActionSchema.safeParse(params.action);
    if (!parsedAction.success) {
      throw new AdminServiceError(
        400,
        "VALIDATION_ERROR",
        parsedAction.error.issues[0]?.message ?? "无效的管理员审计动作标识"
      );
    }

    const parsedTargetType = adminAuditTargetTypeSchema.safeParse(
      params.targetType
    );
    if (!parsedTargetType.success) {
      throw new AdminServiceError(
        400,
        "VALIDATION_ERROR",
        parsedTargetType.error.issues[0]?.message ?? "无效的审计目标实体类型标识"
      );
    }

    await ensureDatabaseReady();
    const { deviceLabel } = parseUserAgent(params.userAgent);
    const id = uuidv7();

    await db.insert(adminAuditLogs).values({
      id,
      adminId: params.adminId,
      action: parsedAction.data,
      targetType: parsedTargetType.data,
      targetId: truncate(params.targetId?.trim() || "", 64),
      status: params.status,
      ipAddress: truncate(params.ipAddress?.trim() || "127.0.0.1", 64),
      deviceLabel: truncate(deviceLabel, 128),
      detail: truncate(params.detail?.trim() || "", 512),
      createdAt: new Date(),
    });

    return id;
  },

  /** 分页筛选查询管理员操作审计日志（支持 Keyset 游标分页、UUID 精确短路与无搜索去 LEFT JOIN COUNT） */
  async listAuditLogs(
    query: AdminAuditLogQueryInput
  ): Promise<AdminAuditLogListResult> {
    await ensureDatabaseReady();

    const { conditions, needsAdminJoinForCount } =
      buildAdminAuditLogConditions(query);
    const filterWhereClause =
      conditions.length > 0 ? and(...conditions) : undefined;
    const dataConditions = [...conditions];
    const hasCursor = Boolean(query.cursor);

    if (query.cursor) {
      const decodedCursor = decodeTimestampDescCursor(query.cursor);
      dataConditions.push(
        buildTimestampDescKeysetCondition(
          adminAuditLogs.createdAt,
          adminAuditLogs.id,
          decodedCursor
        )
      );
    }

    const dataWhereClause =
      dataConditions.length > 0 ? and(...dataConditions) : undefined;

    const countQuery = needsAdminJoinForCount
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(adminAuditLogs)
          .leftJoin(adminUsers, eq(adminAuditLogs.adminId, adminUsers.id))
          .where(filterWhereClause)
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(adminAuditLogs)
          .where(filterWhereClause);

    const baseDataQuery = db
      .select(ADMIN_AUDIT_LOG_SELECT)
      .from(adminAuditLogs)
      .leftJoin(adminUsers, eq(adminAuditLogs.adminId, adminUsers.id))
      .where(dataWhereClause)
      .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
      .limit(query.limit + 1);

    const [countResult, fetchedRows] = await Promise.all([
      countQuery,
      hasCursor ? baseDataQuery : baseDataQuery.offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const hasMore = fetchedRows.length > query.limit;
    const rows = hasMore ? fetchedRows.slice(0, query.limit) : fetchedRows;
    const logs: AdminAuditLogItem[] = rows.map(mapAdminAuditLogRow);
    const lastRow = rows[rows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeTimestampDescCursor(lastRow.createdAt, lastRow.id)
        : null;

    return {
      logs,
      total,
      limit: query.limit,
      offset: hasCursor ? 0 : query.offset,
      hasMore,
      nextCursor,
    };
  },

  /** 按游标分批读取管理员操作审计日志（无 COUNT(*)，专供流式导出） */
  async listAuditLogsBatch(params: {
    filter: AdminAuditLogFilter;
    cursor: string | null;
    limit: number;
    excludeId?: string;
  }): Promise<{
    rows: AdminAuditLogItem[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    await ensureDatabaseReady();

    const { conditions } = buildAdminAuditLogConditions(params.filter);
    if (params.excludeId) {
      conditions.push(ne(adminAuditLogs.id, params.excludeId));
    }
    if (params.cursor) {
      const decodedCursor = decodeTimestampDescCursor(params.cursor);
      conditions.push(
        buildTimestampDescKeysetCondition(
          adminAuditLogs.createdAt,
          adminAuditLogs.id,
          decodedCursor
        )
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const fetchedRows = await db
      .select(ADMIN_AUDIT_LOG_SELECT)
      .from(adminAuditLogs)
      .leftJoin(adminUsers, eq(adminAuditLogs.adminId, adminUsers.id))
      .where(whereClause)
      .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
      .limit(params.limit + 1);

    const hasMore = fetchedRows.length > params.limit;
    const pageRows = hasMore ? fetchedRows.slice(0, params.limit) : fetchedRows;
    const lastRow = pageRows[pageRows.length - 1];

    return {
      rows: pageRows.map(mapAdminAuditLogRow),
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? encodeTimestampDescCursor(lastRow.createdAt, lastRow.id)
          : null,
    };
  },

  /** 获取最近 N 条管理员操作记录（无 COUNT(*)，直接命中 created_at 索引供概览页高速读取） */
  async listRecentAdminAuditLogs(limit = 10): Promise<AdminAuditLogItem[]> {
    await ensureDatabaseReady();
    const rows = await db
      .select(ADMIN_AUDIT_LOG_SELECT)
      .from(adminAuditLogs)
      .leftJoin(adminUsers, eq(adminAuditLogs.adminId, adminUsers.id))
      .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
      .limit(limit);

    return rows.map(mapAdminAuditLogRow);
  },
};
