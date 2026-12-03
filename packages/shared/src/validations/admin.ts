import { z } from "zod";
import { avatarUrlSchema, isValidTimezone } from "./account";
import { normalizedEmailSchema, strongPasswordSchema } from "./auth";
import {
  AUDIT_EVENT_CATEGORIES,
  AUDIT_EVENT_TYPES,
  MAX_QUERY_OFFSET,
} from "./security";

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

/** 管理员内置审计操作类型常量 */
export const ADMIN_AUDIT_ACTIONS = [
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
export type BuiltinAdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];
/** 允许内置审计动作与合规自定义业务标识（保留自动补全提示） */
export type AdminAuditAction = BuiltinAdminAuditAction | (string & {});

/** 管理员内置审计目标实体类型常量 */
export const ADMIN_AUDIT_TARGET_TYPES = [
  "user",
  "user_session",
  "admin",
  "admin_session",
  "system",
] as const;
export type BuiltinAdminAuditTargetType =
  (typeof ADMIN_AUDIT_TARGET_TYPES)[number];
/** 允许内置目标实体类型与合规自定义业务实体标识（保留自动补全提示） */
export type AdminAuditTargetType =
  | BuiltinAdminAuditTargetType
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
export const ADMIN_AUDIT_ACTION_LABELS: Record<BuiltinAdminAuditAction, string> = {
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
};

/** 管理员内置审计目标类型中文展示标签 */
export const ADMIN_AUDIT_TARGET_LABELS: Record<
  BuiltinAdminAuditTargetType,
  string
> = {
  user: "门户用户",
  user_session: "用户会话",
  admin: "管理员账号",
  admin_session: "管理员会话",
  system: "系统运维",
};

/** 获取管理员角色可读名称 */
export function getAdminRoleLabel(role: string): string {
  return ADMIN_ROLE_LABELS[role as AdminRole] ?? role;
}

/** 获取管理员审计动作可读名称（未命中内置词典时透传自定义标识） */
export function getAdminAuditActionLabel(action: string): string {
  return (
    ADMIN_AUDIT_ACTION_LABELS[action as BuiltinAdminAuditAction] ?? action
  );
}

/** 获取管理员审计目标可读名称（未命中内置词典时透传自定义标识） */
export function getAdminAuditTargetLabel(targetType: string): string {
  return (
    ADMIN_AUDIT_TARGET_LABELS[targetType as BuiltinAdminAuditTargetType] ??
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
  batchSize: z.coerce.number().int().min(1).max(1000).optional(),
  maxBatches: z.coerce.number().int().min(1).max(100).optional(),
});
export type AdminCleanupTriggerInput = z.infer<
  typeof adminCleanupTriggerSchema
>;
