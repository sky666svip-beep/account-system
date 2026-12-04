import { z } from "zod";

/** 列表分页查询允许的最大偏移量（防止深分页拖垮数据库或触发 PostgreSQL int4 溢出） */
export const MAX_QUERY_OFFSET = 10_000;

/** 客户端设备形态分类 */
export const DEVICE_TYPES = ["desktop", "mobile", "tablet", "unknown"] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

/** 安全审计事件枚举 */
export const AUDIT_EVENT_TYPES = [
  "login_success",
  "login_failed",
  "logout",
  "register",
  "password_changed",
  "password_reset",
  "profile_updated",
  "session_revoked",
  "other_sessions_revoked",
] as const;
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

/** 审计日志结果状态 */
export type AuditEventStatus = "success" | "failure";

/** 安全审计日志筛选分类 */
export const AUDIT_EVENT_CATEGORIES = [
  "all",
  "auth",
  "password",
  "account",
] as const;
export type AuditEventCategory = (typeof AUDIT_EVENT_CATEGORIES)[number];

export interface AuditEventMeta {
  readonly label: string;
  readonly category: Exclude<AuditEventCategory, "all">;
}

/** 审计事件中文名称与分类归属映射 */
export const AUDIT_EVENT_LABELS: Record<AuditEventType, AuditEventMeta> = {
  login_success: { label: "密码登录成功", category: "auth" },
  login_failed: { label: "登录验证失败", category: "auth" },
  logout: { label: "主动退出登录", category: "auth" },
  register: { label: "新账户注册", category: "auth" },
  password_changed: { label: "修改登录密码", category: "password" },
  password_reset: { label: "找回并重置密码", category: "password" },
  profile_updated: { label: "更新基本资料", category: "account" },
  session_revoked: { label: "远程下线单台设备", category: "account" },
  other_sessions_revoked: { label: "一键下线其他设备", category: "account" },
};

/** 筛选分类对应的审计事件列表 */
export const AUDIT_CATEGORY_EVENTS: Record<
  AuditEventCategory,
  readonly AuditEventType[]
> = {
  all: AUDIT_EVENT_TYPES,
  auth: ["login_success", "login_failed", "logout", "register"],
  password: ["password_changed", "password_reset"],
  account: ["profile_updated", "session_revoked", "other_sessions_revoked"],
};

/** 筛选分类面向用户的中文标签 */
export const AUDIT_CATEGORY_LABELS: Record<AuditEventCategory, string> = {
  all: "全部事件",
  auth: "登录认证",
  password: "密码安全",
  account: "会话与资料",
};

/** 根据事件类型获取中文可读标题 */
export function getAuditEventLabel(eventType: string): string {
  return (
    AUDIT_EVENT_LABELS[eventType as AuditEventType]?.label ?? eventType
  );
}

const emptyToUndefined = (value: unknown): unknown =>
  value === "" || value === null ? undefined : value;

/** GET /api/account/audit-logs 查询参数校验规则 */
export const auditLogQuerySchema = z.object({
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "limit 必须为整数" })
      .int("limit 必须为整数")
      .min(1, "每页条数最少为 1")
      .max(50, "每页条数最多为 50")
      .default(15)
  ),
  offset: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ invalid_type_error: "offset 必须为整数" })
      .int("offset 必须为整数")
      .min(0, "偏移量不能为负数")
      .max(MAX_QUERY_OFFSET, `偏移量不能超过 ${MAX_QUERY_OFFSET}`)
      .default(0)
  ),
  category: z.preprocess(
    emptyToUndefined,
    z.enum(AUDIT_EVENT_CATEGORIES).default("all")
  ),
  cursor: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(512, "游标格式无效").optional()
  ),
});

export type AuditLogQueryInput = z.infer<typeof auditLogQuerySchema>;

/** DELETE /api/account/sessions/[sessionId] 路径参数校验 */
export const sessionIdParamSchema = z
  .string({ required_error: "缺少会话标识" })
  .trim()
  .uuid("无效的会话标识格式");

function detectClientName(ua: string): string {
  if (/EdgA?\/|EdgiOS\//i.test(ua)) return "Edge";
  if (/Firefox\/|FxiOS\//i.test(ua)) return "Firefox";
  if (/Chrome\/|CriOS\/|Chromium\//i.test(ua)) return "Chrome";
  if (/Safari\//i.test(ua)) return "Safari";
  if (/curl\//i.test(ua)) return "curl";
  return "未知客户端";
}

function detectOperatingSystem(ua: string): {
  os: string;
  deviceType: DeviceType;
} {
  if (/iPad/i.test(ua)) {
    return { os: "iOS", deviceType: "tablet" };
  }
  if (/iPhone|iPod/i.test(ua)) {
    return { os: "iOS", deviceType: "mobile" };
  }
  if (/Android/i.test(ua)) {
    return {
      os: "Android",
      deviceType: /Mobile/i.test(ua) ? "mobile" : "tablet",
    };
  }
  if (/Tablet|PlayBook|Silk/i.test(ua)) {
    return { os: "未知系统", deviceType: "tablet" };
  }
  if (/Windows/i.test(ua)) {
    return { os: "Windows", deviceType: "desktop" };
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return { os: "macOS", deviceType: "desktop" };
  }
  if (/Linux|X11|Ubuntu|CrOS/i.test(ua)) {
    return { os: "Linux", deviceType: "desktop" };
  }
  return { os: "未知系统", deviceType: "unknown" };
}

/** 零依赖纯函数：解析 User-Agent 为可读设备标签与设备形态 */
export function parseUserAgent(userAgent?: string | null): {
  deviceLabel: string;
  deviceType: DeviceType;
} {
  const raw = userAgent?.trim();
  if (!raw) {
    return { deviceLabel: "未知客户端 · 未知系统", deviceType: "unknown" };
  }

  const client = detectClientName(raw);
  const { os, deviceType } = detectOperatingSystem(raw);
  return {
    deviceLabel: `${client} · ${os}`,
    deviceType,
  };
}
