"use client";

import * as React from "react";
import type { SharedLocale } from "../types";
import { formatDate, formatDateTime, getDefaultTimeZone } from "../utils";

const emptySubscribe = () => () => {};

/**
 * 水合安全的客户端时区 Hook：
 * - SSR 与客户端首帧水合阶段固定返回 fallbackTimeZone（默认 "UTC"），避免 React 19 Hydration Text Mismatch
 * - 挂载后通过 useSyncExternalStore 自动切换为浏览器本地 IANA 时区
 */
export function useClientTimeZone(fallbackTimeZone = "UTC"): string {
  return React.useSyncExternalStore(
    emptySubscribe,
    () => getDefaultTimeZone() || fallbackTimeZone,
    () => fallbackTimeZone
  );
}

export interface LocalizedDateTimeProps
  extends Omit<React.TimeHTMLAttributes<HTMLTimeElement>, "children"> {
  /** 待格式化的 ISO 时间字符串或 Date 实例 */
  value: string | Date | null | undefined;
  /** 展示语言（默认 "zh"） */
  locale?: SharedLocale;
  /** 显式指定 IANA 时区；未传时使用水合安全的客户端本地时区 */
  timeZone?: string;
  /** 格式化模式：完整日期时间（datetime）或仅日期（date），默认 datetime */
  mode?: "datetime" | "date";
  /** 缺失或非法日期时的自定义占位文本 */
  emptyText?: string;
}

/** 水合安全的本地化时间展示组件（输出语义化 <time> 元素并附带 suppressHydrationWarning） */
export function LocalizedDateTime({
  value,
  locale = "zh",
  timeZone,
  mode = "datetime",
  emptyText,
  dateTime,
  ...rest
}: LocalizedDateTimeProps) {
  const clientTimeZone = useClientTimeZone();
  const effectiveTimeZone = timeZone?.trim() || clientTimeZone;

  const isoDateTime = React.useMemo(() => {
    if (!value) return undefined;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }, [value]);

  const formatted =
    !isoDateTime && emptyText !== undefined
      ? emptyText
      : mode === "date"
        ? formatDate(value, effectiveTimeZone, locale)
        : formatDateTime(value, effectiveTimeZone, locale);

  return (
    <time
      dateTime={dateTime ?? isoDateTime}
      suppressHydrationWarning
      {...rest}
    >
      {formatted}
    </time>
  );
}
