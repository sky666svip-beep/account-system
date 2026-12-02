import type {
  AuditEventCategory,
  AuditEventStatus,
  AuditEventType,
  DeviceType,
} from "./validations/security";

export type {
  AuditEventCategory,
  AuditEventStatus,
  AuditEventType,
  DeviceType,
};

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
}

/** 依赖服务健康状态 */
export type ServiceHealth = "up" | "down";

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
