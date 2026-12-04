/** 通用账户系统内置 Webhook 事件列表（零业务耦合，覆盖用户生命周期与安全事件） */
export const WEBHOOK_EVENT_TYPES = [
  "user.registered",
  "user.created",
  "user.profile_updated",
  "user.disabled",
  "user.enabled",
  "user.password_changed",
  "user.password_reset",
  "user.sessions_revoked",
  "user.identity_linked",
  "user.identity_unlinked",
  "webhook.ping",
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** 允许在 Webhook 端点中订阅的事件标识（含 "*" 全量通配符） */
export const WEBHOOK_SUBSCRIBABLE_EVENTS = [
  "*",
  ...WEBHOOK_EVENT_TYPES,
] as const;

export type WebhookSubscribableEvent =
  (typeof WEBHOOK_SUBSCRIBABLE_EVENTS)[number];

/** Webhook 端点启用状态 */
export const WEBHOOK_ENDPOINT_STATUSES = ["active", "disabled"] as const;
export type WebhookEndpointStatus = (typeof WEBHOOK_ENDPOINT_STATUSES)[number];

/** Webhook 投递任务状态机 */
export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "retrying",
  "delivered",
  "dead_letter",
] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

/** 内置 Webhook 事件中文展示标签 */
export const WEBHOOK_EVENT_LABELS: Record<WebhookEventType, string> = {
  "user.registered": "用户自主注册",
  "user.created": "后台代建用户",
  "user.profile_updated": "用户资料更新",
  "user.disabled": "用户账户停用",
  "user.enabled": "用户账户恢复启用",
  "user.password_changed": "用户自主修改密码",
  "user.password_reset": "用户密码重置",
  "user.sessions_revoked": "用户会话强制下线",
  "user.identity_linked": "绑定第三方身份",
  "user.identity_unlinked": "解绑第三方身份",
  "webhook.ping": "端点连通性测试",
};

/** 获取 Webhook 事件可读名称 */
export function getWebhookEventLabel(eventType: string): string {
  if (eventType === "*") {
    return "全部事件（通配）";
  }
  return WEBHOOK_EVENT_LABELS[eventType as WebhookEventType] ?? eventType;
}

/** 安全解析数据库中存储的 Webhook 订阅事件 JSON 字符串 */
export function parseWebhookEvents(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return Array.from(
      new Set(
        parsed
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      )
    );
  } catch {
    return [];
  }
}
