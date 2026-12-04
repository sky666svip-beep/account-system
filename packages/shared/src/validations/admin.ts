import { z } from "zod";
import { avatarUrlSchema, isValidTimezone } from "./account";
import { normalizedEmailSchema, strongPasswordSchema } from "./auth";
import {
  AUDIT_EVENT_CATEGORIES,
  AUDIT_EVENT_TYPES,
  MAX_QUERY_OFFSET,
} from "./security";
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_SUBSCRIBABLE_EVENTS,
} from "./webhook";

/** 管理员角色枚举（严格三级权限隔离） */
export const ADMIN_ROLES = ["super_admin", "admin", "auditor"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** 管理员账户状态枚举 */
export const ADMIN_STATUSES = ["active", "disabled"] as const;
export type AdminStatus = (typeof ADMIN_STATUSES)[number];

/** 后台管理分页查询允许的最大偏移量（防止 50 万级大表深分页拖垮数据库） */
export const MAX_ADMIN_QUERY_OFFSET = MAX_QUERY_OFFSET;

/** 核心后台能力静态映射表（前后端单源复用，精确对齐服务端 RBAC 路由矩阵） */
export const CORE_ADMIN_PERMISSIONS = {
  "overview:read": ["super_admin", "admin", "auditor"],
  "users:read": ["super_admin", "admin", "auditor"],
  "users:write": ["super_admin", "admin"],
  "audit:read": ["super_admin", "admin", "auditor"],
  "admins:read": ["super_admin", "admin", "auditor"],
  "admins:write": ["super_admin"],
  "system:read": ["super_admin", "admin", "auditor"],
  "system:write": ["super_admin"],
  "webhooks:read": ["super_admin", "admin", "auditor"],
  "webhooks:write": ["super_admin", "admin"],
} as const satisfies Record<string, readonly AdminRole[]>;

/** 后台核心权限能力标识 */
export type AdminPermission = keyof typeof CORE_ADMIN_PERMISSIONS;

const ALL_CORE_ADMIN_PERMISSIONS = Object.keys(
  CORE_ADMIN_PERMISSIONS
) as AdminPermission[];

/** 判断指定管理员角色是否具备目标能力权限 */
export function hasAdminPermission(
  role: AdminRole | undefined | null,
  permission: AdminPermission
): boolean {
  if (!role) return false;
  const allowedRoles = CORE_ADMIN_PERMISSIONS[permission] as
    | readonly AdminRole[]
    | undefined;
  return Boolean(allowedRoles?.includes(role));
}

/** 获取指定管理员角色拥有的全部核心能力列表 */
export function getRolePermissions(
  role: AdminRole | undefined | null
): readonly AdminPermission[] {
  if (!role) return [];
  return ALL_CORE_ADMIN_PERMISSIONS.filter((permission) =>
    hasAdminPermission(role, permission)
  );
}

/** 合规自定义审计动作与目标实体标识正则（支持下游业务模块无侵入扩展） */
export const ADMIN_AUDIT_IDENTIFIER_PATTERN = /^[a-z0-9_.:-]{1,64}$/;

/** v2 基础内置管理员审计操作常量（维持 BuiltinAdminAuditAction 与既有静态词典向后兼容） */
export const CORE_ADMIN_AUDIT_ACTIONS = [
  "admin_login_success",
  "admin_login_failed",
  "admin_logout",
  "admin_password_changed",
  "user_created",
  "user_status_updated",
  "user_profile_updated",
  "user_sessions_revoked",
  "user_session_revoked",
  "user_password_reset",
  "admin_created",
  "admin_updated",
  "admin_status_updated",
  "admin_password_reset",
  "admin_session_revoked",
  "admin_sessions_revoked",
  "system_cleanup_triggered",
] as const;

/** v3 新增批量治理、流式导出与 Webhook 管理审计动作 */
export const V3_ADMIN_AUDIT_ACTIONS = [
  "users_batch_status_updated",
  "users_batch_sessions_revoked",
  "users_exported",
  "audit_logs_exported",
  "webhook_created",
  "webhook_updated",
  "webhook_deleted",
  "webhook_tested",
] as const;

/** 管理员内置审计操作类型常量（含 v3 批量/导出/Webhook 8 项新增动作） */
export const ADMIN_AUDIT_ACTIONS = [
  ...CORE_ADMIN_AUDIT_ACTIONS,
  ...V3_ADMIN_AUDIT_ACTIONS,
] as const;
export type BuiltinAdminAuditAction = (typeof CORE_ADMIN_AUDIT_ACTIONS)[number];
export type ExtendedAdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];
/** 允许全部内置审计动作（含 v3 新增 8 项）与合规自定义业务标识（保留自动补全提示） */
export type AdminAuditAction = ExtendedAdminAuditAction | (string & {});

/** v2 基础内置审计目标实体类型常量（维持 BuiltinAdminAuditTargetType 向后兼容） */
export const CORE_ADMIN_AUDIT_TARGET_TYPES = [
  "user",
  "user_session",
  "admin",
  "admin_session",
  "system",
] as const;

/** 管理员内置审计目标实体类型常量（含 v3 新增 webhook 目标类型） */
export const ADMIN_AUDIT_TARGET_TYPES = [
  ...CORE_ADMIN_AUDIT_TARGET_TYPES,
  "webhook",
] as const;
export type BuiltinAdminAuditTargetType =
  (typeof CORE_ADMIN_AUDIT_TARGET_TYPES)[number];
export type ExtendedAdminAuditTargetType =
  (typeof ADMIN_AUDIT_TARGET_TYPES)[number];
/** 允许全部内置目标实体类型（含 webhook）与合规自定义业务实体标识（保留自动补全提示） */
export type AdminAuditTargetType =
  | ExtendedAdminAuditTargetType
  | (string & {});

/** 管理员审计动作标识校验规则 */
export const adminAuditActionSchema = z
  .string()
  .trim()
  .regex(
    ADMIN_AUDIT_IDENTIFIER_PATTERN,
    "审计动作标识仅允许 1~64 位小写字母、数字及 _ . : -"
  );

/** 管理员审计目标实体类型标识校验规则（兼容 DB varchar(32) 长度限制） */
export const adminAuditTargetTypeSchema = z
  .string()
  .trim()
  .regex(
    ADMIN_AUDIT_IDENTIFIER_PATTERN,
    "审计目标类型标识仅允许小写字母、数字及 _ . : -"
  )
  .max(32, "审计目标类型标识不能超过 32 个字符");

/** 管理员角色中文展示标签 */
export const ADMIN_ROLE_LABELS: Record<AdminRole, string> = {
  super_admin: "超级管理员",
  admin: "运营管理员",
  auditor: "安全审计员",
};

/** 管理员状态中文展示标签 */
export const ADMIN_STATUS_LABELS: Record<AdminStatus, string> = {
  active: "正常启用",
  disabled: "已停用",
};

/** 管理员内置审计动作中文展示标签 */
export const ADMIN_AUDIT_ACTION_LABELS: Record<
  ExtendedAdminAuditAction,
  string
> = {
  admin_login_success: "管理员登录成功",
  admin_login_failed: "管理员登录失败",
  admin_logout: "管理员退出登录",
  admin_password_changed: "管理员修改密码",
  user_created: "后台创建用户",
  user_status_updated: "调整用户状态",
  user_profile_updated: "编辑用户资料",
  user_sessions_revoked: "强制下线用户全端会话",
  user_session_revoked: "踢出用户单条会话",
  user_password_reset: "管理员重置用户密码",
  admin_created: "创建管理员账号",
  admin_updated: "更新管理员信息",
  admin_status_updated: "调整管理员状态",
  admin_password_reset: "重置管理员密码",
  admin_session_revoked: "踢出管理员单条会话",
  admin_sessions_revoked: "下线管理员活跃会话",
  system_cleanup_triggered: "手动触发数据清理",
  users_batch_status_updated: "批量调整用户状态",
  users_batch_sessions_revoked: "批量强制下线用户会话",
  users_exported: "导出用户列表",
  audit_logs_exported: "导出审计日志",
  webhook_created: "创建 Webhook 端点",
  webhook_updated: "更新 Webhook 端点",
  webhook_deleted: "删除 Webhook 端点",
  webhook_tested: "触发 Webhook 测试事件",
};

/** 管理员内置审计目标类型中文展示标签 */
export const ADMIN_AUDIT_TARGET_LABELS: Record<
  ExtendedAdminAuditTargetType,
  string
> = {
  user: "门户用户",
  user_session: "用户会话",
  admin: "管理员账号",
  admin_session: "管理员会话",
  system: "系统运维",
  webhook: "Webhook 端点",
};

/** 获取管理员角色可读名称 */
export function getAdminRoleLabel(role: string): string {
  return ADMIN_ROLE_LABELS[role as AdminRole] ?? role;
}

/** 获取管理员审计动作可读名称（未命中内置词典时透传自定义标识） */
export function getAdminAuditActionLabel(action: string): string {
  return (
    ADMIN_AUDIT_ACTION_LABELS[action as ExtendedAdminAuditAction] ?? action
  );
}

/** 获取管理员审计目标可读名称（未命中内置词典时透传自定义标识） */
export function getAdminAuditTargetLabel(targetType: string): string {
  return (
    ADMIN_AUDIT_TARGET_LABELS[targetType as ExtendedAdminAuditTargetType] ??
    targetType
  );
}

const emptyToUndefined = (value: unknown): unknown =>
  value === "" || value === null ? undefined : value;

/** 通用 UUID 路径参数校验 */
export const uuidParamSchema = z
  .string({ required_error: "缺少资源标识" })
  .trim()
  .uuid("无效的 UUID 标识格式");

/** 管理员登录请求校验 */
export const adminLoginSchema = z.object({
  email: normalizedEmailSchema,
  password: z
    .string({ required_error: "请输入登录密码" })
    .min(6, "密码长度至少为 6 位")
    .max(128, "密码长度不能超过 128 位"),
});
export type AdminLoginInput = z.infer<typeof adminLoginSchema>;

/** 管理员自主修改密码校验 */
export const adminChangePasswordSchema = z
  .object({
    currentPassword: z
      .string({ required_error: "请输入当前密码" })
      .min(1, "请输入当前密码")
      .max(128, "密码长度不能超过 128 位"),
    newPassword: strongPasswordSchema,
    confirmPassword: z
      .string({ required_error: "请再次输入新密码" })
      .min(1, "请再次输入新密码"),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword === data.currentPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["newPassword"],
        message: "新密码不能与当前密码相同",
      });
    }
    if (data.newPassword !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "两次输入的密码不一致",
      });
    }
  });
export type AdminChangePasswordInput = z.infer<typeof adminChangePasswordSchema>;

/** 后台用户分页查询参数校验 */
export const adminUserListQuerySchema = z.object({
  search: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(128, "搜索关键词不能超过 128 个字符").optional()
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["all", "active", "disabled"]).default("all")
  ),
  sortBy: z.preprocess(
    emptyToUndefined,
    z.enum(["createdAt", "lastLoginAt", "loginCount"]).default("createdAt")
  ),
  sortOrder: z.preprocess(
    emptyToUndefined,
    z.enum(["asc", "desc"]).default("desc")
  ),
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "limit 必须为整数" })
      .int("limit 必须为整数")
      .min(1, "每页条数最少为 1")
      .max(100, "每页条数最多为 100")
      .default(20)
  ),
  offset: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "offset 必须为整数" })
      .int("offset 必须为整数")
      .min(0, "偏移量不能为负数")
      .max(MAX_ADMIN_QUERY_OFFSET, `偏移量不能超过 ${MAX_ADMIN_QUERY_OFFSET}`)
      .default(0)
  ),
  cursor: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(512, "游标格式无效").optional()
  ),
});
export type AdminUserListQueryInput = z.infer<typeof adminUserListQuerySchema>;

/** 后台启用/禁用用户状态请求校验 */
export const adminUpdateUserStatusSchema = z.object({
  status: z.enum(["active", "disabled"], {
    required_error: "请选择目标账户状态",
  }),
  reason: z
    .string()
    .trim()
    .max(200, "操作备注不能超过 200 个字符")
    .optional(),
});
export type AdminUpdateUserStatusInput = z.infer<
  typeof adminUpdateUserStatusSchema
>;

/** 后台编辑用户基本资料请求校验 */
export const adminUpdateUserProfileSchema = z.object({
  displayName: z
    .string({ required_error: "请输入显示名称" })
    .trim()
    .min(1, "显示名称不能为空")
    .max(64, "显示名称不能超过 64 个字符"),
  timezone: z
    .string({ required_error: "请选择时区" })
    .trim()
    .min(1, "请选择有效时区")
    .max(64, "时区标识符不能超过 64 个字符")
    .refine(isValidTimezone, "请输入有效的 IANA 时区"),
  bio: z
    .string()
    .trim()
    .max(280, "个人简介不能超过 280 个字符")
    .default(""),
  avatarUrl: avatarUrlSchema,
  reason: z
    .string()
    .trim()
    .max(200, "操作备注不能超过 200 个字符")
    .optional(),
});
export type AdminUpdateUserProfileInput = z.infer<
  typeof adminUpdateUserProfileSchema
>;

/** 后台管理员重置用户密码请求校验 */
export const adminResetUserPasswordSchema = z.object({
  newPassword: strongPasswordSchema,
  reason: z
    .string()
    .trim()
    .max(200, "操作备注不能超过 200 个字符")
    .optional(),
});
export type AdminResetUserPasswordInput = z.infer<
  typeof adminResetUserPasswordSchema
>;

/** 后台全站用户安全审计日志查询参数校验 */
export const adminSecurityLogQuerySchema = z.object({
  search: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(128, "搜索关键词不能超过 128 个字符").optional()
  ),
  userId: z.preprocess(
    emptyToUndefined,
    z.string().trim().uuid("无效的用户 ID 格式").optional()
  ),
  category: z.preprocess(
    emptyToUndefined,
    z.enum(AUDIT_EVENT_CATEGORIES).default("all")
  ),
  eventType: z.preprocess(
    emptyToUndefined,
    z.enum(AUDIT_EVENT_TYPES).optional()
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["all", "success", "failure"]).default("all")
  ),
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "limit 必须为整数" })
      .int("limit 必须为整数")
      .min(1, "每页条数最少为 1")
      .max(100, "每页条数最多为 100")
      .default(20)
  ),
  offset: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "offset 必须为整数" })
      .int("offset 必须为整数")
      .min(0, "偏移量不能为负数")
      .max(MAX_ADMIN_QUERY_OFFSET, `偏移量不能超过 ${MAX_ADMIN_QUERY_OFFSET}`)
      .default(0)
  ),
  cursor: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(512, "游标格式无效").optional()
  ),
});
export type AdminSecurityLogQueryInput = z.infer<
  typeof adminSecurityLogQuerySchema
>;

/** 后台管理员操作审计日志查询参数校验 */
export const adminAuditLogQuerySchema = z.object({
  search: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(128, "搜索关键词不能超过 128 个字符").optional()
  ),
  adminId: z.preprocess(
    emptyToUndefined,
    z.string().trim().uuid("无效的管理员 ID 格式").optional()
  ),
  action: z.preprocess(emptyToUndefined, adminAuditActionSchema.optional()),
  targetType: z.preprocess(
    emptyToUndefined,
    adminAuditTargetTypeSchema.optional()
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["all", "success", "failure"]).default("all")
  ),
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "limit 必须为整数" })
      .int("limit 必须为整数")
      .min(1, "每页条数最少为 1")
      .max(100, "每页条数最多为 100")
      .default(20)
  ),
  offset: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "offset 必须为整数" })
      .int("offset 必须为整数")
      .min(0, "偏移量不能为负数")
      .max(MAX_ADMIN_QUERY_OFFSET, `偏移量不能超过 ${MAX_ADMIN_QUERY_OFFSET}`)
      .default(0)
  ),
  cursor: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(512, "游标格式无效").optional()
  ),
});
export type AdminAuditLogQueryInput = z.infer<typeof adminAuditLogQuerySchema>;

/** 管理员账号列表查询参数校验 */
export const adminAccountListQuerySchema = z.object({
  search: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(128, "搜索关键词不能超过 128 个字符").optional()
  ),
  role: z.preprocess(
    emptyToUndefined,
    z.enum(["all", ...ADMIN_ROLES]).default("all")
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["all", ...ADMIN_STATUSES]).default("all")
  ),
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "limit 必须为整数" })
      .int("limit 必须为整数")
      .min(1, "每页条数最少为 1")
      .max(100, "每页条数最多为 100")
      .default(20)
  ),
  offset: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "offset 必须为整数" })
      .int("offset 必须为整数")
      .min(0, "偏移量不能为负数")
      .max(MAX_ADMIN_QUERY_OFFSET, `偏移量不能超过 ${MAX_ADMIN_QUERY_OFFSET}`)
      .default(0)
  ),
  cursor: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(512, "游标格式无效").optional()
  ),
});
export type AdminAccountListQueryInput = z.infer<
  typeof adminAccountListQuerySchema
>;

/** 新增管理员账号请求校验（仅 super_admin 可调用） */
export const adminCreateAccountSchema = z.object({
  email: normalizedEmailSchema,
  displayName: z
    .string({ required_error: "请输入管理员姓名" })
    .trim()
    .min(1, "管理员姓名不能为空")
    .max(64, "管理员姓名不能超过 64 个字符"),
  password: strongPasswordSchema,
  role: z.enum(ADMIN_ROLES, { required_error: "请选择管理员角色" }),
});
export type AdminCreateAccountInput = z.infer<typeof adminCreateAccountSchema>;

/** 更新管理员账号请求校验（仅 super_admin 可调用） */
export const adminUpdateAccountSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1, "管理员姓名不能为空")
      .max(64, "管理员姓名不能超过 64 个字符")
      .optional(),
    role: z.enum(ADMIN_ROLES).optional(),
    status: z.enum(ADMIN_STATUSES).optional(),
    password: strongPasswordSchema.optional(),
  })
  .refine(
    (data) =>
      data.displayName !== undefined ||
      data.role !== undefined ||
      data.status !== undefined ||
      data.password !== undefined,
    { message: "请至少提供一项需要更新的管理员字段" }
  );
export type AdminUpdateAccountInput = z.infer<typeof adminUpdateAccountSchema>;

/** 后台代建用户请求校验（支持企业与自定义邮箱域名） */
export const adminCreateUserSchema = z.object({
  email: normalizedEmailSchema,
  displayName: z
    .string({ required_error: "请输入显示名称" })
    .trim()
    .min(1, "显示名称不能为空")
    .max(64, "显示名称不能超过 64 个字符"),
  password: strongPasswordSchema,
  timezone: z
    .string()
    .trim()
    .min(1, "请选择有效时区")
    .max(64, "时区标识符不能超过 64 个字符")
    .refine(isValidTimezone, "请输入有效的 IANA 时区")
    .default("Asia/Shanghai"),
  bio: z
    .string()
    .trim()
    .max(280, "个人简介不能超过 280 个字符")
    .default(""),
  status: z.enum(["active", "disabled"]).default("active"),
});
export type AdminCreateUserInput = z.infer<typeof adminCreateUserSchema>;

/** 后台重置管理员密码请求校验（仅 super_admin 可调用） */
export const adminResetAdminPasswordSchema = z.object({
  newPassword: strongPasswordSchema,
});
export type AdminResetAdminPasswordInput = z.infer<
  typeof adminResetAdminPasswordSchema
>;

/** 手动触发后台数据分批清理请求校验 */
export const adminCleanupTriggerSchema = z.object({
  sessionRetentionDays: z.coerce.number().int().min(1).max(3650).optional(),
  auditLogRetentionDays: z.coerce.number().int().min(1).max(3650).optional(),
  adminAuditLogRetentionDays: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .optional(),
  webhookDeliveryRetentionDays: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .optional(),
  batchSize: z.coerce.number().int().min(1).max(1000).optional(),
  maxBatches: z.coerce.number().int().min(1).max(100).optional(),
});
export type AdminCleanupTriggerInput = z.infer<
  typeof adminCleanupTriggerSchema
>;

const batchUserIdsSchema = z
  .array(z.string().trim().uuid("无效的用户 ID 格式"), {
    required_error: "请至少选择一个目标用户",
  })
  .min(1, "请至少选择 1 个目标用户")
  .max(100, "单次批量操作最多支持 100 个用户")
  .transform((ids) => Array.from(new Set(ids)));

/** 后台批量启用/禁用用户状态请求校验（1~100 去重 UUID） */
export const adminBatchUserStatusSchema = z.object({
  userIds: batchUserIdsSchema,
  status: z.enum(["active", "disabled"], {
    required_error: "请选择目标账户状态",
  }),
  reason: z
    .string()
    .trim()
    .max(200, "操作备注不能超过 200 个字符")
    .optional(),
});
export type AdminBatchUserStatusInput = z.infer<
  typeof adminBatchUserStatusSchema
>;

/** 后台批量强制下线用户全端会话请求校验（1~100 去重 UUID） */
export const adminBatchRevokeSessionsSchema = z.object({
  userIds: batchUserIdsSchema,
  reason: z
    .string()
    .trim()
    .max(200, "操作备注不能超过 200 个字符")
    .optional(),
});
export type AdminBatchRevokeSessionsInput = z.infer<
  typeof adminBatchRevokeSessionsSchema
>;

/** 后台数据导出格式枚举 */
export const ADMIN_EXPORT_FORMATS = ["csv", "jsonl"] as const;
export type AdminExportFormat = (typeof ADMIN_EXPORT_FORMATS)[number];

/** 后台数据导出格式校验（csv | jsonl） */
export const adminExportFormatSchema = z.enum(ADMIN_EXPORT_FORMATS, {
  errorMap: () => ({ message: "仅支持 csv 或 jsonl 导出格式" }),
});

const webhookUrlSchema = z
  .string({ required_error: "请输入 Webhook 目标地址" })
  .trim()
  .min(1, "请输入 Webhook 目标地址")
  .max(512, "Webhook 目标地址不能超过 512 个字符")
  .refine((raw) => {
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }, "Webhook 目标地址必须为合法的 https:// 或 http:// URL");

const webhookEventsSchema = z
  .array(z.enum(WEBHOOK_SUBSCRIBABLE_EVENTS), {
    required_error: "请至少订阅一个 Webhook 事件",
  })
  .min(1, "请至少订阅一个 Webhook 事件")
  .max(32, "单端点最多订阅 32 项事件")
  .transform((events) => Array.from(new Set(events)));

/** 后台创建 Webhook 端点请求校验 */
export const adminCreateWebhookSchema = z.object({
  name: z
    .string({ required_error: "请输入端点名称" })
    .trim()
    .min(1, "端点名称不能为空")
    .max(100, "端点名称不能超过 100 个字符"),
  url: webhookUrlSchema,
  events: webhookEventsSchema,
  description: z
    .string()
    .trim()
    .max(256, "端点说明不能超过 256 个字符")
    .default(""),
  status: z.enum(WEBHOOK_ENDPOINT_STATUSES).default("active"),
  timeoutMs: z.coerce
    .number({ invalid_type_error: "超时时间必须为整数" })
    .int("超时时间必须为整数")
    .min(1000, "超时时间不能小于 1000ms")
    .max(30000, "超时时间不能超过 30000ms")
    .default(5000),
  maxRetries: z.coerce
    .number({ invalid_type_error: "最大重试次数必须为整数" })
    .int("最大重试次数必须为整数")
    .min(0, "最大重试次数不能为负数")
    .max(10, "最大重试次数不能超过 10 次")
    .default(5),
});
export type AdminCreateWebhookInput = z.infer<typeof adminCreateWebhookSchema>;

/** 后台更新 Webhook 端点请求校验 */
export const adminUpdateWebhookSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "端点名称不能为空")
      .max(100, "端点名称不能超过 100 个字符")
      .optional(),
    url: webhookUrlSchema.optional(),
    events: webhookEventsSchema.optional(),
    description: z
      .string()
      .trim()
      .max(256, "端点说明不能超过 256 个字符")
      .optional(),
    status: z.enum(WEBHOOK_ENDPOINT_STATUSES).optional(),
    timeoutMs: z.coerce
      .number({ invalid_type_error: "超时时间必须为整数" })
      .int("超时时间必须为整数")
      .min(1000, "超时时间不能小于 1000ms")
      .max(30000, "超时时间不能超过 30000ms")
      .optional(),
    maxRetries: z.coerce
      .number({ invalid_type_error: "最大重试次数必须为整数" })
      .int("最大重试次数必须为整数")
      .min(0, "最大重试次数不能为负数")
      .max(10, "最大重试次数不能超过 10 次")
      .optional(),
    rotateSecret: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.url !== undefined ||
      data.events !== undefined ||
      data.description !== undefined ||
      data.status !== undefined ||
      data.timeoutMs !== undefined ||
      data.maxRetries !== undefined ||
      data.rotateSecret === true,
    { message: "请至少提供一项需要更新的 Webhook 字段" }
  );
export type AdminUpdateWebhookInput = z.infer<typeof adminUpdateWebhookSchema>;

/** 后台 Webhook 投递记录分页查询校验 */
export const adminWebhookDeliveryListQuerySchema = z.object({
  endpointId: z.preprocess(
    emptyToUndefined,
    z.string().trim().uuid("无效的 Webhook 端点 ID 格式").optional()
  ),
  eventType: z.preprocess(
    emptyToUndefined,
    z.enum(WEBHOOK_EVENT_TYPES).optional()
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["all", ...WEBHOOK_DELIVERY_STATUSES]).default("all")
  ),
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "limit 必须为整数" })
      .int("limit 必须为整数")
      .min(1, "每页条数最少为 1")
      .max(100, "每页条数最多为 100")
      .default(20)
  ),
  offset: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "offset 必须为整数" })
      .int("offset 必须为整数")
      .min(0, "偏移量不能为负数")
      .max(MAX_ADMIN_QUERY_OFFSET, `偏移量不能超过 ${MAX_ADMIN_QUERY_OFFSET}`)
      .default(0)
  ),
  cursor: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(512, "游标格式无效").optional()
  ),
});
export type AdminWebhookDeliveryListQueryInput = z.infer<
  typeof adminWebhookDeliveryListQuerySchema
>;
