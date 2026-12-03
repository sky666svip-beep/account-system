import type {
  AuditEventCategory,
  AuditEventType,
} from "@account-system/shared/validations";
import { TIMEZONE_OPTIONS } from "@account-system/shared/validations";
import { formatMessage, resolveLocale } from "@account-system/shared/utils";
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
  formatMessage,
  resolveLocale,
  zhDictionary,
  type Dictionary,
  type Locale,
};

const DICTIONARIES: Record<Locale, Dictionary> = {
  zh: zhDictionary,
  en: enDictionary,
};

/** 获取对应语言的强类型词典 */
export function getDictionary(locale?: Locale | string | null): Dictionary {
  const resolved = resolveLocale(locale);
  return DICTIONARIES[resolved];
}

const CJK_REGEX = /[\u4e00-\u9fa5]/;

/** 根据后端 ApiError.code 返回本地化错误提示，未命中则优雅回退（英文态过滤中文防混语） */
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

/** 获取指定语言下的时区展示文案（直接消费共享 TIMEZONE_OPTIONS 单源中英文标签） */
export function getLocalizedTimezoneLabel(
  tzValue: string,
  locale: Locale
): string {
  const matched = TIMEZONE_OPTIONS.find((item) => item.value === tzValue);
  if (!matched) return tzValue;
  return resolveLocale(locale) === "en" ? matched.labelEn : matched.label;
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
