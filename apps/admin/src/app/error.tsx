"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  LayoutDashboard,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Badge, Button } from "@account-system/shared/ui";
import { ADMIN_BRAND } from "@/lib/config/admin";
import { LanguageToggle } from "@/components/layout/LanguageToggle";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ThemeToggle } from "@/components/layout/ThemeToggle";

interface GlobalErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/** 管理后台全局客户端错误边界（仅暴露安全摘要，绝不泄露内部堆栈） */
export default function GlobalErrorPage({
  error,
  reset,
}: GlobalErrorPageProps) {
  const { t, brandName } = useLocale();

  return (
    <div className="bg-swiss-grid relative flex min-h-screen flex-col">
      <header className="flex h-16 w-full items-center justify-between gap-3 px-4 sm:px-8">
        <div className="flex min-w-0 items-center gap-2 text-xs text-ink-secondary tabular-mono">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger"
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
        <div className="w-full max-w-[460px]">
          <div
            role="alert"
            className="rounded-lg border border-hairline bg-surface p-6 sm:p-8"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-md border border-danger-border bg-danger-soft text-danger-text">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </div>
              <Badge variant="danger" dot className="tabular-mono">
                {t.errors.globalErrorBadge}
              </Badge>
            </div>

            <h1 className="mt-5 text-lg font-semibold tracking-tight text-ink">
              {t.errors.globalErrorTitle}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
              {t.errors.globalErrorDesc}
            </p>

            {error.digest ? (
              <div className="mt-4 flex items-center justify-between gap-2 rounded-md border border-hairline bg-canvas px-3.5 py-2.5 text-xs">
                <span className="text-ink-secondary">
                  {t.errors.errorDigestLabel}
                </span>
                <span className="font-medium text-ink tabular-mono break-all">
                  {error.digest}
                </span>
              </div>
            ) : null}

            <div className="mt-6 flex flex-col gap-2.5 border-t border-hairline pt-6 sm:flex-row">
              <Button
                type="button"
                variant="accent"
                size="md"
                onClick={reset}
                className="flex-1"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>{t.errors.reloadButton}</span>
              </Button>
              <Button asChild variant="secondary" size="md" className="flex-1">
                <Link href="/overview">
                  <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
                  <span>{t.common.backToOverview}</span>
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
              {brandName} · {t.auth.securityFooter}
            </span>
          </p>
        </div>
      </main>
    </div>
  );
}
