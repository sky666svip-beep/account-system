"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";
import { cn } from "../utils";

export interface ThemeToggleProps {
  className?: string;
  /** 深色模式下切换到浅色模式的无障碍与悬浮提示文案 */
  switchToLightLabel?: string;
  /** 浅色模式下切换到深色模式的无障碍与悬浮提示文案 */
  switchToDarkLabel?: string;
  /** 客户端水合完成前的默认无障碍文案 */
  ariaLabel?: string;
}

const emptySubscribe = () => () => {};

/** 明暗主题切换按钮（安全隔离水合阶段防图标闪烁，零 LocaleProvider 耦合） */
export function ThemeToggle({
  className,
  switchToLightLabel = "切换到浅色模式",
  switchToDarkLabel = "切换到深色模式",
  ariaLabel = "切换明暗主题",
}: ThemeToggleProps) {
  const { resolvedTheme, setTheme } = useTheme();
  const isMounted = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const isDark = isMounted && resolvedTheme === "dark";
  const nextLabel = isMounted
    ? isDark
      ? switchToLightLabel
      : switchToDarkLabel
    : ariaLabel;

  const handleToggle = () => {
    setTheme(isDark ? "light" : "dark");
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label={nextLabel}
      title={nextLabel}
      className={cn(
        "inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-hairline bg-surface text-ink-secondary",
        "transition-colors duration-150 ease-out hover:border-hairline-strong hover:bg-surface-subtle hover:text-ink",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        className
      )}
    >
      {isMounted ? (
        isDark ? (
          <Sun className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Moon className="h-4 w-4" aria-hidden="true" />
        )
      ) : (
        <span className="h-4 w-4" aria-hidden="true" />
      )}
    </button>
  );
}
