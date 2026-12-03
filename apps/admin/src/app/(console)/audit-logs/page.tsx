"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { RefreshCw, Search, ShieldAlert, X } from "lucide-react";
import type {
  AdminGlobalSecurityLogListResult,
  AuditEventCategory,
} from "@account-system/shared/types";
import {
  Button,
  Card,
  CardContent,
  Input,
  Select,
  useClientTimeZone,
} from "@account-system/shared/ui";
import { AUDIT_EVENT_CATEGORIES } from "@account-system/shared/validations";
import { formatDateTime, formatShortId } from "@account-system/shared/utils";
import {
  AdminApiError,
  adminFetch,
  buildQueryString,
  isAbortError,
} from "@/lib/api-client";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedAuditCategoryLabel,
  getLocalizedAuditDetail,
  getLocalizedAuditEventLabel,
  getLocalizedDeviceLabel,
} from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { PaginationBar } from "@/components/ui/PaginationBar";
import { OutcomeBadge } from "@/components/ui/StatusBadge";

const PAGE_LIMIT = 20;

type StatusFilter = "all" | "success" | "failure";

function AuditLogsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const userIdFilter = searchParams.get("userId")?.trim() || undefined;

  const [searchInput, setSearchInput] = React.useState("");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [category, setCategory] = React.useState<AuditEventCategory>("all");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const [offset, setOffset] = React.useState(0);

  const [result, setResult] =
    React.useState<AdminGlobalSecurityLogListResult | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadLogs = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    try {
      const qs = buildQueryString({
        search: searchQuery,
        userId: userIdFilter,
        category,
        status: statusFilter,
        limit: PAGE_LIMIT,
        offset,
      });
      const data = await adminFetch<AdminGlobalSecurityLogListResult>(
        `/api/admin/audit-logs${qs}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setResult(data);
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
  }, [searchQuery, userIdFilter, category, statusFilter, offset]);

  React.useEffect(() => {
    void loadLogs();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadLogs]);

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setOffset(0);
    setSearchQuery(searchInput.trim());
  };

  const handleReset = () => {
    setSearchInput("");
    setSearchQuery("");
    setCategory("all");
    setStatusFilter("all");
    setOffset(0);
    if (userIdFilter) {
      router.replace("/audit-logs");
    }
  };

  const logs = result?.logs ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.auditLogs.title}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {t.auditLogs.subtitle}
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void loadLogs()}
          isLoading={isLoading}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.common.refresh}</span>
        </Button>
      </div>

      {userIdFilter ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent-border bg-accent-soft px-4 py-2.5 text-xs text-accent-text">
          <span className="tabular-mono">
            {formatMessage(t.auditLogs.userFilterBanner, {
              userId: userIdFilter,
            })}
          </span>
          <button
            type="button"
            onClick={() => {
              setOffset(0);
              router.replace("/audit-logs");
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.auditLogs.clearUserFilter}</span>
          </button>
        </div>
      ) : null}

      {/* 筛选栏 */}
      <Card>
        <CardContent className="p-4">
          <form
            onSubmit={handleSearchSubmit}
            className="grid grid-cols-1 gap-3 md:grid-cols-12"
          >
            <div className="relative md:col-span-6">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <Input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder={t.auditLogs.searchPlaceholder}
                aria-label={t.common.search}
                className="h-9 pl-9 text-xs"
              />
            </div>

            <div className="md:col-span-2">
              <Select
                value={category}
                aria-label={t.auditLogs.categoryLabel}
                onChange={(event) => {
                  setCategory(event.target.value as AuditEventCategory);
                  setOffset(0);
                }}
                className="h-9 text-xs"
              >
                {AUDIT_EVENT_CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {getLocalizedAuditCategoryLabel(item, locale)}
                  </option>
                ))}
              </Select>
            </div>

            <div className="md:col-span-2">
              <Select
                value={statusFilter}
                aria-label={t.auditLogs.statusLabel}
                onChange={(event) => {
                  setStatusFilter(event.target.value as StatusFilter);
                  setOffset(0);
                }}
                className="h-9 text-xs"
              >
                <option value="all">{t.common.all}</option>
                <option value="success">{t.common.statusSuccess}</option>
                <option value="failure">{t.common.statusFailure}</option>
              </Select>
            </div>

            <div className="md:col-span-2">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                className="h-9 w-full"
              >
                {t.common.search}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadLogs()} />
      ) : null}

      {/* 全站安全审计表格 + 移动端降级 */}
      {!(error && !result && !isLoading) ? (
      <Card>
        {isLoading && !result ? (
          <div className="space-y-3 p-5" aria-hidden="true">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded bg-surface-subtle"
              />
            ))}
          </div>
        ) : logs.length === 0 ? (
          <EmptyState
            icon={ShieldAlert}
            title={t.auditLogs.emptyTitle}
            description={t.auditLogs.emptyDesc}
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleReset}
              >
                {t.common.reset}
              </Button>
            }
          />
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                    <th className="px-5 py-3">{t.auditLogs.colTime}</th>
                    <th className="px-4 py-3">{t.auditLogs.colUser}</th>
                    <th className="px-4 py-3">{t.auditLogs.colEvent}</th>
                    <th className="px-4 py-3">{t.auditLogs.colStatus}</th>
                    <th className="px-4 py-3">{t.auditLogs.colIpDevice}</th>
                    <th className="px-5 py-3">{t.auditLogs.colDetail}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {logs.map((item) => {
                    const visibleDetail = getLocalizedAuditDetail(
                      item.detail,
                      locale
                    );
                    const userName =
                      item.userDisplayName || t.common.deletedUser;
                    return (
                      <tr
                        key={item.id}
                        className="transition-colors hover:bg-surface-subtle/40"
                      >
                        <td className="px-5 py-3 text-ink-secondary tabular-mono whitespace-nowrap">
                          {formatDateTime(item.createdAt, clientTimeZone, locale)}
                        </td>
                        <td className="px-4 py-3">
                          <Link
                            href={`/users/${item.userId}`}
                            className="block font-medium text-ink hover:text-accent-text hover:underline"
                          >
                            {userName}
                          </Link>
                          <span className="text-[11px] text-ink-secondary tabular-mono">
                            {item.userEmail || `#${formatShortId(item.userId)}`}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-medium text-ink whitespace-nowrap">
                          {getLocalizedAuditEventLabel(item.eventType, locale)}
                        </td>
                        <td className="px-4 py-3">
                          <OutcomeBadge status={item.status} />
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-ink tabular-mono">
                            {item.ipAddress}
                          </p>
                          <p className="text-[11px] text-ink-secondary">
                            {getLocalizedDeviceLabel(item.deviceLabel, locale)}
                          </p>
                        </td>
                        <td className="max-w-xs px-5 py-3 text-ink-secondary">
                          <span className="line-clamp-2">
                            {visibleDetail ?? "--"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="divide-y divide-hairline md:hidden">
              {logs.map((item) => {
                const visibleDetail = getLocalizedAuditDetail(
                  item.detail,
                  locale
                );
                const mobileUserLabel =
                  item.userEmail ||
                  item.userDisplayName ||
                  `${t.common.deletedUser} (#${formatShortId(item.userId)})`;
                return (
                  <div key={item.id} className="space-y-2 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-ink">
                        {getLocalizedAuditEventLabel(item.eventType, locale)}
                      </span>
                      <OutcomeBadge status={item.status} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <Link
                        href={`/users/${item.userId}`}
                        className="font-medium text-accent-text hover:underline"
                      >
                        {mobileUserLabel}
                      </Link>
                      <span className="text-ink-secondary tabular-mono">
                        {formatDateTime(item.createdAt, clientTimeZone, locale)}
                      </span>
                    </div>
                    <p className="text-xs text-ink-secondary tabular-mono">
                      {item.ipAddress} ·{" "}
                      {getLocalizedDeviceLabel(item.deviceLabel, locale)}
                    </p>
                    {visibleDetail ? (
                      <p className="text-xs text-ink-secondary">
                        {visibleDetail}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {result ? (
              <PaginationBar
                total={result.total}
                limit={result.limit}
                offset={result.offset}
                hasMore={result.hasMore}
                onPageChange={setOffset}
                disabled={isLoading}
              />
            ) : null}
          </>
        )}
      </Card>
      ) : null}
    </div>
  );
}

/** 全站门户安全审计日志页 */
export default function AuditLogsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="h-64 animate-pulse rounded-lg border border-hairline bg-surface" />
      }
    >
      <AuditLogsContent />
    </React.Suspense>
  );
}
