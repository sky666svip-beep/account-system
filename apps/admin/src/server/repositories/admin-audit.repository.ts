import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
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

/** 管理员操作审计日志数据访问层 */
export const adminAuditRepository = {
  /** 写入单条管理员操作审计日志（支持内置与合规自定义业务 action/targetType，严禁包含密码等明文凭据） */
  async recordAuditLog(params: RecordAdminAuditLogInput): Promise<void> {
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

    await db.insert(adminAuditLogs).values({
      id: uuidv7(),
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
  },

  /** 分页筛选查询管理员操作审计日志（支持 UUID 精确短路与无搜索去 LEFT JOIN COUNT） */
  async listAuditLogs(
    query: AdminAuditLogQueryInput
  ): Promise<AdminAuditLogListResult> {
    await ensureDatabaseReady();

    const conditions: SQL[] = [];
    let needsAdminJoinForCount = false;

    if (query.adminId) {
      conditions.push(eq(adminAuditLogs.adminId, query.adminId));
    }
    if (query.action) {
      conditions.push(eq(adminAuditLogs.action, query.action));
    }
    if (query.targetType) {
      conditions.push(eq(adminAuditLogs.targetType, query.targetType));
    }
    if (query.status !== "all") {
      conditions.push(eq(adminAuditLogs.status, query.status));
    }
    if (query.search) {
      const keyword = query.search.trim();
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

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const countQuery = needsAdminJoinForCount
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(adminAuditLogs)
          .leftJoin(adminUsers, eq(adminAuditLogs.adminId, adminUsers.id))
          .where(whereClause)
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(adminAuditLogs)
          .where(whereClause);

    const [countResult, rows] = await Promise.all([
      countQuery,
      db
        .select(ADMIN_AUDIT_LOG_SELECT)
        .from(adminAuditLogs)
        .leftJoin(adminUsers, eq(adminAuditLogs.adminId, adminUsers.id))
        .where(whereClause)
        .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
        .limit(query.limit)
        .offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const logs: AdminAuditLogItem[] = rows.map(mapAdminAuditLogRow);

    return {
      logs,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + logs.length < total,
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
