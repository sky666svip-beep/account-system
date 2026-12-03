"use client";

import * as React from "react";
import { ThemeProvider as NextThemesProvider } from "next-themes";

export interface ThemeProviderProps {
  children: React.ReactNode;
  /** 默认主题模式（默认跟随系统） */
  defaultTheme?: "system" | "light" | "dark";
  /** 可选自定义 localStorage 主题存储键名（多项目同域按需隔离） */
  storageKey?: string;
}

/** 明暗主题提供器（通过 html.dark 类名驱动 CSS 变量切换，零闪烁） */
export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey,
}: ThemeProviderProps) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme={defaultTheme}
      enableSystem
      disableTransitionOnChange
      storageKey={storageKey}
    >
      {children}
    </NextThemesProvider>
  );
}
