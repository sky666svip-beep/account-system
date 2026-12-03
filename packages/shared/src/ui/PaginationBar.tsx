"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn, formatMessage } from "../utils";
import { Button } from "./Button";

export interface PaginationBarLabels {
  /** 摘要模板，支持 `{start}` / `{end}` / `{total}` 占位符 */
  summaryTemplate?: string;
  prevPage?: string;
  nextPage?: string;
}

export interface PaginationBarProps {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  onPageChange: (nextOffset: number) => void;
  disabled?: boolean;
  /** 可选自定义完整摘要文案（优先于 labels.summaryTemplate） */
  summary?: string;
  /** 可选多语言文案覆盖（零 LocaleProvider 耦合） */
  labels?: PaginationBarLabels;
  className?: string;
}

const DEFAULT_LABELS: Required<PaginationBarLabels> = {
  summaryTemplate: "第 {start}–{end} 条，共 {total} 条",
  prevPage: "上一页",
  nextPage: "下一页",
};

/** 瑞士极简等宽分页工具栏（零 LocaleProvider 耦合） */
export function PaginationBar({
  total,
  limit,
  offset,
  hasMore,
  onPageChange,
  disabled = false,
  summary,
  labels,
  className,
}: PaginationBarProps) {
  const merged = { ...DEFAULT_LABELS, ...labels };
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + limit, total);
  const canPrev = offset > 0 && !disabled;
  const canNext = hasMore && offset + limit < total && !disabled;

  const summaryText =
    summary ??
    formatMessage(merged.summaryTemplate, {
      start,
      end,
      total,
    });

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-hairline px-5 py-3 text-xs text-ink-secondary",
        className
      )}
    >
      <p className="tabular-mono">{summaryText}</p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canPrev}
          onClick={() => onPageChange(Math.max(0, offset - limit))}
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{merged.prevPage}</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canNext}
          onClick={() => onPageChange(offset + limit)}
        >
          <span>{merged.nextPage}</span>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
