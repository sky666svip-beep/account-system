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
  AdminAuditAction,
  AdminAuditTargetType,
  AdminRole,
  AdminStatus,
  AuditEventStatus,
  AuditEventType,
  DeviceType,
} from "../types";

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
  (table) => [
    uniqueIndex("users_email_uidx").on(table.email),
    index("users_status_created_idx").on(table.status, table.createdAt),
    index("users_created_at_idx").on(table.createdAt),
    index("users_last_login_at_idx").on(table.lastLoginAt),
  ]
);

/**
 * 多端活跃会话表（主键直接复用 JWT 的 jti，零映射冗余）
 * - 复合索引 (user_id, revoked_at, expires_at) 高效支撑单用户活跃设备列表点查
 * - 全局运营索引 (revoked_at, expires_at) 支撑后台全局活跃会话统计与清理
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
    index("user_sessions_active_global_idx").on(
      table.revokedAt,
      table.expiresAt
    ),
    index("user_sessions_expires_at_idx").on(table.expiresAt),
  ]
);

/**
 * 安全审计日志表（UUIDv7 时间有序主键，记录关键认证与安全事件，严禁写入密码或验证码）
 * - 复合索引 (user_id, created_at) 支撑用户个人倒序分页
 * - 全局索引 (created_at)、(event_type, created_at) 与 (status, created_at) 支撑后台全局检索与失败告警聚合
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
    index("security_audit_logs_time_idx").on(table.createdAt),
    index("security_audit_logs_event_time_idx").on(
      table.eventType,
      table.createdAt
    ),
    index("security_audit_logs_status_time_idx").on(
      table.status,
      table.createdAt
    ),
  ]
);

/**
 * 独立管理员账户表（与门户 users 表物理隔离，承载三级 RBAC 权限角色）
 */
export const adminUsers = pgTable(
  "admin_users",
  {
    id: uuid("id").primaryKey(),
    email: varchar("email", { length: 255 }).notNull(),
    passwordHash: text("password_hash").notNull(),
    displayName: varchar("display_name", { length: 64 }).notNull(),
    role: varchar("role", { length: 32 })
      .$type<AdminRole>()
      .notNull()
      .default("admin"),
    status: varchar("status", { length: 16 })
      .$type<AdminStatus>()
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
  (table) => [
    uniqueIndex("admin_users_email_uidx").on(table.email),
    index("admin_users_role_status_idx").on(table.role, table.status),
  ]
);

/**
 * 独立管理员活跃会话表（主键复用管理员 JWT 的 jti）
 */
export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: uuid("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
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
    index("admin_sessions_admin_active_idx").on(
      table.adminId,
      table.revokedAt,
      table.expiresAt
    ),
    index("admin_sessions_active_global_idx").on(
      table.revokedAt,
      table.expiresAt
    ),
    index("admin_sessions_expires_at_idx").on(table.expiresAt),
  ]
);

/**
 * 管理员操作审计日志表（独立留痕后台所有管理动作，支撑合规追溯）
 */
export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: uuid("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    action: varchar("action", { length: 64 })
      .$type<AdminAuditAction>()
      .notNull(),
    targetType: varchar("target_type", { length: 32 })
      .$type<AdminAuditTargetType>()
      .notNull(),
    targetId: varchar("target_id", { length: 64 }).notNull().default(""),
    status: varchar("status", { length: 16 })
      .$type<AuditEventStatus>()
      .notNull(),
    ipAddress: varchar("ip_address", { length: 64 }).notNull().default(""),
    deviceLabel: varchar("device_label", { length: 128 }).notNull().default(""),
    detail: varchar("detail", { length: 512 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("admin_audit_logs_time_idx").on(table.createdAt),
    index("admin_audit_logs_admin_time_idx").on(table.adminId, table.createdAt),
    index("admin_audit_logs_action_time_idx").on(table.action, table.createdAt),
  ]
);

/** 数据库查询返回的完整用户记录（含密码哈希，仅限服务端认证层内部使用） */
export type UserRecord = typeof users.$inferSelect;
export type NewUserRecord = typeof users.$inferInsert;

/** 多端活跃会话记录类型 */
export type UserSessionRecord = typeof userSessions.$inferSelect;
export type NewUserSessionRecord = typeof userSessions.$inferInsert;

/** 安全审计日志记录类型 */
export type SecurityAuditLogRecord = typeof securityAuditLogs.$inferSelect;
export type NewSecurityAuditLogRecord = typeof securityAuditLogs.$inferInsert;

/** 管理员账户记录类型 */
export type AdminUserRecord = typeof adminUsers.$inferSelect;
export type NewAdminUserRecord = typeof adminUsers.$inferInsert;

/** 管理员活跃会话记录类型 */
export type AdminSessionRecord = typeof adminSessions.$inferSelect;
export type NewAdminSessionRecord = typeof adminSessions.$inferInsert;

/** 管理员操作审计日志记录类型 */
export type AdminAuditLogRecord = typeof adminAuditLogs.$inferSelect;
export type NewAdminAuditLogRecord = typeof adminAuditLogs.$inferInsert;
