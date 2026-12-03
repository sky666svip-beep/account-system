"use client";

import * as React from "react";
import { Languages } from "lucide-react";
import { cn } from "../utils";

export interface LanguageToggleProps {
  /** 按钮短文案（如 "EN" 或 "中文"） */
  label: string;
  /** 点击切换语言回调 */
  onToggle: () => void;
  /** 无障碍标签（默认复用 title 或 label） */
  ariaLabel?: string;
  /** 鼠标悬浮提示文案 */
  title?: string;
  className?: string;
}

/** 瑞士极简中英文切换按钮（高度 36px 与 ThemeToggle 严格对齐，零 LocaleProvider 耦合） */
export function LanguageToggle({
  label,
  onToggle,
  ariaLabel,
  title,
  className,
}: LanguageToggleProps) {
  const effectiveAria = ariaLabel ?? title ?? label;

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={effectiveAria}
      title={title ?? effectiveAria}
      className={cn(
        "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 text-xs font-medium text-ink-secondary",
        "transition-colors duration-150 ease-out hover:border-hairline-strong hover:bg-surface-subtle hover:text-ink",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        className
      )}
    >
      <Languages className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="tabular-mono leading-none">{label}</span>
    </button>
  );
}
