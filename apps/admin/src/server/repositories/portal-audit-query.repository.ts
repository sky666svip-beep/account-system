import {
  and,
  desc,
  eq,
  ilike,
  inArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import {
  db,
  ensureDatabaseReady,
  escapeLikePattern,
} from "@account-system/shared/db";
import { securityAuditLogs, users } from "@account-system/shared/db/schema";
import type {
  AdminGlobalSecurityLogItem,
  AdminGlobalSecurityLogListResult,
  AuditEventStatus,
  AuditEventType,
} from "@account-system/shared/types";
import {
  AUDIT_CATEGORY_EVENTS,
  getAuditEventLabel,
  parseUserAgent,
  type AdminSecurityLogQueryInput,
} from "@account-system/shared/validations";
import {
  buildTimestampDescKeysetCondition,
  decodeTimestampDescCursor,
  encodeTimestampDescCursor,
} from "@/server/repositories/keyset-helper";
import {
  truncate,
  UUID_PATTERN,
  type GlobalSecurityLogFilter,
} from "@/server/repositories/portal-governance.shared";

const GLOBAL_SECURITY_LOG_SELECT = {
  id: securityAuditLogs.id,
  userId: securityAuditLogs.userId,
  userEmail: users.email,
  userDisplayName: users.displayName,
  eventType: securityAuditLogs.eventType,
  status: securityAuditLogs.status,
  ipAddress: securityAuditLogs.ipAddress,
  deviceLabel: securityAuditLogs.deviceLabel,
  detail: securityAuditLogs.detail,
  createdAt: securityAuditLogs.createdAt,
};

function mapGlobalSecurityLogRow(row: {
  id: string;
  userId: string;
  userEmail: string | null;
  userDisplayName: string | null;
  eventType: AuditEventType;
  status: AuditEventStatus;
  ipAddress: string;
  deviceLabel: string;
  detail: string;
  createdAt: Date;
}): AdminGlobalSecurityLogItem {
  return {
    id: row.id,
    userId: row.userId,
    userEmail: row.userEmail ?? "",
    // 关联用户为空时返回空串，由前端按当前语言渲染双语兜底文案
    userDisplayName: row.userDisplayName ?? "",
    eventType: row.eventType,
    eventLabel: getAuditEventLabel(row.eventType),
    status: row.status,
    ipAddress: row.ipAddress,
    deviceLabel: row.deviceLabel,
    detail: row.detail,
    createdAt: row.createdAt.toISOString(),
  };
}

function buildGlobalSecurityLogConditions(filter: GlobalSecurityLogFilter): {
  conditions: SQL[];
  needsUserJoinForCount: boolean;
} {
  const conditions: SQL[] = [];
  let needsUserJoinForCount = false;

  if (filter.userId) {
    conditions.push(eq(securityAuditLogs.userId, filter.userId));
  }
  if (filter.eventType) {
    conditions.push(eq(securityAuditLogs.eventType, filter.eventType));
  } else if (filter.category !== "all") {
    conditions.push(
      inArray(
        securityAuditLogs.eventType,
        AUDIT_CATEGORY_EVENTS[filter.category]
      )
    );
  }
  if (filter.status !== "all") {
    conditions.push(eq(securityAuditLogs.status, filter.status));
  }
  if (filter.search) {
    const keyword = filter.search.trim();
    if (UUID_PATTERN.test(keyword)) {
      // 命中 UUID 直接走精确等值查询，命中 user_id 或主键索引且无需联查 users
      conditions.push(
        or(
          eq(securityAuditLogs.userId, keyword),
          eq(securityAuditLogs.id, keyword)
        )!
      );
    } else {
      needsUserJoinForCount = true;
      const pattern = `%${escapeLikePattern(keyword)}%`;
      conditions.push(
        or(
          ilike(users.email, pattern),
          ilike(users.displayName, pattern),
          ilike(securityAuditLogs.ipAddress, pattern),
          ilike(securityAuditLogs.detail, pattern)
        )!
      );
    }
  }

  return { conditions, needsUserJoinForCount };
}

/** 面向 C 端安全审计日志的写入与检索/分批导出仓储 */
export const portalAuditQueryRepository = {
  /** 向 C 端安全审计表写入双侧留痕记录 */
  async recordPortalSecurityAuditLog(params: {
    userId: string;
    eventType: AuditEventType;
    status: AuditEventStatus;
    ipAddress?: string;
    userAgent?: string | null;
    detail: string;
  }): Promise<void> {
    await ensureDatabaseReady();
    const { deviceLabel } = parseUserAgent(params.userAgent);

    await db.insert(securityAuditLogs).values({
      id: uuidv7(),
      userId: params.userId,
      eventType: params.eventType,
      status: params.status,
      ipAddress: truncate(params.ipAddress?.trim() || "127.0.0.1", 64),
      deviceLabel: truncate(deviceLabel, 128),
      detail: truncate(params.detail.trim(), 256),
      createdAt: new Date(),
    });
  },

  /** 批量向 C 端安全审计表写入双侧留痕记录 */
  async recordPortalSecurityAuditLogsBatch(
    entries: ReadonlyArray<{
      userId: string;
      eventType: AuditEventType;
      status: AuditEventStatus;
      ipAddress?: string;
      userAgent?: string | null;
      detail: string;
    }>
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    await ensureDatabaseReady();
    const now = new Date();
    await db.insert(securityAuditLogs).values(
      entries.map((entry) => {
        const { deviceLabel } = parseUserAgent(entry.userAgent);
        return {
          id: uuidv7(),
          userId: entry.userId,
          eventType: entry.eventType,
          status: entry.status,
          ipAddress: truncate(entry.ipAddress?.trim() || "127.0.0.1", 64),
          deviceLabel: truncate(deviceLabel, 128),
          detail: truncate(entry.detail.trim(), 256),
          createdAt: now,
        };
      })
    );
  },

  /** 获取最近 N 条全站安全失败告警（无 COUNT(*)，直接命中 (status, created_at) 复合索引） */
  async listRecentSecurityAlerts(
    limit = 10
  ): Promise<AdminGlobalSecurityLogItem[]> {
    await ensureDatabaseReady();

    const rows = await db
      .select(GLOBAL_SECURITY_LOG_SELECT)
      .from(securityAuditLogs)
      .leftJoin(users, eq(securityAuditLogs.userId, users.id))
      .where(eq(securityAuditLogs.status, "failure"))
      .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
      .limit(limit);

    return rows.map(mapGlobalSecurityLogRow);
  },

  /** 全站用户安全审计日志分页检索（支持 Keyset 游标分页、UUID 精确短路与无搜索去 LEFT JOIN COUNT） */
  async listGlobalSecurityAuditLogs(
    query: AdminSecurityLogQueryInput
  ): Promise<AdminGlobalSecurityLogListResult> {
    await ensureDatabaseReady();

    const { conditions, needsUserJoinForCount } =
      buildGlobalSecurityLogConditions(query);
    const filterWhereClause =
      conditions.length > 0 ? and(...conditions) : undefined;
    const dataConditions = [...conditions];
    const hasCursor = Boolean(query.cursor);

    if (query.cursor) {
      const decodedCursor = decodeTimestampDescCursor(query.cursor);
      dataConditions.push(
        buildTimestampDescKeysetCondition(
          securityAuditLogs.createdAt,
          securityAuditLogs.id,
          decodedCursor
        )
      );
    }

    const dataWhereClause =
      dataConditions.length > 0 ? and(...dataConditions) : undefined;

    const countQuery = needsUserJoinForCount
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(securityAuditLogs)
          .leftJoin(users, eq(securityAuditLogs.userId, users.id))
          .where(filterWhereClause)
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(securityAuditLogs)
          .where(filterWhereClause);

    const baseDataQuery = db
      .select(GLOBAL_SECURITY_LOG_SELECT)
      .from(securityAuditLogs)
      .leftJoin(users, eq(securityAuditLogs.userId, users.id))
      .where(dataWhereClause)
      .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
      .limit(query.limit + 1);

    const [countResult, fetchedRows] = await Promise.all([
      countQuery,
      hasCursor ? baseDataQuery : baseDataQuery.offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const hasMore = fetchedRows.length > query.limit;
    const rows = hasMore ? fetchedRows.slice(0, query.limit) : fetchedRows;
    const logs: AdminGlobalSecurityLogItem[] = rows.map(
      mapGlobalSecurityLogRow
    );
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

  /** 按游标分批读取全站安全审计日志（无 COUNT(*)，专供流式导出） */
  async listGlobalSecurityAuditLogsBatch(params: {
    filter: GlobalSecurityLogFilter;
    cursor: string | null;
    limit: number;
  }): Promise<{
    rows: AdminGlobalSecurityLogItem[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    await ensureDatabaseReady();

    const { conditions } = buildGlobalSecurityLogConditions(params.filter);
    if (params.cursor) {
      const decodedCursor = decodeTimestampDescCursor(params.cursor);
      conditions.push(
        buildTimestampDescKeysetCondition(
          securityAuditLogs.createdAt,
          securityAuditLogs.id,
          decodedCursor
        )
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const fetchedRows = await db
      .select(GLOBAL_SECURITY_LOG_SELECT)
      .from(securityAuditLogs)
      .leftJoin(users, eq(securityAuditLogs.userId, users.id))
      .where(whereClause)
      .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
      .limit(params.limit + 1);

    const hasMore = fetchedRows.length > params.limit;
    const pageRows = hasMore ? fetchedRows.slice(0, params.limit) : fetchedRows;
    const lastRow = pageRows[pageRows.length - 1];

    return {
      rows: pageRows.map(mapGlobalSecurityLogRow),
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? encodeTimestampDescCursor(lastRow.createdAt, lastRow.id)
          : null,
    };
  },
};
