import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { ZodError } from "zod";
import type { ProfileCompletenessInput, SharedLocale } from "../types";

const COMPLETENESS_WEIGHTS: ReadonlyArray<{
  key: keyof ProfileCompletenessInput;
  weight: number;
}> = [
  { key: "email", weight: 20 },
  { key: "displayName", weight: 25 },
  { key: "timezone", weight: 15 },
  { key: "bio", weight: 30 },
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

/**
 * 获取运行时默认时区（浏览器端取本地系统时区，SSR 服务端安全兜底 UTC）。
 * 注意：在 SSR / RSC 或首屏注水渲染中，请勿依赖无参自动探测，务必显式传入 timeZone
 * 或使用 `@account-system/shared/ui` 导出的 `useClientTimeZone()` / `<LocalizedDateTime />` 以防范水合失配。
 */
export function getDefaultTimeZone(): string {
  if (typeof window !== "undefined") {
    try {
      const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (browserTz && browserTz.trim()) {
        return browserTz;
      }
    } catch {
      // 忽略受限环境的 Intl 异常，兜底 UTC
    }
  }
  return "UTC";
}

function resolveDateParams(
  timeZoneOrLocale?: string | SharedLocale,
  localeArg?: SharedLocale
): { timeZone: string; locale: SharedLocale } {
  if (timeZoneOrLocale === "zh" || timeZoneOrLocale === "en") {
    return { timeZone: getDefaultTimeZone(), locale: timeZoneOrLocale };
  }
  return {
    timeZone: timeZoneOrLocale?.trim() || getDefaultTimeZone(),
    locale: localeArg ?? "zh",
  };
}

/**
 * 格式化日期时间（向后兼容 `(val, timeZone)`，同时支持 `(val, locale)` 与 `(val, timeZone, locale)`）。
 * 注意：SSR / 服务端预渲染调用时必须显式传入 `timeZone`（如 `"UTC"` 或用户偏好时区），
 * 或在客户端组件中配合 `useClientTimeZone()` / `<LocalizedDateTime />` 使用以避免时区水合失配。
 */
export function formatDateTime(
  input: string | Date | null | undefined,
  timeZoneOrLocale?: string | SharedLocale,
  localeArg?: SharedLocale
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
 * 格式化日期（向后兼容 `(val, timeZone)`，同时支持 `(val, locale)` 与 `(val, timeZone, locale)`）。
 * 注意：SSR / 服务端预渲染调用时必须显式传入 `timeZone`（如 `"UTC"` 或用户偏好时区），
 * 或在客户端组件中配合 `useClientTimeZone()` / `<LocalizedDateTime />` 使用以避免时区水合失配。
 */
export function formatDate(
  input: string | Date | null | undefined,
  timeZoneOrLocale?: string | SharedLocale,
  localeArg?: SharedLocale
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

/** 将 Zod 校验错误映射为前端可直接绑定的字段级错误字典 */
export function formatZodFieldErrors(error: ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const fieldName = issue.path.map(String).join(".") || "_root";
    if (!fieldErrors[fieldName]) {
      fieldErrors[fieldName] = issue.message;
    }
  }
  return fieldErrors;
}

/** 规范化语言标识符（默认回退为 zh，双端单源复用） */
export function resolveLocale(input?: string | null): SharedLocale {
  if (!input) return "zh";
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

export type AuthSyncEventType = "logout";

export interface AuthSyncMessage {
  type: AuthSyncEventType;
  timestamp: number;
}

export interface AuthSyncChannel {
  /** 隔离后的频道名称 */
  readonly channelName: string;
  /** 跨标签页广播认证状态事件（SSR 安全） */
  broadcast: (type: AuthSyncEventType) => void;
  /** 订阅同源其他标签页发出的认证状态事件，返回取消订阅清理函数（SSR 安全） */
  subscribe: (listener: (event: AuthSyncMessage) => void) => () => void;
}

function hashNamespaceFnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function buildAuthSyncChannelName(
  namespace: string,
  fallback = "app"
): string {
  const trimmed = namespace.trim();
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (slug) {
    return `${slug}:auth-sync`;
  }
  if (trimmed) {
    // 纯非 ASCII 品牌名（如纯中文代号）采用确定性哈希保底，避免同域多项目频道撞名
    return `${fallback}-${hashNamespaceFnv1a(trimmed)}:auth-sync`;
  }
  return `${fallback}:auth-sync`;
}

function isAuthSyncMessage(value: unknown): value is AuthSyncMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AuthSyncMessage>;
  return (
    candidate.type === "logout" && typeof candidate.timestamp === "number"
  );
}

/**
 * 创建按命名空间隔离的跨标签页认证事件同步频道
 * 优先使用 BroadcastChannel，受限上下文自动降级为 localStorage storage 事件；纯浏览器/SSR 安全
 */
export function createAuthSyncChannel(
  namespace: string,
  fallback = "app"
): AuthSyncChannel {
  const channelName = buildAuthSyncChannelName(namespace, fallback);

  const broadcast = (type: AuthSyncEventType): void => {
    if (typeof window === "undefined") return;

    const payload: AuthSyncMessage = { type, timestamp: Date.now() };

    if (typeof BroadcastChannel !== "undefined") {
      try {
        const channel = new BroadcastChannel(channelName);
        channel.postMessage(payload);
        channel.close();
        return;
      } catch {
        // 浏览器受限上下文降级至 storage 事件
      }
    }

    try {
      window.localStorage.setItem(channelName, JSON.stringify(payload));
      window.localStorage.removeItem(channelName);
    } catch {
      // 隐私模式或禁存储环境静默忽略
    }
  };

  const subscribe = (listener: (event: AuthSyncMessage) => void): (() => void) => {
    if (typeof window === "undefined") {
      return () => {};
    }

    if (typeof BroadcastChannel !== "undefined") {
      try {
        const channel = new BroadcastChannel(channelName);
        channel.onmessage = (event: MessageEvent<unknown>) => {
          if (isAuthSyncMessage(event.data)) {
            listener(event.data);
          }
        };
        return () => {
          channel.close();
        };
      } catch {
        // 降级至 storage 监听
      }
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== channelName || !event.newValue) return;
      try {
        const parsed: unknown = JSON.parse(event.newValue);
        if (isAuthSyncMessage(parsed)) {
          listener(parsed);
        }
      } catch {
        // 忽略损坏的存储内容
      }
    };

    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener("storage", handleStorage);
    };
  };

  return {
    channelName,
    broadcast,
    subscribe,
  };
}
