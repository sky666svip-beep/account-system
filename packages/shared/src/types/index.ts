import type {
  AdminAuditAction,
  AdminAuditTargetType,
  AdminExportFormat,
  AdminPermission,
  AdminRole,
  AdminStatus,
  BuiltinAdminAuditAction,
  BuiltinAdminAuditTargetType,
  ExtendedAdminAuditAction,
  ExtendedAdminAuditTargetType,
} from "../validations/admin";
import type {
  AuditEventCategory,
  AuditEventStatus,
  AuditEventType,
  DeviceType,
} from "../validations/security";
import type {
  WebhookDeliveryStatus,
  WebhookEndpointStatus,
  WebhookEventType,
  WebhookSubscribableEvent,
} from "../validations/webhook";

export type {
  AdminAuditAction,
  AdminAuditTargetType,
  AdminExportFormat,
  AdminPermission,
  AdminRole,
  AdminStatus,
  AuditEventCategory,
  AuditEventStatus,
  AuditEventType,
  BuiltinAdminAuditAction,
  BuiltinAdminAuditTargetType,
  DeviceType,
  ExtendedAdminAuditAction,
  ExtendedAdminAuditTargetType,
  WebhookDeliveryStatus,
  WebhookEndpointStatus,
  WebhookEventType,
  WebhookSubscribableEvent,
};

/** 共享语言标识类型 */
export type SharedLocale = "zh" | "en";

/** 账户启用状态 */
export type AccountStatus = "active" | "disabled";

/** 前后端共享的用户账户资料契约（严禁包含密码哈希等敏感字段） */
export interface AccountProfile {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string;
  timezone: string;
  status: AccountStatus;
  loginCount: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  profileCompleteness: number;
}

/** 资料完整度计算所需的通用基础字段子集 */
export interface ProfileCompletenessInput {
  email?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  timezone?: string | null;
}

/** 统一成功响应体 */
export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

/** 统一错误明细 */
export interface ApiErrorDetail {
  code: string;
  message: string;
  fieldErrors?: Record<string, string>;
}

/** 统一错误响应体 */
export interface ApiError {
  ok: false;
  error: ApiErrorDetail;
}

/** 统一 API 响应联合类型 */
export type ApiResponse<T> = ApiSuccess<T> | ApiError;

/** 登录成功返回数据 */
export interface LoginResult {
  user: AccountProfile;
}

/** 邮箱验证码业务场景 */
export type VerificationPurpose =
  | "register"
  | "reset_password"
  | "change_password";

/** 发送验证码成功响应数据 */
export interface SendCodeResult {
  cooldownSeconds: number;
  expiresInSeconds: number;
  message: string;
  maskedEmail?: string;
}

/** 注册成功响应数据 */
export interface RegisterResult {
  user: AccountProfile;
}

/** 找回/重置密码成功响应数据 */
export interface ResetPasswordResult {
  reset: true;
  message: string;
}

/** 修改密码成功响应数据 */
export interface ChangePasswordResult {
  changed: true;
  message: string;
}

/** 单条多端活跃会话展示契约 */
export interface ActiveSessionItem {
  id: string;
  deviceLabel: string;
  deviceType: DeviceType;
  ipAddress: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

/** GET /api/account/sessions 响应数据 */
export interface ActiveSessionsResult {
  sessions: ActiveSessionItem[];
  totalActive: number;
  sessionVersion: number;
}

/** DELETE /api/account/sessions/[sessionId] 响应数据 */
export interface RevokeSessionResult {
  revokedId: string;
  message: string;
}

/** POST /api/account/sessions/revoke-others 响应数据 */
export interface RevokeOtherSessionsResult {
  revokedCount: number;
  message: string;
}

/** 单条安全审计日志展示契约 */
export interface AuditLogItem {
  id: string;
  eventType: AuditEventType;
  eventLabel: string;
  status: AuditEventStatus;
  ipAddress: string;
  deviceLabel: string;
  detail: string;
  createdAt: string;
}

/** GET /api/account/audit-logs 分页响应数据 */
export interface AuditLogListResult {
  logs: AuditLogItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor?: string | null;
}

/** 内置 OAuth 2.0 / OIDC 身份提供商标识 */
export type BuiltinOAuthProvider = "github" | "google" | "oidc";
/** 通用 OAuth / OIDC 身份提供商标识（支持自定义提供商名称无侵入扩展） */
export type OAuthProvider = BuiltinOAuthProvider | (string & {});

/** 前端可见的第三方登录提供商状态摘要 */
export interface OAuthProviderInfo {
  id: OAuthProvider;
  name: string;
  enabled: boolean;
}

/** 单条已绑定的外部 OAuth / OIDC 身份契约 */
export interface UserIdentityItem {
  id: string;
  provider: OAuthProvider;
  providerAccountId: string;
  providerEmail: string | null;
  emailVerified: boolean;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /api/account/identities 响应数据 */
export interface UserIdentitiesResult {
  identities: UserIdentityItem[];
  hasPassword: boolean;
  canUnlink: boolean;
  availableProviders: OAuthProviderInfo[];
}

/** DELETE /api/account/identities/[identityId] 响应数据 */
export interface UnlinkIdentityResult {
  unlinkedId: string;
  provider: OAuthProvider;
  message: string;
}

/** 依赖服务健康状态 */
export type ServiceHealth = "up" | "down";

/** /api/live 存活探针响应契约（零外部依赖 I/O） */
export interface LivenessStatus {
  status: "alive";
  app: string;
  uptimeSeconds: number;
  timestamp: string;
}

/** /api/ready 就绪探针响应契约（校验数据库与缓存实时连通性） */
export interface ReadinessStatus {
  status: "ready" | "not_ready";
  app: string;
  db: ServiceHealth;
  redis: ServiceHealth;
  mode: {
    db: "postgres" | "pglite";
    redis: "redis" | "memory";
  };
  latencyMs?: {
    db: number;
    redis: number;
  };
  uptimeSeconds: number;
  timestamp: string;
}

/** /api/health 健康探针响应契约 */
export interface HealthStatus {
  status: "ok" | "degraded";
  db: ServiceHealth;
  redis: ServiceHealth;
  mode: {
    db: "postgres" | "pglite";
    redis: "redis" | "memory";
  };
  latencyMs?: {
    db: number;
    redis: number;
  };
  uptimeSeconds?: number;
  timestamp?: string;
}

// ============================================================================
// 管理后台（apps/admin）共享类型契约
// ============================================================================

/** 管理员资料契约（严禁包含密码哈希） */
export interface AdminProfile {
  id: string;
  email: string;
  displayName: string;
  role: AdminRole;
  status: AdminStatus;
  sessionVersion: number;
  loginCount: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 管理员登录成功返回数据 */
export interface AdminLoginResult {
  admin: AdminProfile;
}

/** 管理员单条活跃会话展示契约 */
export interface AdminSessionItem {
  id: string;
  adminId: string;
  deviceLabel: string;
  deviceType: DeviceType;
  ipAddress: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

/** 管理员活跃会话列表响应 */
export interface AdminSessionsResult {
  sessions: AdminSessionItem[];
  totalActive: number;
  sessionVersion: number;
}

/** 单条管理员操作审计日志契约 */
export interface AdminAuditLogItem {
  id: string;
  adminId: string;
  adminEmail: string;
  adminDisplayName: string;
  action: AdminAuditAction;
  actionLabel: string;
  targetType: AdminAuditTargetType;
  targetId: string;
  status: AuditEventStatus;
  ipAddress: string;
  deviceLabel: string;
  detail: string;
  createdAt: string;
}

/** 管理员操作审计日志分页响应 */
export interface AdminAuditLogListResult {
  logs: AdminAuditLogItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor?: string | null;
}

/** 后台仪表盘注册趋势单日数据点 */
export interface AdminRegistrationTrendPoint {
  date: string;
  count: number;
}

/** 全站安全审计日志单条展示契约（附带关联用户信息） */
export interface AdminGlobalSecurityLogItem {
  id: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  eventType: AuditEventType;
  eventLabel: string;
  status: AuditEventStatus;
  ipAddress: string;
  deviceLabel: string;
  detail: string;
  createdAt: string;
}

/** 全站安全审计日志分页响应 */
export interface AdminGlobalSecurityLogListResult {
  logs: AdminGlobalSecurityLogItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor?: string | null;
}

/** 后台总览仪表盘核心统计契约 */
export interface AdminDashboardOverview {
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
  recentAdminActions: AdminAuditLogItem[];
}

/** 后台用户列表单项契约 */
export interface AdminUserListItem {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  timezone: string;
  status: AccountStatus;
  sessionVersion: number;
  loginCount: number;
  activeSessionCount: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 后台用户列表分页响应 */
export interface AdminUserListResult {
  users: AdminUserListItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor?: string | null;
}

/** 后台批量用户操作单项失败明细 */
export interface AdminBatchOperationFailure {
  userId: string;
  code: string;
  message: string;
}

/** 后台批量修改用户状态响应契约 */
export interface AdminBatchUserStatusResult {
  requestedCount: number;
  updatedCount: number;
  skippedCount: number;
  status: AccountStatus;
  failures: AdminBatchOperationFailure[];
  message: string;
}

/** 后台批量强制下线用户会话响应契约 */
export interface AdminBatchRevokeSessionsResult {
  requestedCount: number;
  affectedUserCount: number;
  revokedSessionCount: number;
  failures: AdminBatchOperationFailure[];
  message: string;
}

/** 后台单个用户完整详情（资料 + 活跃会话 + 最近安全日志 + 外部绑定身份） */
export interface AdminUserDetail {
  user: AccountProfile & { sessionVersion: number };
  activeSessions: ActiveSessionItem[];
  recentAuditLogs: AuditLogItem[];
  linkedIdentities?: UserIdentityItem[];
}

/** 管理员账号列表单项契约 */
export interface AdminAccountListItem {
  id: string;
  email: string;
  displayName: string;
  role: AdminRole;
  status: AdminStatus;
  sessionVersion: number;
  loginCount: number;
  activeSessionCount: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 管理员账号列表分页响应 */
export interface AdminAccountListResult {
  admins: AdminAccountListItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor?: string | null;
}

/** 后台 Webhook 端点脱敏展示契约（严禁泄露密文或完整密钥） */
export interface WebhookEndpointItem {
  id: string;
  name: string;
  url: string;
  secretPrefix: string;
  events: string[];
  status: WebhookEndpointStatus;
  description: string;
  timeoutMs: number;
  maxRetries: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 创建或轮换 Webhook 端点密钥时的一次性返回契约（仅此次返回明文 secret） */
export interface WebhookEndpointCreatedResult {
  endpoint: WebhookEndpointItem;
  secret: string;
}

/** Webhook 端点列表响应 */
export interface WebhookEndpointListResult {
  endpoints: WebhookEndpointItem[];
  total: number;
}

/** 单条 Webhook 投递记录展示契约 */
export interface WebhookDeliveryItem {
  id: string;
  endpointId: string;
  endpointName?: string;
  eventId: string;
  eventType: WebhookEventType | (string & {});
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastError: string;
  lastDurationMs: number | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Webhook 投递记录分页响应 */
export interface WebhookDeliveryListResult {
  deliveries: WebhookDeliveryItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor?: string | null;
}

/** Webhook 端点即时 Ping 连通性测试结果 */
export interface WebhookTestPingResult {
  deliveryId: string;
  endpointId: string;
  status: WebhookDeliveryStatus;
  httpStatus: number | null;
  durationMs: number;
  error: string;
}

/** 数据库核心表体量统计（新增 4 项 v3 计数保持可选以平滑兼容存量调用方） */
export interface AdminTableStats {
  users: number;
  userSessions: number;
  activeUserSessions: number;
  securityAuditLogs: number;
  adminUsers: number;
  adminSessions: number;
  activeAdminSessions: number;
  adminAuditLogs: number;
  userIdentities?: number;
  webhookEndpoints?: number;
  webhookDeliveries?: number;
  deadLetterWebhookDeliveries?: number;
}

/** 生产环境安全预检摘要 */
export interface AdminPreflightSummary {
  ok: boolean;
  isProduction: boolean;
  errorCount: number;
  warningCount: number;
  errors: Array<{ code: string; field: string; message: string }>;
  warnings: Array<{ code: string; field: string; message: string }>;
  checkedAt: string;
}

/** 后台系统状态与运维护栏总览 */
export interface AdminSystemStatus {
  health: HealthStatus;
  tables: AdminTableStats;
  preflight: AdminPreflightSummary;
  runtime: {
    nodeVersion: string;
    nodeEnv: string;
    uptimeSeconds: number;
    cacheKeyPrefix: string;
    sessionRetentionDays: number;
    auditLogRetentionDays: number;
    adminAuditLogRetentionDays: number;
    webhookDeliveryRetentionDays?: number;
    metricsEnabled?: boolean;
  };
}
