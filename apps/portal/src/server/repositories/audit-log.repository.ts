import { and, count, desc, eq, inArray } from "drizzle-orm";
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
import { logger } from "@account-system/shared/http";

export interface RecordAuditLogInput {
  userId: string;
  eventType: AuditEventType;
  status: AuditEventStatus;
  ipAddress?: string;
  userAgent?: string | null;
  deviceLabel?: string;
  detail?: string;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/**
 * 安全审计日志数据访问层
 * - 写入采用容错非阻断机制（异常仅记 warn 日志），严禁写入密码明文、哈希或验证码
 * - 查询依托 (user_id, created_at) 复合索引支持分类筛选与高效分页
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

  /** 按用户与事件分类倒序分页查询安全审计日志 */
  async listAuditLogsByUserId(
    userId: string,
    query: AuditLogQueryInput
  ): Promise<AuditLogListResult> {
    await ensureDatabaseReady();

    const whereCondition =
      query.category === "all"
        ? eq(securityAuditLogs.userId, userId)
        : and(
            eq(securityAuditLogs.userId, userId),
            inArray(securityAuditLogs.eventType, [
              ...AUDIT_CATEGORY_EVENTS[query.category],
            ])
          );

    const [countRows, rows] = await Promise.all([
      db
        .select({ total: count() })
        .from(securityAuditLogs)
        .where(whereCondition),
      db
        .select()
        .from(securityAuditLogs)
        .where(whereCondition)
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

    return {
      logs,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + logs.length < total,
    };
  },
};
