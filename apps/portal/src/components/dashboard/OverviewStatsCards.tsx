"use client";

import * as React from "react";
import {
  Activity,
  CalendarClock,
  CheckCircle2,
  ShieldCheck,
} from "lucide-react";
import { formatMessage } from "@/lib/i18n";
import type { AccountProfile } from "@account-system/shared/types";
import {
  calculateJoinedDays,
  formatDate,
  formatDateTime,
  formatShortId,
} from "@account-system/shared/utils";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Badge, Card, useClientTimeZone } from "@account-system/shared/ui";

const emptySubscribe = () => () => {};

interface OverviewStatsCardsProps {
  account: AccountProfile;
}

/** 账户概览 4 列核心指标卡片组（双语 + 等宽数字对齐 + 1px 锐利边界 + 水合安全日期渲染） */
export function OverviewStatsCards({ account }: OverviewStatsCardsProps) {
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const isClient = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";

  const isActive = account.status === "active";
  const shortId = formatShortId(account.id);
  const completeness = Math.min(100, Math.max(0, account.profileCompleteness));
  const effectiveTimeZone = account.timezone?.trim() || clientTimeZone;
  const joinedDays = isClient ? calculateJoinedDays(account.createdAt) : null;
  const createdDate = formatDate(account.createdAt, effectiveTimeZone, locale);
  const lastLoginDisplay = formatDateTime(
    account.lastLoginAt,
    effectiveTimeZone,
    locale
  );

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {/* 1. 账户状态 */}
      <Card className="flex min-h-[132px] flex-col justify-between p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-secondary">
            {t.dashboard.statStatusLabel}
          </span>
          <ShieldCheck className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
        </div>

        <div className="mt-3 flex items-center gap-2">
          <Badge variant={isActive ? "emerald" : "danger"} dot className="px-2.5 py-1 text-xs">
            {isActive
              ? t.dashboard.statStatusActive
              : t.dashboard.statStatusDisabled}
          </Badge>
          <span className="text-[11px] font-medium text-ink-secondary tabular-mono uppercase">
            {account.status}
          </span>
        </div>

        <p
          className="mt-3 truncate text-xs text-ink-secondary tabular-mono"
          title={`${t.dashboard.statUidPrefix}: ${account.id}`}
        >
          {t.dashboard.statUidPrefix} · {shortId}
        </p>
      </Card>

      {/* 2. 资料完整度 */}
      <Card className="flex min-h-[132px] flex-col justify-between p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-secondary">
            {t.dashboard.statCompletenessLabel}
          </span>
          <CheckCircle2 className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
        </div>

        <div className="mt-3 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tracking-tight text-ink tabular-mono">
            {completeness}%
          </span>
          <span className="truncate text-xs text-ink-secondary">
            {completeness >= 90
              ? t.dashboard.statCompletenessComplete
              : t.dashboard.statCompletenessHint}
          </span>
        </div>

        <div className="mt-3">
          <div
            role="progressbar"
            aria-label={t.dashboard.statCompletenessLabel}
            aria-valuenow={completeness}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1 w-full overflow-hidden rounded-full bg-surface-subtle"
          >
            <div
              className="h-full rounded-full bg-accent transition-all duration-300 ease-out"
              style={{ width: `${completeness}%` }}
            />
          </div>
        </div>
      </Card>

      {/* 3. 累计登录活跃度 */}
      <Card className="flex min-h-[132px] flex-col justify-between p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-secondary">
            {t.dashboard.statLoginsLabel}
          </span>
          <Activity className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
        </div>

        <div className="mt-3 flex items-baseline gap-1.5">
          <span className="text-2xl font-semibold tracking-tight text-ink tabular-mono">
            {account.loginCount.toLocaleString(numberLocale)}
          </span>
          <span className="text-xs text-ink-secondary">
            {t.dashboard.statLoginsUnit}
          </span>
        </div>

        <p
          className="mt-3 truncate text-xs text-ink-secondary tabular-mono"
          title={`${t.dashboard.statLastLoginPrefix}: ${lastLoginDisplay}`}
        >
          {t.dashboard.statLastLoginPrefix} · {lastLoginDisplay}
        </p>
      </Card>

      {/* 4. 加入时长 / 时区 */}
      <Card className="flex min-h-[132px] flex-col justify-between p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-secondary">
            {t.dashboard.statJoinedLabel}
          </span>
          <CalendarClock className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
        </div>

        <div className="mt-3 flex items-baseline gap-1.5">
          <span className="text-2xl font-semibold tracking-tight text-ink tabular-mono">
            {joinedDays !== null
              ? formatMessage(t.dashboard.statJoinedDays, {
                  days: joinedDays.toLocaleString(numberLocale),
                })
              : "--"}
          </span>
        </div>

        <p
          className="mt-3 truncate text-xs text-ink-secondary tabular-mono"
          title={`${t.dashboard.statJoinedDatePrefix} ${createdDate} · ${t.dashboard.statTimezonePrefix} ${account.timezone}`}
        >
          {createdDate} · {account.timezone}
        </p>
      </Card>
    </div>
  );
}

/** 瑞士极简指标卡片骨架屏 */
export function OverviewStatsSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-hidden="true">
      {[0, 1, 2, 3].map((idx) => (
        <Card key={idx} className="flex min-h-[132px] flex-col justify-between p-5">
          <div className="flex items-center justify-between">
            <div className="h-3.5 w-16 animate-pulse rounded bg-surface-subtle" />
            <div className="h-4 w-4 animate-pulse rounded bg-surface-subtle" />
          </div>
          <div className="mt-3 h-7 w-24 animate-pulse rounded bg-surface-subtle" />
          <div className="mt-3 h-3 w-36 animate-pulse rounded bg-surface-subtle" />
        </Card>
      ))}
    </div>
  );
}
