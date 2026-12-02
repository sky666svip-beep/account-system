"use client";

import * as React from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { formatMessage } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";
import { useDashboardAccount } from "@/components/dashboard/DashboardAccountContext";
import {
  OverviewStatsCards,
  OverviewStatsSkeleton,
} from "@/components/dashboard/OverviewStatsCards";
import {
  ProfileEditForm,
  ProfileEditSkeleton,
} from "@/components/dashboard/ProfileEditForm";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

export default function DashboardPage() {
  const { t } = useLocale();
  const { account, isLoading, error, setAccount, refreshAccount } =
    useDashboardAccount();

  if (isLoading && !account) {
    return (
      <div className="space-y-8" aria-busy="true" aria-label={t.common.loading}>
        <div className="space-y-2">
          <div className="h-7 w-40 animate-pulse rounded bg-surface-subtle" />
          <div className="h-4 w-72 max-w-full animate-pulse rounded bg-surface-subtle" />
        </div>
        <OverviewStatsSkeleton />
        <div className="border-t border-hairline pt-8">
          <ProfileEditSkeleton />
        </div>
      </div>
    );
  }

  if (!account) {
    return (
      <Card className="mx-auto max-w-lg p-6 text-center">
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md border border-danger-border bg-danger-soft text-danger-text">
          <AlertCircle className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-base font-semibold tracking-tight text-ink">
          {t.dashboard.loadAccountError}
        </h1>
        <p className="mt-1.5 text-sm text-ink-secondary">
          {error ?? t.dashboard.loadAccountError}
        </p>
        <div className="mt-5 flex justify-center">
          <Button
            variant="primary"
            size="sm"
            onClick={() => void refreshAccount()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.common.retry}</span>
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            {t.dashboard.accountPageTitle}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {formatMessage(t.dashboard.welcomeBack, {
              name: account.displayName,
            })}{" "}
            · {t.dashboard.accountPageSubtitle}
          </p>
        </div>
        <p className="text-xs text-ink-secondary tabular-mono">
          {account.department || account.jobTitle
            ? [account.department, account.jobTitle].filter(Boolean).join(" · ")
            : account.email}
        </p>
      </div>

      <section
        id="overview"
        aria-label={t.dashboard.navOverview}
        className="scroll-mt-20 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold tracking-wider text-ink-secondary uppercase">
            {t.dashboard.navOverview}
          </h2>
        </div>
        <OverviewStatsCards account={account} />
      </section>

      <section
        id="profile"
        aria-label={t.dashboard.profileSectionTitle}
        className="scroll-mt-20 border-t border-hairline pt-8"
      >
        <ProfileEditForm account={account} onProfileUpdated={setAccount} />
      </section>
    </div>
  );
}
