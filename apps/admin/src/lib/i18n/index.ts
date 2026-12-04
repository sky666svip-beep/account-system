import type {
  AdminRole,
  AuditEventCategory,
  AuditEventType,
  ExtendedAdminAuditAction,
  ExtendedAdminAuditTargetType,
  WebhookDeliveryStatus,
  WebhookEventType,
} from "@account-system/shared/types";
import { formatMessage, resolveLocale } from "@account-system/shared/utils";
import { TIMEZONE_OPTIONS } from "@account-system/shared/validations";
import { enDictionary } from "./en";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  type AdminDictionary,
  type Locale,
  type PreflightCodeKey,
} from "./types";
import { zhDictionary } from "./zh";

export {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  enDictionary,
  formatMessage,
  resolveLocale,
  zhDictionary,
  type AdminDictionary,
  type Locale,
  type PreflightCodeKey,
};

const DICTIONARIES: Record<Locale, AdminDictionary> = {
  zh: zhDictionary,
  en: enDictionary,
};

const CJK_REGEX = /[\u4e00-\u9fa5]/;

/** 获取对应语言的强类型双语词典 */
export function getDictionary(locale?: Locale | string | null): AdminDictionary {
  return DICTIONARIES[resolveLocale(locale)];
}

/** 根据后端错误码返回本地化错误提示 */
export function getLocalizedApiError(
  code: string | undefined | null,
  fallbackMessage: string,
  locale: Locale
): string {
  const resolved = resolveLocale(locale);
  const dict = DICTIONARIES[resolved];
  if (code) {
    const mapped = dict.errors.apiCodes[code];
    if (mapped) return mapped;
  }
  const trimmed = fallbackMessage.trim();
  if (trimmed && (resolved === "zh" || !CJK_REGEX.test(trimmed))) {
    return trimmed;
  }
  return dict.errors.apiCodes.INTERNAL_ERROR;
}

/** 获取角色本地化标签 */
export function getLocalizedRoleLabel(role: AdminRole, locale: Locale): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return dict.roles.labels[role] ?? role;
}

/** 获取门户安全审计事件本地化名称 */
export function getLocalizedAuditEventLabel(
  eventType: string,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return dict.auditLogs.events[eventType as AuditEventType] ?? eventType;
}

/** 获取门户安全审计分类本地化名称 */
export function getLocalizedAuditCategoryLabel(
  category: AuditEventCategory,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return dict.auditLogs.categories[category] ?? category;
}

/** 获取后台管理员操作动作本地化名称（含 v3 新增 8 项，自定义扩展动作原样透传） */
export function getLocalizedAdminActionLabel(
  action: string,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return dict.adminLogs.actions[action as ExtendedAdminAuditAction] ?? action;
}

/** 获取后台操作目标类型本地化名称（含 webhook，自定义扩展实体原样透传） */
export function getLocalizedAdminTargetLabel(
  targetType: string,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return (
    dict.adminLogs.targetTypes[targetType as ExtendedAdminAuditTargetType] ??
    targetType
  );
}

/** 获取 Webhook 订阅事件本地化名称（通配符 "*" 映射为全部事件标签） */
export function getLocalizedWebhookEventLabel(
  eventType: string,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  if (eventType === "*") {
    return dict.webhooks.allEventsBadge;
  }
  return dict.webhooks.events[eventType as WebhookEventType] ?? eventType;
}

/** 获取 Webhook 投递状态本地化名称 */
export function getLocalizedWebhookDeliveryStatus(
  status: WebhookDeliveryStatus,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return dict.webhooks.deliveryStatuses[status] ?? status;
}

/** 英文模式下避免直接展示服务端中文投递错误片段 */
export function getLocalizedDeliveryError(
  rawError: string | null | undefined,
  httpStatus: number | null | undefined,
  locale: Locale
): string | null {
  const trimmed = rawError?.trim();
  if (!trimmed) return null;
  const resolved = resolveLocale(locale);
  if (resolved === "en" && CJK_REGEX.test(trimmed)) {
    if (typeof httpStatus === "number" && httpStatus > 0) {
      return `HTTP ${httpStatus}`;
    }
    return DICTIONARIES.en.webhooks.deliveryErrorFallback;
  }
  return trimmed;
}

/** 获取外部 OAuth / OIDC 提供商本地化标签 */
export function getLocalizedOAuthProviderLabel(
  provider: string,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  const normalized = provider.toLowerCase();
  if (normalized === "github") return dict.userDetail.providerLabels.github;
  if (normalized === "google") return dict.userDetail.providerLabels.google;
  if (normalized === "oidc") return dict.userDetail.providerLabels.oidc;
  return provider.toUpperCase();
}

/** 英文模式下过滤服务端历史写入的纯中文 detail，杜绝界面中英混杂 */
export function getLocalizedAuditDetail(
  detail: string | null | undefined,
  locale: Locale
): string | null {
  const trimmed = detail?.trim();
  if (!trimmed) return null;
  if (resolveLocale(locale) === "en" && CJK_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/** 按固定预检错误码映射双语提示，杜绝英文端裸显后端中文 message */
export function getLocalizedPreflightMessage(
  code: string,
  fallbackMessage: string,
  locale: Locale
): string {
  const resolved = resolveLocale(locale);
  const dict = DICTIONARIES[resolved];
  const mapped = dict.system.preflightCodes[code as PreflightCodeKey];
  if (mapped) return mapped;

  const trimmed = fallbackMessage.trim();
  if (trimmed && (resolved === "zh" || !CJK_REGEX.test(trimmed))) {
    return trimmed;
  }
  return dict.system.preflightUnknownIssue;
}

/** 获取时区本地化文案（直接消费共享 TIMEZONE_OPTIONS 单源中英文标签） */
export function getLocalizedTimezoneLabel(
  tzValue: string,
  locale: Locale
): string {
  const matched = TIMEZONE_OPTIONS.find((item) => item.value === tzValue);
  if (!matched) return tzValue;
  return resolveLocale(locale) === "en" ? matched.labelEn : matched.label;
}

/** 本地化设备标签中的兜底中文片段 */
export function getLocalizedDeviceLabel(
  deviceLabel: string,
  locale: Locale
): string {
  if (resolveLocale(locale) !== "en") {
    return deviceLabel;
  }
  return deviceLabel
    .replace(/未知客户端/g, enDictionary.common.unknownClient)
    .replace(/未知系统/g, enDictionary.common.unknownSystem);
}

/** 格式化运行时长秒数为紧凑易读字符串 */
export function formatUptime(seconds: number, locale: Locale): string {
  const safe = Math.max(0, Math.floor(seconds));
  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  const secs = safe % 60;

  if (locale === "en") {
    if (days > 0) return `${days}d ${hours}h ${minutes}m`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${secs}s`;
    return `${secs}s`;
  }

  if (days > 0) return `${days}天 ${hours}小时 ${minutes}分`;
  if (hours > 0) return `${hours}小时 ${minutes}分`;
  if (minutes > 0) return `${minutes}分 ${secs}秒`;
  return `${secs}秒`;
}
