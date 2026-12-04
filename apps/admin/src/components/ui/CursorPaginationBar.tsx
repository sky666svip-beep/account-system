"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft } from "lucide-react";
import { Button } from "@account-system/shared/ui";
import { cn } from "@account-system/shared/utils";
import { formatMessage } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";

export interface CursorStackState {
  /** 当前页请求携带的游标（首页为 undefined） */
  readonly currentCursor: string | undefined;
  /** 当前页码（从 1 开始） */
  readonly pageNumber: number;
  /** 是否允许返回上一页 / 首页 */
  readonly canGoBack: boolean;
  /** 重置到首页并清空游标栈 */
  readonly goFirst: () => void;
  /** 退回上一页游标 */
  readonly goPrev: () => void;
  /** 携带服务端返回的 nextCursor 推进至下一页 */
  readonly goNext: (nextCursor: string | null | undefined) => void;
}

/** Keyset 游标栈状态管理 Hook（突破深分页 offset 上限，支持首页/上一页/下一页稳定翻页） */
export function useCursorStack(): CursorStackState {
  const [stack, setStack] = React.useState<readonly (string | undefined)[]>([
    undefined,
  ]);

  const currentCursor = stack[stack.length - 1];
  const pageNumber = stack.length;
  const canGoBack = stack.length > 1;

  const goFirst = React.useCallback(() => {
    setStack((prev) => (prev.length === 1 && prev[0] === undefined ? prev : [undefined]));
  }, []);

  const goPrev = React.useCallback(() => {
    setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, []);

  const goNext = React.useCallback((nextCursor: string | null | undefined) => {
    if (!nextCursor) return;
    setStack((prev) => [...prev, nextCursor]);
  }, []);

  return {
    currentCursor,
    pageNumber,
    canGoBack,
    goFirst,
    goPrev,
    goNext,
  };
}

export interface CursorPaginationBarProps {
  /** 当前总记录数 */
  total: number;
  /** 当前页实际渲染条数 */
  shownCount: number;
  /** 当前页码（从 1 开始） */
  pageNumber: number;
  /** 是否存在下一页 */
  hasMore: boolean;
  /** 下一页游标令牌 */
  nextCursor?: string | null;
  /** 回到首页回调 */
  onFirst: () => void;
  /** 上一页回调 */
  onPrev: () => void;
  /** 下一页回调 */
  onNext: () => void;
  /** 加载中禁用交互 */
  disabled?: boolean;
  className?: string;
}

/** 瑞士极简 Keyset 游标翻页工具栏（支持首页 / 上一页 / 下一页与等宽数字计数） */
export function CursorPaginationBar({
  total,
  shownCount,
  pageNumber,
  hasMore,
  nextCursor,
  onFirst,
  onPrev,
  onNext,
  disabled = false,
  className,
}: CursorPaginationBarProps) {
  const { locale, t } = useLocale();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";

  const canBack = pageNumber > 1 && !disabled;
  const canNext = Boolean(hasMore && nextCursor) && !disabled;

  const summary = formatMessage(t.common.cursorPageSummary, {
    page: pageNumber.toLocaleString(numberLocale),
    shown: shownCount.toLocaleString(numberLocale),
    total: total.toLocaleString(numberLocale),
  });

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-hairline px-5 py-3 text-xs text-ink-secondary",
        className
      )}
    >
      <p className="tabular-mono">{summary}</p>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canBack}
          onClick={onFirst}
        >
          <ChevronsLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.common.firstPage}</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canBack}
          onClick={onPrev}
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.common.prevPage}</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canNext}
          onClick={onNext}
        >
          <span>{t.common.nextPage}</span>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
