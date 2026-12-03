"use client";

import * as React from "react";
import { ThemeToggle as SharedThemeToggle } from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

interface ThemeToggleProps {
  className?: string;
}

/** 门户明暗主题切换按钮（薄封装共享 ThemeToggle 并注入当前语言无障碍文案） */
export function ThemeToggle({ className }: ThemeToggleProps) {
  const { t } = useLocale();
  return (
    <SharedThemeToggle
      className={className}
      switchToLightLabel={t.common.switchToLight}
      switchToDarkLabel={t.common.switchToDark}
      ariaLabel={t.common.themeToggleAria}
    />
  );
}
