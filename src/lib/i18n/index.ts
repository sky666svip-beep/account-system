import type {
  AuditEventCategory,
  AuditEventType,
} from "../validations/security";
import { TIMEZONE_OPTIONS } from "../validations/account";
import { enDictionary } from "./en";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  type Dictionary,
  type Locale,
} from "./types";
import { zhDictionary } from "./zh";

export {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  enDictionary,
  zhDictionary,
  type Dictionary,
  type Locale,
};

const DICTIONARIES: Record<Locale, Dictionary> = {
  zh: zhDictionary,
  en: enDictionary,
};

const TIMEZONE_LABELS_EN: Record<string, string> = {
  "Asia/Shanghai": "China Standard Time (UTC+08:00) · Shanghai",
  "Asia/Hong_Kong": "Hong Kong Time (UTC+08:00) · Hong Kong",
  "Asia/Singapore": "Singapore Time (UTC+08:00) · Singapore",
  "Asia/Tokyo": "Japan Standard Time (UTC+09:00) · Tokyo",
  UTC: "Coordinated Universal Time (UTC+00:00) · UTC",
  "Europe/London": "Greenwich Mean Time (UTC+00:00) · London",
  "Europe/Berlin": "Central European Time (UTC+01:00) · Berlin",
  "America/New_York": "Eastern Time (UTC-05:00) · New York",
  "America/Los_Angeles": "Pacific Time (UTC-08:00) · Los Angeles",
  "Australia/Sydney": "Australian Eastern Time (UTC+10:00) · Sydney",
};

/** 规范化语言标识符（默认回退为 zh） */
export function resolveLocale(input?: string | null): Locale {
  if (!input) return DEFAULT_LOCALE;
  const normalized = input.trim().toLowerCase();
  if (
    normalized === "en" ||
    normalized.startsWith("en-") ||
    normalized.startsWith("en_")
  ) {
    return "en";
  }
  return "zh";
}

/** 获取对应语言的强类型词典 */
export function getDictionary(locale?: Locale | string | null): Dictionary {
  const resolved = resolveLocale(locale);
  return DICTIONARIES[resolved];
}

/** 插值替换文案模板中的 `{key}` 占位符 */
export function formatMessage(
  template: string,
  params?: Record<string, string | number>
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key)
      ? String(params[key])
      : match
  );
}

/** 根据后端 ApiError.code 返回本地化错误提示，未命中则优雅回退 */
export function getLocalizedApiError(
  code: string | undefined | null,
  fallbackMessage: string,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  if (code) {
    const mapped = dict.errors.apiCodes[code];
    if (mapped) return mapped;
  }
  if (fallbackMessage.trim()) {
    return fallbackMessage;
  }
  return dict.errors.apiCodes.INTERNAL_ERROR;
}

/** 获取指定语言下的审计事件可读名称 */
export function getLocalizedAuditEventLabel(
  eventType: string,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return dict.security.events[eventType as AuditEventType] ?? eventType;
}

/** 获取指定语言下的审计分类筛选名称 */
export function getLocalizedAuditCategoryLabel(
  category: AuditEventCategory,
  locale: Locale
): string {
  const dict = DICTIONARIES[resolveLocale(locale)];
  return dict.security.categories[category] ?? category;
}

/** 获取指定语言下的时区展示文案 */
export function getLocalizedTimezoneLabel(
  tzValue: string,
  locale: Locale
): string {
  if (resolveLocale(locale) === "en") {
    return TIMEZONE_LABELS_EN[tzValue] ?? tzValue;
  }
  const matched = TIMEZONE_OPTIONS.find((item) => item.value === tzValue);
  return matched?.label ?? tzValue;
}

/** 将设备标签中的兜底中文片段按当前语言本地化 */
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
