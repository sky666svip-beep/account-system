import { and, count, desc, eq, inArray, lt, or } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type {
  AuditEventStatus,
  AuditEventType,
  AuditLogItem,
  AuditLogListResult,
} from "@account-system/shared/types";
import {
  AUDIT_CATEGORY_EVENTS,
  getAuditEventLabel,
  parseUserAgent,
  type AuditLogQueryInput,
} from "@account-system/shared/validations";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import { securityAuditLogs } from "@account-system/shared/db/schema";
import { DomainServiceError, logger } from "@account-system/shared/http";
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
} from "@account-system/shared/pagination";

export interface RecordAuditLogInput {
  userId: string;
  eventType: AuditEventType;
  status: AuditEventStatus;
  ipAddress?: string;
  userAgent?: string | null;
  deviceLabel?: string;
  detail?: string;
}

const AUDIT_CURSOR_EXPECTATION = {
  sortBy: "createdAt",
  sortOrder: "desc",
} as const;

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/**
 * 安全审计日志数据访问层
 * - 写入采用容错非阻断机制（异常仅记 warn 日志），严禁写入密码明文、哈希或验证码
 * - 查询依托 (user_id, created_at) 复合索引支持分类筛选、O(1) Keyset 游标分页与传统 offset 兼容分页
 */
export const auditLogRepository = {
  /** 容错非阻断记录安全审计事件 */
  async recordAuditLog(input: RecordAuditLogInput): Promise<void> {
    try {
      await ensureDatabaseReady();

      const ipAddress = truncate(input.ipAddress?.trim() || "127.0.0.1", 64);
      const resolvedDevice =
        input.deviceLabel?.trim() ||
        parseUserAgent(input.userAgent).deviceLabel;
      const deviceLabel = truncate(resolvedDevice, 128);
      const detail = truncate(input.detail?.trim() || "", 256);

      await db.insert(securityAuditLogs).values({
        id: uuidv7(),
        userId: input.userId,
        eventType: input.eventType,
        status: input.status,
        ipAddress,
        deviceLabel,
        detail,
        createdAt: new Date(),
      });
    } catch (error) {
      logger.warn("audit-log.repository", "写入安全审计日志失败", {
        error,
        eventType: input.eventType,
        userId: input.userId,
      });
    }
  },

  /** 按用户与事件分类倒序分页查询安全审计日志（优先支持 Keyset 游标分页，100% 兼容 offset） */
  async listAuditLogsByUserId(
    userId: string,
    query: AuditLogQueryInput
  ): Promise<AuditLogListResult> {
    await ensureDatabaseReady();

    const baseCondition =
      query.category === "all"
        ? eq(securityAuditLogs.userId, userId)
        : and(
            eq(securityAuditLogs.userId, userId),
            inArray(securityAuditLogs.eventType, [
              ...AUDIT_CATEGORY_EVENTS[query.category],
            ])
          );

    if (query.cursor !== undefined) {
      const decoded = decodeKeysetCursor(query.cursor, AUDIT_CURSOR_EXPECTATION);
      if (
        !decoded.ok ||
        typeof decoded.cursor.value !== "string" ||
        Number.isNaN(Date.parse(decoded.cursor.value))
      ) {
        throw new DomainServiceError(
          400,
          "INVALID_CURSOR",
          "游标参数无效或已失效，请重新从首页拉取"
        );
      }

      const cursorCreatedAt = new Date(decoded.cursor.value);
      const cursorCondition = or(
        lt(securityAuditLogs.createdAt, cursorCreatedAt),
        and(
          eq(securityAuditLogs.createdAt, cursorCreatedAt),
          lt(securityAuditLogs.id, decoded.cursor.id)
        )
      );

      const [countRows, rawRows] = await Promise.all([
        db
          .select({ total: count() })
          .from(securityAuditLogs)
          .where(baseCondition),
        db
          .select()
          .from(securityAuditLogs)
          .where(and(baseCondition, cursorCondition))
          .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
          .limit(query.limit + 1),
      ]);

      const total = Number(countRows[0]?.total ?? 0);
      const hasMore = rawRows.length > query.limit;
      const pageRows = hasMore ? rawRows.slice(0, query.limit) : rawRows;

      const logs: AuditLogItem[] = pageRows.map((row) => ({
        id: row.id,
        eventType: row.eventType,
        eventLabel: getAuditEventLabel(row.eventType),
        status: row.status,
        ipAddress: row.ipAddress,
        deviceLabel: row.deviceLabel,
        detail: row.detail,
        createdAt: row.createdAt.toISOString(),
      }));

      const lastRow = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRow
          ? encodeKeysetCursor({
              ...AUDIT_CURSOR_EXPECTATION,
              value: lastRow.createdAt,
              id: lastRow.id,
            })
          : null;

      return {
        logs,
        total,
        limit: query.limit,
        offset: 0,
        hasMore,
        nextCursor,
      };
    }

    const [countRows, rows] = await Promise.all([
      db
        .select({ total: count() })
        .from(securityAuditLogs)
        .where(baseCondition),
      db
        .select()
        .from(securityAuditLogs)
        .where(baseCondition)
        .orderBy(desc(securityAuditLogs.createdAt), desc(securityAuditLogs.id))
        .limit(query.limit)
        .offset(query.offset),
    ]);

    const total = Number(countRows[0]?.total ?? 0);
    const logs: AuditLogItem[] = rows.map((row) => ({
      id: row.id,
      eventType: row.eventType,
      eventLabel: getAuditEventLabel(row.eventType),
      status: row.status,
      ipAddress: row.ipAddress,
      deviceLabel: row.deviceLabel,
      detail: row.detail,
      createdAt: row.createdAt.toISOString(),
    }));

    const hasMore = query.offset + logs.length < total;
    const lastRow = rows[rows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeKeysetCursor({
            ...AUDIT_CURSOR_EXPECTATION,
            value: lastRow.createdAt,
            id: lastRow.id,
          })
        : null;

    return {
      logs,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore,
      nextCursor,
    };
  },
};
