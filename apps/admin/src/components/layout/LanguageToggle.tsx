"use client";

import * as React from "react";
import { LanguageToggle as SharedLanguageToggle } from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

interface LanguageToggleProps {
  className?: string;
}

/** 后台双语切换按钮（薄封装共享 LanguageToggle 并接入当前 LocaleProvider） */
export function LanguageToggle({ className }: LanguageToggleProps) {
  const { toggleLocale, t } = useLocale();
  return (
    <SharedLanguageToggle
      className={className}
      label={t.common.languageToggleShort}
      onToggle={toggleLocale}
      ariaLabel={t.common.languageToggleAria}
      title={t.common.languageToggleTitle}
    />
  );
}
