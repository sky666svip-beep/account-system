"use client";

import * as React from "react";
import { Languages } from "lucide-react";
import { useLocale } from "@/components/layout/LocaleProvider";
import { cn } from "@/lib/utils";

interface LanguageToggleProps {
  className?: string;
}

/** 瑞士极简中英文切换按钮（高度 36px 与 ThemeToggle 严格对齐，紧邻放置） */
export function LanguageToggle({ className }: LanguageToggleProps) {
  const { toggleLocale, t } = useLocale();

  return (
    <button
      type="button"
      onClick={toggleLocale}
      aria-label={t.common.languageToggleAria}
      title={t.common.languageToggleTitle}
      className={cn(
        "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 text-xs font-medium text-ink-secondary",
        "transition-colors duration-150 ease-out hover:border-hairline-strong hover:bg-surface-subtle hover:text-ink",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        className
      )}
    >
      <Languages className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="tabular-mono leading-none">
        {t.common.languageToggleShort}
      </span>
    </button>
  );
}
