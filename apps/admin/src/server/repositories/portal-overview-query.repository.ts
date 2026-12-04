import { and, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { db, ensureDatabaseReady, getDbMode } from "@account-system/shared/db";
import {
  adminAuditLogs,
  adminSessions,
  adminUsers,
  securityAuditLogs,
  userIdentities,
  users,
  userSessions,
  webhookDeliveries,
  webhookEndpoints,
} from "@account-system/shared/db/schema";
import { logger } from "@account-system/shared/http";
import type {
  AdminGlobalSecurityLogItem,
  AdminRegistrationTrendPoint,
  AdminTableStats,
} from "@account-system/shared/types";
import { portalAuditQueryRepository } from "@/server/repositories/portal-audit-query.repository";

const CORE_TABLE_NAMES = [
  "users",
  "user_sessions",
  "security_audit_logs",
  "admin_users",
  "admin_sessions",
  "admin_audit_logs",
  "user_identities",
  "webhook_endpoints",
  "webhook_deliveries",
] as const;

/**
 * 在 PostgreSQL 模式下从系统目录 pg_class.reltuples 读取近似行数（O(1) 避免 50 万级大表全扫）
 * - 仅返回 reltuples > 0 的有效估值；PGlite 模式或尚未 ANALYZE（<=0）时由调用方回退精确 COUNT(*)
 */
async function estimatePostgresTableRows(
  tableNames: readonly string[]
): Promise<Map<string, number>> {
  const estimates = new Map<string, number>();
  if (getDbMode() !== "postgres" || tableNames.length === 0) {
    return estimates;
  }

  try {
    const rawResult = await db.execute<{
      relname: string;
      estimate: string | number;
    }>(sql`
      SELECT c.relname, c.reltuples::bigint AS estimate
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema()
        AND c.relkind = 'r'
        AND c.relname IN (${sql.join(
          tableNames.map((name) => sql`${name}`),
          sql`, `
        )})
    `);

    const rows = Array.isArray(rawResult)
      ? rawResult
      : ((rawResult as { rows?: Array<{ relname: string; estimate: string | number }> })
          .rows ?? []);

    for (const row of rows) {
      const value = Number(row.estimate);
      if (Number.isFinite(value) && value > 0) {
        estimates.set(row.relname, Math.round(value));
      }
    }
  } catch (error) {
    logger.warn(
      "portal-overview-query.repository",
      "读取 pg_class.reltuples 估算表行数失败，将回退精确计数",
      { error }
    );
  }

  return estimates;
}

function formatUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** 面向后台仪表盘与系统监控的全站聚合统计仓储 */
export const portalOverviewQueryRepository = {
  /**
   * 仪表盘核心统计与近 14 日注册趋势（50 万级性能优化，PG 19 与 PGlite 100% 兼容）：
   * - PostgreSQL 模式下优先用 pg_class.reltuples 估算总用户数，配合索引条件统计禁用/近7日/今日，彻底消除无条件全表扫
   * - 最近告警走无 COUNT(*) 专用索引查询 listRecentSecurityAlerts(10)
   */
  async getOverviewMetrics(): Promise<{
    totalUsers: number;
    activeUsers: number;
    disabledUsers: number;
    newUsersToday: number;
    newUsersLast7Days: number;
    activeSessionsCount: number;
    failedLogins24h: number;
    totalAdmins: number;
    registrationTrend: AdminRegistrationTrendPoint[];
    recentSecurityAlerts: AdminGlobalSecurityLogItem[];
  }> {
    await ensureDatabaseReady();

    const now = new Date();
    const startOfTodayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );
    const last7DaysCutoff = new Date(now.getTime() - 7 * 86_400_000);
    const last24hCutoff = new Date(now.getTime() - 86_400_000);
    const trendStartUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 13)
    );

    const startOfTodayIso = startOfTodayUtc.toISOString();
    const last7DaysIso = last7DaysCutoff.toISOString();

    const estimates = await estimatePostgresTableRows(["users"]);
    const estimatedTotalUsers = estimates.get("users");

    const userStatsPromise =
      estimatedTotalUsers !== undefined && estimatedTotalUsers > 0
        ? Promise.all([
            // 仅命中 users_status_created_idx 统计禁用用户数，避免扫描全量活跃用户
            db
              .select({ count: sql<number>`count(*)::int` })
              .from(users)
              .where(eq(users.status, "disabled")),
            // 仅命中 users_created_at_idx 扫描近 7 日增量区间
            db
              .select({
                newUsersLast7Days: sql<number>`count(*)::int`,
                newUsersToday: sql<number>`count(*) filter (where ${users.createdAt} >= ${startOfTodayIso}::timestamptz)::int`,
              })
              .from(users)
              .where(gte(users.createdAt, last7DaysCutoff)),
          ]).then(([disabledRows, recentRows]) => {
            const disabledUsers = Number(disabledRows[0]?.count ?? 0);
            const newUsersLast7Days = Number(
              recentRows[0]?.newUsersLast7Days ?? 0
            );
            const newUsersToday = Number(recentRows[0]?.newUsersToday ?? 0);
            const totalUsers = Math.max(
              estimatedTotalUsers,
              disabledUsers,
              newUsersLast7Days
            );
            return {
              totalUsers,
              activeUsers: Math.max(0, totalUsers - disabledUsers),
              disabledUsers,
              newUsersToday,
              newUsersLast7Days,
            };
          })
        : db
            .select({
              totalUsers: sql<number>`count(*)::int`,
              activeUsers: sql<number>`count(*) filter (where ${users.status} = 'active')::int`,
              disabledUsers: sql<number>`count(*) filter (where ${users.status} = 'disabled')::int`,
              newUsersToday: sql<number>`count(*) filter (where ${users.createdAt} >= ${startOfTodayIso}::timestamptz)::int`,
              newUsersLast7Days: sql<number>`count(*) filter (where ${users.createdAt} >= ${last7DaysIso}::timestamptz)::int`,
            })
            .from(users)
            .then((rows) => ({
              totalUsers: Number(rows[0]?.totalUsers ?? 0),
              activeUsers: Number(rows[0]?.activeUsers ?? 0),
              disabledUsers: Number(rows[0]?.disabledUsers ?? 0),
              newUsersToday: Number(rows[0]?.newUsersToday ?? 0),
              newUsersLast7Days: Number(rows[0]?.newUsersLast7Days ?? 0),
            }));

    const [
      userStats,
      activeSessionsRow,
      failedLoginsRow,
      totalAdminsRow,
      trendRows,
      recentSecurityAlerts,
    ] = await Promise.all([
      userStatsPromise,
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(userSessions)
        .where(
          and(
            isNull(userSessions.revokedAt),
            gt(userSessions.expiresAt, now)
          )
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(securityAuditLogs)
        .where(
          and(
            eq(securityAuditLogs.eventType, "login_failed"),
            gte(securityAuditLogs.createdAt, last24hCutoff)
          )
        ),
      db.select({ count: sql<number>`count(*)::int` }).from(adminUsers),
      db
        .select({
          day: sql<string>`to_char(${users.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
          count: sql<number>`count(*)::int`,
        })
        .from(users)
        .where(gte(users.createdAt, trendStartUtc))
        .groupBy(
          sql`to_char(${users.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
        ),
      portalAuditQueryRepository.listRecentSecurityAlerts(10),
    ]);

    const trendMap = new Map<string, number>();
    for (const row of trendRows) {
      trendMap.set(row.day, Number(row.count));
    }

    const registrationTrend: AdminRegistrationTrendPoint[] = [];
    for (let offsetDay = 0; offsetDay < 14; offsetDay += 1) {
      const dateObj = new Date(
        trendStartUtc.getTime() + offsetDay * 86_400_000
      );
      const dayKey = formatUtcDateKey(dateObj);
      registrationTrend.push({
        date: dayKey,
        count: trendMap.get(dayKey) ?? 0,
      });
    }

    return {
      ...userStats,
      activeSessionsCount: Number(activeSessionsRow[0]?.count ?? 0),
      failedLogins24h: Number(failedLoginsRow[0]?.count ?? 0),
      totalAdmins: Number(totalAdminsRow[0]?.count ?? 0),
      registrationTrend,
      recentSecurityAlerts,
    };
  },

  /**
   * 统计 9 张核心数据表体量、活跃会话数与 Webhook 死信积压数：
   * - PostgreSQL 模式下全表体量优先读 pg_class.reltuples（<=0 或 PGlite 模式自动回退精确 COUNT(*)）
   * - 活跃会话数与死信投递数走对应复合索引实时统计
   */
  async getTableStats(): Promise<AdminTableStats> {
    await ensureDatabaseReady();
    const now = new Date();
    const estimates = await estimatePostgresTableRows(CORE_TABLE_NAMES);

    const resolveTableTotal = async (
      tableName: (typeof CORE_TABLE_NAMES)[number],
      countFallback: () => Promise<Array<{ count: number }>>
    ): Promise<number> => {
      const est = estimates.get(tableName);
      if (est !== undefined && est > 0) {
        return est;
      }
      const rows = await countFallback();
      return Number(rows[0]?.count ?? 0);
    };

    const [
      usersCount,
      userSessionsCount,
      activeUserSessionsRow,
      securityAuditLogsCount,
      adminUsersCount,
      adminSessionsCount,
      activeAdminSessionsRow,
      adminAuditLogsCount,
      userIdentitiesCount,
      webhookEndpointsCount,
      webhookDeliveriesCount,
      deadLetterWebhookDeliveriesRow,
    ] = await Promise.all([
      resolveTableTotal("users", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(users)
      ),
      resolveTableTotal("user_sessions", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(userSessions)
      ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(userSessions)
        .where(
          and(
            isNull(userSessions.revokedAt),
            gt(userSessions.expiresAt, now)
          )
        ),
      resolveTableTotal("security_audit_logs", () =>
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(securityAuditLogs)
      ),
      resolveTableTotal("admin_users", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(adminUsers)
      ),
      resolveTableTotal("admin_sessions", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(adminSessions)
      ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(adminSessions)
        .where(
          and(
            isNull(adminSessions.revokedAt),
            gt(adminSessions.expiresAt, now)
          )
        ),
      resolveTableTotal("admin_audit_logs", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(adminAuditLogs)
      ),
      resolveTableTotal("user_identities", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(userIdentities)
      ),
      resolveTableTotal("webhook_endpoints", () =>
        db.select({ count: sql<number>`count(*)::int` }).from(webhookEndpoints)
      ),
      resolveTableTotal("webhook_deliveries", () =>
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(webhookDeliveries)
      ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.status, "dead_letter")),
    ]);

    return {
      users: usersCount,
      userSessions: userSessionsCount,
      activeUserSessions: Number(activeUserSessionsRow[0]?.count ?? 0),
      securityAuditLogs: securityAuditLogsCount,
      adminUsers: adminUsersCount,
      adminSessions: adminSessionsCount,
      activeAdminSessions: Number(activeAdminSessionsRow[0]?.count ?? 0),
      adminAuditLogs: adminAuditLogsCount,
      userIdentities: userIdentitiesCount,
      webhookEndpoints: webhookEndpointsCount,
      webhookDeliveries: webhookDeliveriesCount,
      deadLetterWebhookDeliveries: Number(
        deadLetterWebhookDeliveriesRow[0]?.count ?? 0
      ),
    };
  },
};
