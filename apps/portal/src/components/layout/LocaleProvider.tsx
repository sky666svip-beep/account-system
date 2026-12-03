"use client";

import * as React from "react";
import { PORTAL_BRAND } from "@/lib/config/portal";
import {
  getDictionary,
  resolveLocale,
  type Dictionary,
  type Locale,
} from "@/lib/i18n";

interface LocaleContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: Dictionary;
  brandName: string;
  brandTagline: string;
}

const LocaleContext = React.createContext<LocaleContextValue | null>(null);

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

function persistLocaleCookie(locale: Locale): void {
  if (typeof document === "undefined") return;
  const cookieName = encodeURIComponent(PORTAL_BRAND.localeCookieName);
  const secureFlag =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "; Secure"
      : "";
  document.cookie = `${cookieName}=${locale}; Max-Age=${ONE_YEAR_SECONDS}; Path=/; SameSite=Lax${secureFlag}`;
  document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
}

interface LocaleProviderProps {
  initialLocale: Locale;
  children: React.ReactNode;
}

/** 全局双语上下文（由服务端 layout 注入 initialLocale，保障零闪烁与零水合报错） */
export function LocaleProvider({
  initialLocale,
  children,
}: LocaleProviderProps) {
  const [locale, setLocaleState] = React.useState<Locale>(() =>
    resolveLocale(initialLocale)
  );

  const setLocale = React.useCallback((next: Locale) => {
    const resolved = resolveLocale(next);
    setLocaleState(resolved);
    persistLocaleCookie(resolved);
  }, []);

  const toggleLocale = React.useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === "zh" ? "en" : "zh";
      persistLocaleCookie(next);
      return next;
    });
  }, []);

  const value = React.useMemo<LocaleContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t: getDictionary(locale),
      brandName: locale === "en" ? PORTAL_BRAND.nameEn : PORTAL_BRAND.name,
      brandTagline:
        locale === "en" ? PORTAL_BRAND.taglineEn : PORTAL_BRAND.tagline,
    }),
    [locale, setLocale, toggleLocale]
  );

  return (
    <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
  );
}

/** 读取当前界面语言、双语词典与切换方法 */
export function useLocale(): LocaleContextValue {
  const ctx = React.useContext(LocaleContext);
  if (!ctx) {
    throw new Error("useLocale 必须在 LocaleProvider 内部使用");
  }
  return ctx;
}
