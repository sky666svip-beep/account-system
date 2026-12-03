"use client";

import Link from "next/link";
import { LayoutGrid, LogIn, ShieldCheck } from "lucide-react";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { BrandMark } from "@account-system/shared/ui";
import { Badge } from "@account-system/shared/ui";
import { Button } from "@account-system/shared/ui";
import { LanguageToggle } from "@/components/layout/LanguageToggle";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ThemeToggle } from "@/components/layout/ThemeToggle";

/** 瑞士极简 404 未找到页面（支持明暗双模式、即时中英文切换与白标配置） */
export default function NotFoundPage() {
  const { t, brandName } = useLocale();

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
        <div className="w-full max-w-[440px]">
          <div className="rounded-lg border border-hairline bg-surface p-6 sm:p-8">
            <div className="flex items-center justify-between gap-3">
              <BrandMark size={34} />
              <Badge variant="neutral" className="tabular-mono">
                {t.errors.notFoundBadge}
              </Badge>
            </div>

            <p className="mt-6 text-5xl font-semibold tracking-tight text-ink tabular-mono leading-none">
              404
            </p>
            <h1 className="mt-3 text-lg font-semibold tracking-tight text-ink">
              {t.errors.notFoundTitle}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
              {t.errors.notFoundDesc}
            </p>

            <div className="mt-6 flex flex-col gap-2.5 border-t border-hairline pt-6 sm:flex-row">
              <Button asChild variant="accent" size="md" className="flex-1">
                <Link href="/dashboard">
                  <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                  <span>{t.common.backToDashboard}</span>
                </Link>
              </Button>
              <Button asChild variant="secondary" size="md" className="flex-1">
                <Link href="/login">
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  <span>{t.common.goToLogin}</span>
                </Link>
              </Button>
            </div>
          </div>

          <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-ink-secondary">
            <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>
              {brandName} · {t.errors.notFoundHint}
            </span>
          </p>
        </div>
      </main>
    </div>
  );
}
