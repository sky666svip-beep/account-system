"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ChevronDown,
  FileClock,
  RefreshCw,
} from "lucide-react";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedAuditCategoryLabel,
  getLocalizedAuditEventLabel,
  getLocalizedDeviceLabel,
} from "@/lib/i18n";
import type {
  ApiResponse,
  AuditEventCategory,
  AuditLogItem,
  AuditLogListResult,
} from "@account-system/shared/types";
import { AUDIT_EVENT_CATEGORIES } from "@account-system/shared/validations";
import { cn, formatDateTime } from "@account-system/shared/utils";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Badge } from "@account-system/shared/ui";
import { Button } from "@account-system/shared/ui";
import { Card, CardFooter } from "@account-system/shared/ui";
import { useToast } from "@/components/ui/Toast";

export interface AuditLogSummary {
  total: number;
  recentFailures: number;
  isLoaded: boolean;
}

interface SecurityAuditLogsPanelProps {
  timezone: string;
  refreshKey: number;
  onSummaryChange?: (summary: AuditLogSummary) => void;
}

const PAGE_LIMIT = 15;
const CJK_REGEX = /[\u4e00-\u9fa5]/;

/** 安全审计日志面板（双语 + 4 分类筛选 + 增量加载更多分页） */
export function SecurityAuditLogsPanel({
  timezone,
  refreshKey,
  onSummaryChange,
}: SecurityAuditLogsPanelProps) {
  const router = useRouter();
  const toast = useToast();
  const { locale, t } = useLocale();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";

  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const [category, setCategory] = React.useState<AuditEventCategory>("all");
  const [logs, setLogs] = React.useState<AuditLogItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [hasMore, setHasMore] = React.useState(false);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isLoadingMore, setIsLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const onSummaryChangeRef = React.useRef(onSummaryChange);
  onSummaryChangeRef.current = onSummaryChange;
  const abortControllerRef = React.useRef<AbortController | null>(null);

  const fetchLogs = React.useCallback(
    async (
      targetCategory: AuditEventCategory,
      cursor: string | null,
      fallbackOffset: number,
      append: boolean
    ) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      if (append) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
        setIsLoadingMore(false);
        setError(null);
      }

      try {
        const params = new URLSearchParams({
          category: targetCategory,
          limit: String(PAGE_LIMIT),
        });
        if (append && cursor) {
          params.set("cursor", cursor);
        } else {
          params.set("offset", String(fallbackOffset));
        }

        const response = await fetch(
          `/api/account/audit-logs?${params.toString()}`,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          }
        );

        if (controller.signal.aborted) return;

        if (response.status === 401) {
          router.replace("/login");
          router.refresh();
          return;
        }

        let payload: ApiResponse<AuditLogListResult> | null = null;
        try {
          payload = (await response.json()) as ApiResponse<AuditLogListResult>;
        } catch (parseErr) {
          if (parseErr instanceof Error && parseErr.name === "AbortError") {
            return;
          }
          payload = null;
        }

        if (controller.signal.aborted) return;

        if (!response.ok || !payload || !payload.ok) {
          const message =
            payload && !payload.ok
              ? getLocalizedApiError(
                  payload.error.code,
                  payload.error.message,
                  localeRef.current
                )
              : dictRef.current.security.loadAuditsError;
          if (append) {
            toast.error(message);
          } else {
            setError(message);
          }
          return;
        }

        const nextLogs = payload.data.logs;
        setLogs((prev) => (append ? [...prev, ...nextLogs] : nextLogs));
        setTotal(payload.data.total);
        setHasMore(payload.data.hasMore);
        setNextCursor(payload.data.nextCursor ?? null);

        if (targetCategory === "all" && !append) {
          const recentFailures = nextLogs.filter(
            (item) => item.status === "failure"
          ).length;
          onSummaryChangeRef.current?.({
            total: payload.data.total,
            recentFailures,
            isLoaded: true,
          });
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        const message = dictRef.current.common.networkError;
        if (append) {
          toast.error(message);
        } else {
          setError(message);
        }
      } finally {
        if (abortControllerRef.current === controller) {
          if (append) {
            setIsLoadingMore(false);
          } else {
            setIsLoading(false);
          }
        }
      }
    },
    [router, toast]
  );

  React.useEffect(() => {
    void fetchLogs(category, null, 0, false);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [category, refreshKey, fetchLogs]);

  const handleSelectCategory = (nextCategory: AuditEventCategory) => {
    if (nextCategory === category) return;
    setNextCursor(null);
    setCategory(nextCategory);
  };

  const handleRefresh = () => {
    setNextCursor(null);
    void fetchLogs(category, null, 0, false);
  };

  const handleLoadMore = () => {
    if (isLoading || isLoadingMore || !hasMore) return;
    void fetchLogs(category, nextCursor, logs.length, true);
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="space-y-3 lg:col-span-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {t.security.auditTitle}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
            {t.security.auditDesc}
          </p>
        </div>

        <div className="rounded-lg border border-hairline bg-surface p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.statRecentAuditsLabel}
            </span>
            <span className="font-medium text-ink tabular-mono">
              {total.toLocaleString(numberLocale)}{" "}
              {t.security.statRecentAuditsUnit}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.statSessionProtectionLabel}
            </span>
            <span className="font-medium text-accent-text">
              {t.security.statProtectionAlgo}
            </span>
          </div>
        </div>
      </div>

      <div className="lg:col-span-8">
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-hairline bg-canvas/50 px-5 py-3.5">
            <div
              role="tablist"
              aria-label={t.security.auditTitle}
              className="flex flex-wrap items-center gap-1.5"
            >
              {AUDIT_EVENT_CATEGORIES.map((item) => {
                const isSelected = category === item;
                return (
                  <button
                    key={item}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => handleSelectCategory(item)}
                    className={cn(
                      "cursor-pointer rounded-md border px-2.5 py-1.5 text-xs transition-colors duration-150 ease-out",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-canvas",
                      isSelected
                        ? "border-transparent bg-primary-bg font-medium text-primary-fg"
                        : "border-hairline bg-surface text-ink-secondary hover:border-hairline-strong hover:text-ink"
                    )}
                  >
                    {getLocalizedAuditCategoryLabel(item, locale)}
                  </button>
                );
              })}
            </div>

            <Button
              type="button"
              variant="secondary"
              size="icon"
              onClick={handleRefresh}
              disabled={isLoading || isLoadingMore}
              aria-label={t.common.retry}
              title={t.common.retry}
              className="h-8 w-8"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", isLoading && "animate-spin")}
                aria-hidden="true"
              />
            </Button>
          </div>

          {isLoading ? (
            <div className="divide-y divide-hairline" aria-hidden="true">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="space-y-2 flex-1">
                    <div className="flex items-center gap-2">
                      <div className="h-5 w-12 animate-pulse rounded-md bg-surface-subtle" />
                      <div className="h-4 w-32 animate-pulse rounded bg-surface-subtle" />
                    </div>
                    <div className="h-3.5 w-56 max-w-full animate-pulse rounded bg-surface-subtle" />
                  </div>
                  <div className="h-3.5 w-28 shrink-0 animate-pulse rounded bg-surface-subtle" />
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center gap-3 px-5 py-10 text-center">
              <div className="flex h-9 w-9 items-center justify-center rounded-md border border-danger-border bg-danger-soft text-danger-text">
                <AlertCircle className="h-4 w-4" aria-hidden="true" />
              </div>
              <p className="text-sm text-ink-secondary">{error}</p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleRefresh}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.common.retry}</span>
              </Button>
            </div>
          ) : logs.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-md border border-hairline bg-surface-subtle text-ink-secondary">
                <FileClock className="h-5 w-5" aria-hidden="true" />
              </div>
              <p className="mt-3 text-sm font-medium text-ink">
                {t.security.auditEmpty}
              </p>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-hairline">
                {logs.map((log) => {
                  const isSuccess = log.status === "success";
                  const label = getLocalizedAuditEventLabel(
                    log.eventType,
                    locale
                  );
                  const deviceLabel = getLocalizedDeviceLabel(
                    log.deviceLabel,
                    locale
                  );
                  // 英文模式下屏蔽服务端历史写入的中文 detail，杜绝界面混杂中英文
                  const visibleDetail =
                    log.detail &&
                    (locale === "zh" || !CJK_REGEX.test(log.detail))
                      ? log.detail
                      : null;

                  return (
                    <li
                      key={log.id}
                      className="flex flex-col gap-2 px-5 py-3.5 transition-colors duration-150 hover:bg-canvas/40 sm:flex-row sm:items-start sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={isSuccess ? "emerald" : "danger"}
                            dot
                            className="text-[11px]"
                          >
                            {isSuccess
                              ? t.security.statusSuccess
                              : t.security.statusFailure}
                          </Badge>
                          <span className="text-sm font-medium text-ink">
                            {label}
                          </span>
                        </div>

                        {visibleDetail ? (
                          <p className="text-xs leading-relaxed text-ink-secondary break-words">
                            {visibleDetail}
                          </p>
                        ) : null}

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-secondary tabular-mono">
                          <span>{deviceLabel}</span>
                          <span>
                            {t.security.sessionIpLabel} · {log.ipAddress}
                          </span>
                        </div>
                      </div>

                      <time
                        dateTime={log.createdAt}
                        className="shrink-0 text-xs text-ink-secondary tabular-mono sm:pt-0.5 sm:text-right"
                      >
                        {formatDateTime(log.createdAt, timezone, locale)}
                      </time>
                    </li>
                  );
                })}
              </ul>

              <CardFooter className="flex-wrap">
                <span className="text-xs text-ink-secondary tabular-mono">
                  {logs.length.toLocaleString(numberLocale)} /{" "}
                  {total.toLocaleString(numberLocale)}
                </span>

                {hasMore ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleLoadMore}
                    isLoading={isLoadingMore}
                    loadingText={t.security.loadingMore}
                    className="h-8 px-3"
                  >
                    <span>{t.security.loadMore}</span>
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                ) : (
                  <span className="text-xs text-ink-secondary">
                    {formatMessage(t.security.loadedAll, {
                      total: total.toLocaleString(numberLocale),
                    })}
                  </span>
                )}
              </CardFooter>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
