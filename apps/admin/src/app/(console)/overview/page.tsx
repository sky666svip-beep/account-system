"use client";

import * as React from "react";
import Link from "next/link";
import {
  Activity,
  ArrowUpRight,
  ClipboardList,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  Users,
} from "lucide-react";
import type { AdminDashboardOverview } from "@account-system/shared/types";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  useClientTimeZone,
} from "@account-system/shared/ui";
import { cn, formatDateTime, formatShortId } from "@account-system/shared/utils";
import { AdminApiError, adminFetch, isAbortError } from "@/lib/api-client";
import {
  formatMessage,
  getLocalizedAdminActionLabel,
  getLocalizedApiError,
  getLocalizedAuditDetail,
  getLocalizedAuditEventLabel,
} from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";
import { RegistrationTrendChart } from "@/components/overview/RegistrationTrendChart";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { OutcomeBadge } from "@/components/ui/StatusBadge";

/** 运营概览页：4 列等宽 KPI + 14 日注册趋势 SVG + 近期安全告警 & 管理员操作速览 */
export default function OverviewPage() {
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const [data, setData] = React.useState<AdminDashboardOverview | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadOverview = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    try {
      const result = await adminFetch<AdminDashboardOverview>(
        "/api/admin/overview",
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setData(result);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        setError(getLocalizedApiError(err.code, err.message, localeRef.current));
      } else {
        setError(dictRef.current.common.networkError);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, []);

  React.useEffect(() => {
    void loadOverview();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadOverview]);

  const activeRatio =
    data && data.totalUsers > 0
      ? Math.round((data.activeUsers / data.totalUsers) * 100)
      : 0;

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.overview.title}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {t.overview.subtitle}
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void loadOverview()}
          isLoading={isLoading}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.common.refresh}</span>
        </Button>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadOverview()} />
      ) : null}

      {/* 4 列等宽 KPI 指标卡 */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {isLoading && !data ? (
          Array.from({ length: 4 }).map((_, index) => (
            <Card key={index} className="p-5">
              <div className="space-y-3" aria-hidden="true">
                <div className="h-3.5 w-24 animate-pulse rounded bg-surface-subtle" />
                <div className="h-8 w-20 animate-pulse rounded bg-surface-subtle" />
                <div className="h-3 w-32 animate-pulse rounded bg-surface-subtle" />
              </div>
            </Card>
          ))
        ) : data ? (
          <>
            {/* 1. 总用户数 + 7日/今日新增 */}
            <Card className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-ink-secondary">
                  {t.overview.kpiTotalUsers}
                </p>
                <Users
                  className="h-4 w-4 text-ink-secondary"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-3 text-3xl font-semibold tracking-tight text-ink tabular-mono">
                {data.totalUsers.toLocaleString(numberLocale)}
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs tabular-mono">
                <span className="font-medium text-accent-text">
                  {formatMessage(t.overview.kpiNewUsers7d, {
                    count: data.newUsersLast7Days.toLocaleString(numberLocale),
                  })}
                </span>
                <span className="text-ink-secondary">
                  {formatMessage(t.overview.kpiNewUsersToday, {
                    count: data.newUsersToday.toLocaleString(numberLocale),
                  })}
                </span>
              </div>
            </Card>

            {/* 2. 活跃/禁用分布 */}
            <Card className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-ink-secondary">
                  {t.overview.kpiActiveStatus}
                </p>
                <UserCheck
                  className="h-4 w-4 text-accent"
                  aria-hidden="true"
                />
              </div>
              <div className="mt-3 flex items-baseline gap-2 tabular-mono">
                <span className="text-3xl font-semibold tracking-tight text-ink">
                  {data.activeUsers.toLocaleString(numberLocale)}
                </span>
                <span className="text-sm text-ink-secondary">/</span>
                <span
                  className={cn(
                    "text-xl font-semibold",
                    data.disabledUsers > 0
                      ? "text-danger-text"
                      : "text-ink-secondary"
                  )}
                >
                  {data.disabledUsers.toLocaleString(numberLocale)}
                </span>
              </div>
              <div className="mt-2.5 space-y-1.5">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-300"
                    style={{ width: `${activeRatio}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-ink-secondary tabular-mono">
                  <span>
                    {t.overview.kpiActiveLabel} {activeRatio}%
                  </span>
                  <span>
                    {t.overview.kpiDisabledLabel}{" "}
                    {data.disabledUsers.toLocaleString(numberLocale)}
                  </span>
                </div>
              </div>
            </Card>

            {/* 3. 全站活跃会话 */}
            <Card className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-ink-secondary">
                  {t.overview.kpiActiveSessions}
                </p>
                <Activity
                  className="h-4 w-4 text-accent"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-3 text-3xl font-semibold tracking-tight text-ink tabular-mono">
                {data.activeSessionsCount.toLocaleString(numberLocale)}
              </p>
              <p className="mt-2.5 text-xs text-ink-secondary tabular-mono">
                {formatMessage(t.overview.kpiAdminsSummary, {
                  count: data.totalAdmins.toLocaleString(numberLocale),
                })}
              </p>
            </Card>

            {/* 4. 24h 登录失败告警 */}
            <Card
              className={cn(
                "p-5",
                data.failedLogins24h > 0 && "border-warning-border"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-ink-secondary">
                  {t.overview.kpiFailedLogins24h}
                </p>
                <ShieldAlert
                  className={cn(
                    "h-4 w-4",
                    data.failedLogins24h > 0
                      ? "text-warning-text"
                      : "text-ink-secondary"
                  )}
                  aria-hidden="true"
                />
              </div>
              <p
                className={cn(
                  "mt-3 text-3xl font-semibold tracking-tight tabular-mono",
                  data.failedLogins24h > 0 ? "text-warning-text" : "text-ink"
                )}
              >
                {data.failedLogins24h.toLocaleString(numberLocale)}
              </p>
              <p className="mt-2.5 text-xs text-ink-secondary">
                {t.overview.kpiFailedLoginsSub}
              </p>
            </Card>
          </>
        ) : null}
      </section>

      {!(error && !data && !isLoading) ? (
        <>
          {/* 近 14 日注册趋势柱状图 */}
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <div>
                <CardTitle>{t.overview.trendTitle}</CardTitle>
                <CardDescription>{t.overview.trendSubtitle}</CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              {isLoading && !data ? (
                <div
                  className="h-[210px] w-full animate-pulse rounded bg-surface-subtle"
                  aria-hidden="true"
                />
              ) : (
                <RegistrationTrendChart points={data?.registrationTrend ?? []} />
              )}
            </CardContent>
          </Card>

          {/* 近期安全告警流 + 近期管理员操作速览 */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            {/* 安全告警流 */}
            <Card className="flex flex-col">
              <CardHeader className="flex-row items-center justify-between gap-3">
                <div>
                  <CardTitle>{t.overview.alertsTitle}</CardTitle>
                  <CardDescription>{t.overview.alertsSubtitle}</CardDescription>
                </div>
                <Link
                  href="/audit-logs"
                  className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent-text hover:underline"
                >
                  <span>{t.overview.viewAllAuditLogs}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </CardHeader>
              <CardContent className="flex-1 p-0">
                {isLoading && !data ? (
                  <div className="space-y-3 p-5" aria-hidden="true">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-12 animate-pulse rounded bg-surface-subtle"
                      />
                    ))}
                  </div>
                ) : !data || data.recentSecurityAlerts.length === 0 ? (
                  <EmptyState
                    icon={ShieldAlert}
                    title={t.overview.alertsEmpty}
                    className="py-10"
                  />
                ) : (
                  <ul className="divide-y divide-hairline">
                    {data.recentSecurityAlerts.map((item) => {
                      const visibleDetail = getLocalizedAuditDetail(
                        item.detail,
                        locale
                      );
                      const userLabel =
                        item.userEmail ||
                        item.userDisplayName ||
                        `${t.common.deletedUser} (#${formatShortId(item.userId)})`;
                      return (
                        <li
                          key={item.id}
                          className="flex flex-col gap-1.5 px-5 py-3.5 transition-colors hover:bg-surface-subtle/40"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <OutcomeBadge status={item.status} />
                              <span className="truncate text-sm font-medium text-ink">
                                {getLocalizedAuditEventLabel(
                                  item.eventType,
                                  locale
                                )}
                              </span>
                            </div>
                            <span className="text-[11px] text-ink-secondary tabular-mono">
                              {formatDateTime(item.createdAt, clientTimeZone, locale)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
                            <Link
                              href={`/users/${item.userId}`}
                              className="truncate font-medium text-ink hover:text-accent-text hover:underline"
                            >
                              {userLabel}
                            </Link>
                            <span className="tabular-mono">{item.ipAddress}</span>
                          </div>
                          {visibleDetail ? (
                            <p className="truncate text-xs text-ink-secondary">
                              {visibleDetail}
                            </p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>

            {/* 近期管理员操作速览 */}
            <Card className="flex flex-col">
              <CardHeader className="flex-row items-center justify-between gap-3">
                <div>
                  <CardTitle>{t.overview.actionsTitle}</CardTitle>
                  <CardDescription>{t.overview.actionsSubtitle}</CardDescription>
                </div>
                <Link
                  href="/admin-logs"
                  className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent-text hover:underline"
                >
                  <span>{t.overview.viewAllAdminLogs}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </CardHeader>
              <CardContent className="flex-1 p-0">
                {isLoading && !data ? (
                  <div className="space-y-3 p-5" aria-hidden="true">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-12 animate-pulse rounded bg-surface-subtle"
                      />
                    ))}
                  </div>
                ) : !data || data.recentAdminActions.length === 0 ? (
                  <EmptyState
                    icon={ClipboardList}
                    title={t.overview.actionsEmpty}
                    className="py-10"
                  />
                ) : (
                  <ul className="divide-y divide-hairline">
                    {data.recentAdminActions.map((item) => {
                      const visibleDetail = getLocalizedAuditDetail(
                        item.detail,
                        locale
                      );
                      const actorName =
                        item.adminDisplayName || t.common.removedAdmin;
                      const actorLabel = item.adminEmail
                        ? `${actorName} (${item.adminEmail})`
                        : actorName;
                      return (
                        <li
                          key={item.id}
                          className="flex flex-col gap-1.5 px-5 py-3.5 transition-colors hover:bg-surface-subtle/40"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <OutcomeBadge status={item.status} />
                              <span className="truncate text-sm font-medium text-ink">
                                {getLocalizedAdminActionLabel(
                                  item.action,
                                  locale
                                )}
                              </span>
                            </div>
                            <span className="text-[11px] text-ink-secondary tabular-mono">
                              {formatDateTime(item.createdAt, clientTimeZone, locale)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
                            <span className="truncate font-medium text-ink">
                              {actorLabel}
                            </span>
                            <span className="tabular-mono">{item.ipAddress}</span>
                          </div>
                          {visibleDetail ? (
                            <p className="truncate text-xs text-ink-secondary">
                              {visibleDetail}
                            </p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
