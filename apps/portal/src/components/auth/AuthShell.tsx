"use client";

import * as React from "react";
import { ShieldCheck } from "lucide-react";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { BrandMark } from "@account-system/shared/ui";
import { LanguageToggle } from "@/components/layout/LanguageToggle";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { cn } from "@account-system/shared/utils";

interface AuthShellProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footerNote?: string;
  maxWidthClass?: string;
}

/** 瑞士极简认证页面统一外壳（坐标网格背景 + 右上角语言与主题切换 + 居中卡片） */
export function AuthShell({
  title,
  subtitle,
  children,
  footerNote,
  maxWidthClass = "max-w-[440px]",
}: AuthShellProps) {
  const { t } = useLocale();
  const resolvedFooter = footerNote ?? t.security.statProtectionAlgo;

  return (
    <div className="bg-swiss-grid relative flex min-h-screen flex-col">
      <header className="flex h-16 w-full items-center justify-between gap-3 px-4 sm:px-8">
        <div className="flex items-center gap-2 text-xs text-ink-secondary tabular-mono min-w-0">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
          <span className="truncate">{PORTAL_BRAND.code}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <LanguageToggle />
          <ThemeToggle />
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-12 pt-4">
        <div className={cn("w-full", maxWidthClass)}>
          <div className="rounded-lg border border-hairline bg-surface p-6 sm:p-8">
            <div className="flex flex-col items-start">
              <BrandMark size={36} />
              <h1 className="mt-5 text-xl font-semibold tracking-tight text-ink">
                {title}
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                {subtitle}
              </p>
            </div>
            {children}
          </div>

          <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-ink-secondary">
            <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{resolvedFooter}</span>
          </p>
        </div>
      </main>
    </div>
  );
}
