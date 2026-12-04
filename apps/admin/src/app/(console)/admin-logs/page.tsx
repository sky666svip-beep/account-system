"use client";

import * as React from "react";
import Link from "next/link";
import {
  ClipboardList,
  Download,
  FileDown,
  RefreshCw,
  Search,
} from "lucide-react";
import type {
  AdminAuditAction,
  AdminAuditLogListResult,
  AdminAuditTargetType,
  AdminExportFormat,
} from "@account-system/shared/types";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  Select,
  useClientTimeZone,
} from "@account-system/shared/ui";
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_TARGET_TYPES,
} from "@account-system/shared/validations";
import { formatDateTime, formatShortId } from "@account-system/shared/utils";
import {
  AdminApiError,
  adminDownloadFile,
  adminFetch,
  buildQueryString,
  isAbortError,
} from "@/lib/api-client";
import {
  getLocalizedAdminActionLabel,
  getLocalizedAdminTargetLabel,
  getLocalizedApiError,
  getLocalizedAuditDetail,
  getLocalizedDeviceLabel,
} from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";
import {
  CursorPaginationBar,
  useCursorStack,
} from "@/components/ui/CursorPaginationBar";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { OutcomeBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";

const PAGE_LIMIT = 20;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type StatusFilter = "all" | "success" | "failure";

/** 后台管理员操作审计日志页（支持 Keyset 游标分页与 CSV/JSONL 流式导出） */
export default function AdminLogsPage() {
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const toast = useToast();
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const exportAbortRef = React.useRef<AbortController | null>(null);

  const [searchInput, setSearchInput] = React.useState("");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [actionFilter, setActionFilter] = React.useState<string>("");
  const [targetFilter, setTargetFilter] = React.useState<string>("");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const cursor = useCursorStack();

  const [result, setResult] = React.useState<AdminAuditLogListResult | null>(
    null
  );
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [invalidCursorError, setInvalidCursorError] = React.useState(false);
  const [exportingFormat, setExportingFormat] =
    React.useState<AdminExportFormat | null>(null);

  const loadLogs = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    setInvalidCursorError(false);
    try {
      const qs = buildQueryString({
        search: searchQuery,
        action: actionFilter || undefined,
        targetType: targetFilter || undefined,
        status: statusFilter,
        limit: PAGE_LIMIT,
        cursor: cursor.currentCursor,
      });
      const data = await adminFetch<AdminAuditLogListResult>(
        `/api/admin/admin-logs${qs}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setResult(data);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        if (err.code === "INVALID_CURSOR") {
          setInvalidCursorError(true);
        }
        setError(getLocalizedApiError(err.code, err.message, localeRef.current));
      } else {
        setError(dictRef.current.common.networkError);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, [
    searchQuery,
    actionFilter,
    targetFilter,
    statusFilter,
    cursor.currentCursor,
  ]);

  React.useEffect(() => {
    void loadLogs();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadLogs]);

  React.useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
    };
  }, []);

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    cursor.goFirst();
    setSearchQuery(searchInput.trim());
  };

  const handleReset = () => {
    setSearchInput("");
    setSearchQuery("");
    setActionFilter("");
    setTargetFilter("");
    setStatusFilter("all");
    cursor.goFirst();
  };

  const handleRetryLoad = () => {
    if (invalidCursorError && cursor.canGoBack) {
      cursor.goFirst();
      return;
    }
    void loadLogs();
  };

  const handleExport = async (format: AdminExportFormat) => {
    if (exportingFormat) return;
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setExportingFormat(format);
    try {
      const qs = buildQueryString({
        format,
        search: searchQuery,
        action: actionFilter || undefined,
        targetType: targetFilter || undefined,
        status: statusFilter,
      });
      await adminDownloadFile(`/api/admin/admin-logs/export${qs}`, {
        signal: controller.signal,
        fallbackFilename: `admin-audit-logs.${format}`,
      });
      if (controller.signal.aborted) return;
      toast.success(t.common.exportSuccessToast);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      if (exportAbortRef.current === controller) {
        setExportingFormat(null);
      }
    }
  };

  const logs = result?.logs ?? [];

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.adminLogs.title}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {t.adminLogs.subtitle}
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

      {/* 多维筛选条 + 流式导出区 */}
      <Card>
        <CardContent className="space-y-3 p-4">
          <form
            onSubmit={handleSearchSubmit}
            className="grid grid-cols-1 gap-3 md:grid-cols-12"
          >
            <div className="relative md:col-span-4">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <Input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder={t.adminLogs.searchPlaceholder}
                aria-label={t.common.search}
                className="h-9 pl-9 text-xs"
              />
            </div>

            <div className="md:col-span-3">
              <Select
                value={actionFilter}
                aria-label={t.adminLogs.actionLabel}
                onChange={(event) => {
                  setActionFilter(event.target.value);
                  cursor.goFirst();
                }}
                className="h-9 text-xs"
              >
                <option value="">
                  {t.adminLogs.actionLabel}: {t.common.all}
                </option>
                {ADMIN_AUDIT_ACTIONS.map((item: AdminAuditAction) => (
                  <option key={item} value={item}>
                    {getLocalizedAdminActionLabel(item, locale)}
                  </option>
                ))}
              </Select>
            </div>

            <div className="md:col-span-2">
              <Select
                value={targetFilter}
                aria-label={t.adminLogs.targetTypeLabel}
                onChange={(event) => {
                  setTargetFilter(event.target.value);
                  cursor.goFirst();
                }}
                className="h-9 text-xs"
              >
                <option value="">
                  {t.adminLogs.targetTypeLabel}: {t.common.all}
                </option>
                {ADMIN_AUDIT_TARGET_TYPES.map((item: AdminAuditTargetType) => (
                  <option key={item} value={item}>
                    {getLocalizedAdminTargetLabel(item, locale)}
                  </option>
                ))}
              </Select>
            </div>

            <div className="flex items-center gap-2 md:col-span-3">
              <Select
                value={statusFilter}
                aria-label={t.adminLogs.statusLabel}
                onChange={(event) => {
                  setStatusFilter(event.target.value as StatusFilter);
                  cursor.goFirst();
                }}
                className="h-9 text-xs"
              >
                <option value="all">{t.common.all}</option>
                <option value="success">{t.common.statusSuccess}</option>
                <option value="failure">{t.common.statusFailure}</option>
              </Select>

              <Button
                type="submit"
                variant="primary"
                size="sm"
                className="h-9 shrink-0"
              >
                {t.common.search}
              </Button>
            </div>
          </form>

          {/* CSV / JSONL 流式导出工具条（自动携带当前所有筛选条件） */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline pt-3">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={exportingFormat !== null}
              isLoading={exportingFormat === "csv"}
              loadingText={t.common.exporting}
              onClick={() => void handleExport("csv")}
              className="h-8 text-xs"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.common.exportCsv}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={exportingFormat !== null}
              isLoading={exportingFormat === "jsonl"}
              loadingText={t.common.exporting}
              onClick={() => void handleExport("jsonl")}
              className="h-8 text-xs"
            >
              <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.common.exportJsonl}</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      {error ? (
        <ErrorBanner message={error} onRetry={handleRetryLoad} />
      ) : null}

      {/* 操作日志列表 */}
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
              icon={ClipboardList}
              title={t.adminLogs.emptyTitle}
              description={t.adminLogs.emptyDesc}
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
                      <th className="px-5 py-3">{t.adminLogs.colTime}</th>
                      <th className="px-4 py-3">{t.adminLogs.colAdmin}</th>
                      <th className="px-4 py-3">{t.adminLogs.colAction}</th>
                      <th className="px-4 py-3">{t.adminLogs.colTarget}</th>
                      <th className="px-4 py-3">{t.adminLogs.colStatus}</th>
                      <th className="px-4 py-3">{t.adminLogs.colIpDevice}</th>
                      <th className="px-5 py-3">{t.adminLogs.colDetail}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {logs.map((item) => {
                      const linkableUser =
                        item.targetType === "user" &&
                        UUID_REGEX.test(item.targetId);
                      const linkableWebhook = item.targetType === "webhook";
                      const visibleDetail = getLocalizedAuditDetail(
                        item.detail,
                        locale
                      );
                      const actorName =
                        item.adminDisplayName || t.common.removedAdmin;
                      const actorSub =
                        item.adminEmail ||
                        (item.adminId
                          ? `#${formatShortId(item.adminId)}`
                          : "--");
                      return (
                        <tr
                          key={item.id}
                          className="transition-colors hover:bg-surface-subtle/40"
                        >
                          <td className="whitespace-nowrap px-5 py-3 text-ink-secondary tabular-mono">
                            {formatDateTime(
                              item.createdAt,
                              clientTimeZone,
                              locale
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-ink">{actorName}</p>
                            <p className="text-[11px] text-ink-secondary tabular-mono">
                              {actorSub}
                            </p>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-medium text-ink">
                            {getLocalizedAdminActionLabel(item.action, locale)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-col items-start gap-1">
                              <Badge variant="outline">
                                {getLocalizedAdminTargetLabel(
                                  item.targetType,
                                  locale
                                )}
                              </Badge>
                              {item.targetId ? (
                                linkableUser ? (
                                  <Link
                                    href={`/users/${item.targetId}`}
                                    className="text-[11px] text-accent-text tabular-mono hover:underline"
                                  >
                                    #{formatShortId(item.targetId)}
                                  </Link>
                                ) : linkableWebhook ? (
                                  <Link
                                    href="/webhooks"
                                    className="text-[11px] text-accent-text tabular-mono hover:underline"
                                  >
                                    {UUID_REGEX.test(item.targetId)
                                      ? `#${formatShortId(item.targetId)}`
                                      : item.targetId}
                                  </Link>
                                ) : (
                                  <span className="text-[11px] text-ink-secondary tabular-mono">
                                    {UUID_REGEX.test(item.targetId)
                                      ? `#${formatShortId(item.targetId)}`
                                      : item.targetId}
                                  </span>
                                )
                              ) : null}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <OutcomeBadge status={item.status} />
                          </td>
                          <td className="px-4 py-3">
                            <p className="text-ink tabular-mono">
                              {item.ipAddress}
                            </p>
                            <p className="text-[11px] text-ink-secondary">
                              {getLocalizedDeviceLabel(
                                item.deviceLabel,
                                locale
                              )}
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
                  const actorLabel =
                    item.adminEmail ||
                    item.adminDisplayName ||
                    t.common.removedAdmin;
                  return (
                    <div key={item.id} className="space-y-2 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-ink">
                          {getLocalizedAdminActionLabel(item.action, locale)}
                        </span>
                        <OutcomeBadge status={item.status} />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-ink">
                          {actorLabel}
                        </span>
                        <span className="text-ink-secondary tabular-mono">
                          {formatDateTime(
                            item.createdAt,
                            clientTimeZone,
                            locale
                          )}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                        <Badge variant="outline">
                          {getLocalizedAdminTargetLabel(
                            item.targetType,
                            locale
                          )}
                        </Badge>
                        <span className="tabular-mono">{item.ipAddress}</span>
                      </div>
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
                <CursorPaginationBar
                  total={result.total}
                  shownCount={logs.length}
                  pageNumber={cursor.pageNumber}
                  hasMore={result.hasMore}
                  nextCursor={result.nextCursor}
                  onFirst={cursor.goFirst}
                  onPrev={cursor.goPrev}
                  onNext={() => cursor.goNext(result.nextCursor)}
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
