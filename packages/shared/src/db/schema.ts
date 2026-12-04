import {
  boolean,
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
  OAuthProvider,
  WebhookDeliveryStatus,
  WebhookEndpointStatus,
  WebhookEventType,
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
    index("users_email_trgm_idx").using("gin", table.email.op("gin_trgm_ops")),
    index("users_display_name_trgm_idx").using(
      "gin",
      table.displayName.op("gin_trgm_ops")
    ),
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
    index("security_audit_logs_ip_trgm_idx").using(
      "gin",
      table.ipAddress.op("gin_trgm_ops")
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

/**
 * 第三方 OAuth 2.0 / OIDC 外部身份关联表（支持多提供商绑定与解绑，纯通用零业务字段）
 * - 唯一索引 (provider, provider_account_id) 保证单外部账号仅绑定至唯一本地用户
 * - 普通索引 (user_id) 支撑用户个人中心关联身份快速查询
 */
export const userIdentities = pgTable(
  "user_identities",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 32 })
      .$type<OAuthProvider>()
      .notNull(),
    providerAccountId: varchar("provider_account_id", { length: 255 }).notNull(),
    providerEmail: varchar("provider_email", { length: 255 }),
    emailVerified: boolean("email_verified").notNull().default(false),
    displayName: varchar("display_name", { length: 128 }).notNull().default(""),
    avatarUrl: varchar("avatar_url", { length: 512 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("user_identities_provider_account_uidx").on(
      table.provider,
      table.providerAccountId
    ),
    index("user_identities_user_idx").on(table.userId),
  ]
);

/**
 * Webhook 订阅端点配置表（密钥采用 AES-256-GCM 密文落库，仅保留脱敏前缀供展示）
 * - 复合索引 (status, created_at) 支撑事件分发时快速检索活跃订阅端点
 */
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: uuid("id").primaryKey(),
    name: varchar("name", { length: 100 }).notNull(),
    url: varchar("url", { length: 512 }).notNull(),
    secretEncrypted: text("secret_encrypted").notNull(),
    secretPrefix: varchar("secret_prefix", { length: 24 }).notNull(),
    events: text("events").notNull(),
    status: varchar("status", { length: 16 })
      .$type<WebhookEndpointStatus>()
      .notNull()
      .default("active"),
    description: varchar("description", { length: 256 }).notNull().default(""),
    timeoutMs: integer("timeout_ms").notNull().default(5000),
    maxRetries: integer("max_retries").notNull().default(5),
    createdBy: uuid("created_by").references(() => adminUsers.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("webhook_endpoints_status_idx").on(table.status, table.createdAt),
  ]
);

/**
 * Webhook 事件投递与重试队列表（承载全生命周期状态机：pending -> retrying -> delivered / dead_letter）
 * - (endpoint_id, created_at) 支撑按端点倒序排查投递历史
 * - (status, next_attempt_at) 支撑 Worker 队列扫描与 FOR UPDATE SKIP LOCKED 并发抢占
 * - (created_at) 支撑定时分批清理超期终态投递记录
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey(),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").notNull(),
    eventType: varchar("event_type", { length: 64 })
      .$type<WebhookEventType>()
      .notNull(),
    payload: text("payload").notNull(),
    status: varchar("status", { length: 16 })
      .$type<WebhookDeliveryStatus>()
      .notNull()
      .default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(6),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lastHttpStatus: integer("last_http_status"),
    lastError: varchar("last_error", { length: 512 }).notNull().default(""),
    lastDurationMs: integer("last_duration_ms"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("webhook_deliveries_endpoint_time_idx").on(
      table.endpointId,
      table.createdAt
    ),
    index("webhook_deliveries_retry_queue_idx").on(
      table.status,
      table.nextAttemptAt
    ),
    index("webhook_deliveries_created_at_idx").on(table.createdAt),
  ]
);

/** 第三方 OAuth / OIDC 身份关联记录类型 */
export type UserIdentityRecord = typeof userIdentities.$inferSelect;
export type NewUserIdentityRecord = typeof userIdentities.$inferInsert;

/** Webhook 订阅端点记录类型 */
export type WebhookEndpointRecord = typeof webhookEndpoints.$inferSelect;
export type NewWebhookEndpointRecord = typeof webhookEndpoints.$inferInsert;

/** Webhook 事件投递记录类型 */
export type WebhookDeliveryRecord = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDeliveryRecord = typeof webhookDeliveries.$inferInsert;
