import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type {
  AccountStatus,
  AuditEventStatus,
  AuditEventType,
  DeviceType,
} from "@/lib/types";

/**
 * 用户核心账户表（单表高内聚承载凭证与基础账户资料，面向 50 万+ 规模优化）
 * - 主键采用应用层生成的 UUIDv7，按时间有序递增以避免高并发写入下的 B-Tree 页分裂
 * - 邮箱字段入库前统一规范化为小写去首尾空格，并建立唯一 B-Tree 索引 users_email_uidx
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    email: varchar("email", { length: 255 }).notNull(),
    passwordHash: text("password_hash").notNull(),
    displayName: varchar("display_name", { length: 64 }).notNull(),
    avatarUrl: varchar("avatar_url", { length: 512 }),
    jobTitle: varchar("job_title", { length: 64 }).notNull().default(""),
    department: varchar("department", { length: 64 }).notNull().default(""),
    bio: varchar("bio", { length: 280 }).notNull().default(""),
    timezone: varchar("timezone", { length: 64 })
      .notNull()
      .default("Asia/Shanghai"),
    status: varchar("status", { length: 16 })
      .$type<AccountStatus>()
      .notNull()
      .default("active"),
    sessionVersion: integer("session_version").notNull().default(1),
    loginCount: integer("login_count").notNull().default(0),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("users_email_uidx").on(table.email)]
);

/**
 * 多端活跃会话表（主键直接复用 JWT 的 jti，零映射冗余）
 * - 复合索引 (user_id, revoked_at, expires_at) 高效支撑单用户活跃设备列表点查
 */
export const userSessions = pgTable(
  "user_sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionVersion: integer("session_version").notNull(),
    ipAddress: varchar("ip_address", { length: 64 }).notNull(),
    userAgent: varchar("user_agent", { length: 512 }).notNull().default(""),
    deviceLabel: varchar("device_label", { length: 128 }).notNull(),
    deviceType: varchar("device_type", { length: 16 })
      .$type<DeviceType>()
      .notNull()
      .default("unknown"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("user_sessions_user_active_idx").on(
      table.userId,
      table.revokedAt,
      table.expiresAt
    ),
  ]
);

/**
 * 安全审计日志表（UUIDv7 时间有序主键，记录关键认证与安全事件，严禁写入密码或验证码）
 * - 复合索引 (user_id, created_at) 支撑倒序分页与分类筛选
 */
export const securityAuditLogs = pgTable(
  "security_audit_logs",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    eventType: varchar("event_type", { length: 32 })
      .$type<AuditEventType>()
      .notNull(),
    status: varchar("status", { length: 16 })
      .$type<AuditEventStatus>()
      .notNull(),
    ipAddress: varchar("ip_address", { length: 64 }).notNull().default(""),
    deviceLabel: varchar("device_label", { length: 128 }).notNull().default(""),
    detail: varchar("detail", { length: 256 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("security_audit_logs_user_time_idx").on(
      table.userId,
      table.createdAt
    ),
  ]
);

/** 数据库查询返回的完整用户记录（含密码哈希，仅限服务端认证层内部使用） */
export type UserRecord = typeof users.$inferSelect;

/** 插入新用户记录的类型定义 */
export type NewUserRecord = typeof users.$inferInsert;

/** 多端活跃会话记录类型 */
export type UserSessionRecord = typeof userSessions.$inferSelect;

/** 插入多端活跃会话记录类型 */
export type NewUserSessionRecord = typeof userSessions.$inferInsert;

/** 安全审计日志记录类型 */
export type SecurityAuditLogRecord = typeof securityAuditLogs.$inferSelect;

/** 插入安全审计日志记录类型 */
export type NewSecurityAuditLogRecord = typeof securityAuditLogs.$inferInsert;
