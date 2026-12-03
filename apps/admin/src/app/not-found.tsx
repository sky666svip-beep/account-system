"use client";

import Link from "next/link";
import { LayoutDashboard, LogIn, ShieldCheck } from "lucide-react";
import { Badge, Button } from "@account-system/shared/ui";
import { ADMIN_BRAND } from "@/lib/config/admin";
import { LanguageToggle } from "@/components/layout/LanguageToggle";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { AdminBrandMark } from "@/components/ui/AdminBrandMark";

/** 瑞士极简管理后台 404 未找到兜底页 */
export default function NotFoundPage() {
  const { t, brandName } = useLocale();

  return (
    <div className="bg-swiss-grid relative flex min-h-screen flex-col">
      <header className="flex h-16 w-full items-center justify-between gap-3 px-4 sm:px-8">
        <div className="flex min-w-0 items-center gap-2 text-xs text-ink-secondary tabular-mono">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
            aria-hidden="true"
          />
          <span className="truncate font-semibold text-ink">
            {ADMIN_BRAND.code}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <LanguageToggle />
          <ThemeToggle />
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-12 pt-4">
        <div className="w-full max-w-[440px]">
          <div className="rounded-lg border border-hairline bg-surface p-6 sm:p-8">
            <div className="flex items-center justify-between gap-3">
              <AdminBrandMark size={34} />
              <Badge variant="neutral" className="tabular-mono">
                {t.errors.notFoundBadge}
              </Badge>
            </div>

            <p className="mt-6 text-5xl font-semibold leading-none tracking-tight text-ink tabular-mono">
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
                <Link href="/overview">
                  <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
                  <span>{t.common.backToOverview}</span>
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
            <ShieldCheck
              className="h-3.5 w-3.5 text-accent"
              aria-hidden="true"
            />
            <span>
              {brandName} · {t.errors.notFoundHint}
            </span>
          </p>
        </div>
      </main>
    </div>
  );
}
