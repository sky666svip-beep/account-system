"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, LayoutDashboard, RefreshCw } from "lucide-react";
import { Badge, Button, Card } from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

interface ConsoleErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/** 控制台工作区局部错误边界（保留外层侧边栏与顶栏，支持一键局部重试） */
export default function ConsoleErrorPage({
  error,
  reset,
}: ConsoleErrorPageProps) {
  const { t } = useLocale();

  return (
    <div className="py-8">
      <Card role="alert" className="mx-auto max-w-xl p-6 sm:p-8">
        <div className="flex items-center justify-between gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-md border border-danger-border bg-danger-soft text-danger-text">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <Badge variant="danger" dot className="tabular-mono">
            {t.errors.consoleErrorBadge}
          </Badge>
        </div>

        <h1 className="mt-5 text-lg font-semibold tracking-tight text-ink">
          {t.errors.consoleErrorTitle}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
          {t.errors.consoleErrorDesc}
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
            className="sm:w-auto"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{t.errors.retryLoadButton}</span>
          </Button>
          <Button asChild variant="secondary" size="md" className="sm:w-auto">
            <Link href="/overview">
              <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
              <span>{t.common.backToOverview}</span>
            </Link>
          </Button>
        </div>
      </Card>
    </div>
  );
}
