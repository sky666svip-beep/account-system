import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { Locale } from "./i18n/types";
import type { ProfileCompletenessInput } from "./types";

const COMPLETENESS_WEIGHTS: ReadonlyArray<{
  key: keyof ProfileCompletenessInput;
  weight: number;
}> = [
  { key: "displayName", weight: 20 },
  { key: "timezone", weight: 15 },
  { key: "jobTitle", weight: 20 },
  { key: "department", weight: 15 },
  { key: "bio", weight: 20 },
  { key: "avatarUrl", weight: 10 },
];

/** 合并 Tailwind CSS 类名并自动消解冲突 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** 计算账户基本资料完整度百分比（0-100 整数） */
export function calculateProfileCompleteness(
  profile: ProfileCompletenessInput
): number {
  let score = 0;
  for (const { key, weight } of COMPLETENESS_WEIGHTS) {
    const raw = profile[key];
    if (typeof raw === "string" && raw.trim().length > 0) {
      score += weight;
    }
  }
  return Math.min(100, Math.max(0, score));
}

function toValidDate(input: string | Date | null | undefined): Date | null {
  if (!input) return null;
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

function resolveDateParams(
  timeZoneOrLocale?: string | Locale,
  localeArg?: Locale
): { timeZone: string; locale: Locale } {
  if (timeZoneOrLocale === "zh" || timeZoneOrLocale === "en") {
    return { timeZone: "Asia/Shanghai", locale: timeZoneOrLocale };
  }
  return {
    timeZone: timeZoneOrLocale?.trim() || "Asia/Shanghai",
    locale: localeArg ?? "zh",
  };
}

/**
 * 格式化日期时间（向后兼容 `(val, timeZone)`，同时支持 `(val, locale)` 与 `(val, timeZone, locale)`）
 */
export function formatDateTime(
  input: string | Date | null | undefined,
  timeZoneOrLocale?: string | Locale,
  localeArg?: Locale
): string {
  const { timeZone, locale } = resolveDateParams(timeZoneOrLocale, localeArg);
  const date = toValidDate(input);
  if (!date) return locale === "en" ? "No records yet" : "暂无记录";

  try {
    if (locale === "en") {
      return new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(date);
    }

    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

/**
 * 格式化日期（向后兼容 `(val, timeZone)`，同时支持 `(val, locale)` 与 `(val, timeZone, locale)`）
 */
export function formatDate(
  input: string | Date | null | undefined,
  timeZoneOrLocale?: string | Locale,
  localeArg?: Locale
): string {
  const { timeZone, locale } = resolveDateParams(timeZoneOrLocale, localeArg);
  const date = toValidDate(input);
  if (!date) return "--";

  try {
    if (locale === "en") {
      return new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "short",
        day: "2-digit",
      }).format(date);
    }

    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const year = parts.find((p) => p.type === "year")?.value ?? "";
    const month = parts.find((p) => p.type === "month")?.value ?? "";
    const day = parts.find((p) => p.type === "day")?.value ?? "";
    return `${year}-${month}-${day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** 计算账户注册至今的累计天数（最少按 1 天计） */
export function calculateJoinedDays(createdAt: string | Date): number {
  const date = toValidDate(createdAt);
  if (!date) return 1;
  const diffMs = Date.now() - date.getTime();
  return Math.max(1, Math.floor(diffMs / 86_400_000) + 1);
}

/** 截取用于概览展示的短 UUID 标识 */
export function formatShortId(id: string, length = 8): string {
  return id.replace(/-/g, "").slice(0, length).toUpperCase();
}

/** 生成用于几何头像展示的姓名首字母/汉字缩写 */
export function getInitials(displayName: string, fallbackEmail = ""): string {
  const trimmed = displayName.trim();
  if (!trimmed) {
    return (fallbackEmail.trim()[0] ?? "U").toUpperCase();
  }
  if (/[\u4e00-\u9fa5]/.test(trimmed)) {
    return trimmed.slice(0, 1);
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}
