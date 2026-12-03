"use client";

import * as React from "react";
import {
  PaginationBar as SharedPaginationBar,
  type PaginationBarProps as SharedPaginationBarProps,
} from "@account-system/shared/ui";
import { formatMessage } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";

export type PaginationBarProps = Omit<
  SharedPaginationBarProps,
  "labels" | "summary"
>;

/** 后台瑞士极简等宽分页工具栏（薄封装共享 PaginationBar 并应用双语与千分位格式化） */
export function PaginationBar({
  total,
  limit,
  offset,
  ...rest
}: PaginationBarProps) {
  const { locale, t } = useLocale();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + limit, total);

  const summary = formatMessage(t.common.pageSummary, {
    start: start.toLocaleString(numberLocale),
    end: end.toLocaleString(numberLocale),
    total: total.toLocaleString(numberLocale),
  });

  return (
    <SharedPaginationBar
      total={total}
      limit={limit}
      offset={offset}
      summary={summary}
      labels={{
        prevPage: t.common.prevPage,
        nextPage: t.common.nextPage,
      }}
      {...rest}
    />
  );
}
