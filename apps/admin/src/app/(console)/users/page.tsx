"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Ban,
  LogOut,
  Plus,
  Power,
  RefreshCw,
  Search,
  Users as UsersIcon,
  X,
} from "lucide-react";
import type {
  AdminBatchRevokeSessionsResult,
  AdminBatchUserStatusResult,
  AdminUserListItem,
  AdminUserListResult,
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
  cn,
  formatDateTime,
  formatShortId,
  getInitials,
} from "@account-system/shared/utils";
import {
  AdminApiError,
  adminFetch,
  buildQueryString,
  isAbortError,
} from "@/lib/api-client";
import { formatMessage, getLocalizedApiError } from "@/lib/i18n";
import { canManageUsers } from "@/lib/rbac";
import { useAdminSession } from "@/components/layout/AdminSessionContext";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  CursorPaginationBar,
  useCursorStack,
} from "@/components/ui/CursorPaginationBar";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { AccountStatusBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";
import { CreateUserModal } from "@/components/users/CreateUserModal";

const PAGE_LIMIT = 20;

type StatusFilter = "all" | "active" | "disabled";
type SortByField = "createdAt" | "lastLoginAt" | "loginCount";
type SortOrder = "desc" | "asc";
type BulkActionType = "enable" | "disable" | "revoke";

/** 门户用户管理列表页（Keyset 游标分页 / 批量治理工具条 / 移动端卡片降级 / 快捷启停与代建） */
export default function UsersPage() {
  const { admin } = useAdminSession();
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const selectAllRef = React.useRef<HTMLInputElement | null>(null);
  const toast = useToast();
  const allowWrite = canManageUsers(admin?.role);

  const [searchInput, setSearchInput] = React.useState("");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const [sortBy, setSortBy] = React.useState<SortByField>("createdAt");
  const [sortOrder, setSortOrder] = React.useState<SortOrder>("desc");
  const cursor = useCursorStack();

  const [result, setResult] = React.useState<AdminUserListResult | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [invalidCursorError, setInvalidCursorError] = React.useState(false);

  // 多选批量治理状态
  const [selectedIds, setSelectedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [bulkAction, setBulkAction] = React.useState<BulkActionType | null>(
    null
  );
  const [isRunningBulk, setIsRunningBulk] = React.useState(false);

  // 单个操作弹窗状态
  const [createOpen, setCreateOpen] = React.useState(false);
  const [toggleTarget, setToggleTarget] =
    React.useState<AdminUserListItem | null>(null);
  const [isToggling, setIsToggling] = React.useState(false);

  const clearSelection = React.useCallback(() => {
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const loadUsers = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    setInvalidCursorError(false);
    try {
      const qs = buildQueryString({
        search: searchQuery,
        status: statusFilter,
        sortBy,
        sortOrder,
        limit: PAGE_LIMIT,
        cursor: cursor.currentCursor,
      });
      const data = await adminFetch<AdminUserListResult>(
        `/api/admin/users${qs}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setResult(data);
      clearSelection();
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
    statusFilter,
    sortBy,
    sortOrder,
    cursor.currentCursor,
    clearSelection,
  ]);

  React.useEffect(() => {
    void loadUsers();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadUsers]);

  const users = React.useMemo(() => result?.users ?? [], [result]);
  const allOnPageSelected =
    users.length > 0 && users.every((user) => selectedIds.has(user.id));
  const someOnPageSelected =
    !allOnPageSelected && users.some((user) => selectedIds.has(user.id));

  React.useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someOnPageSelected;
    }
  }, [someOnPageSelected]);

  const toggleSelectAllPage = () => {
    if (allOnPageSelected) {
      clearSelection();
      return;
    }
    setSelectedIds(new Set(users.map((user) => user.id)));
  };

  const toggleSelectUser = (userId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) {
        next.delete(userId);
      } else {
        next.add(userId);
      }
      return next;
    });
  };

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    clearSelection();
    cursor.goFirst();
    setSearchQuery(searchInput.trim());
  };

  const handleResetFilters = () => {
    clearSelection();
    setSearchInput("");
    setSearchQuery("");
    setStatusFilter("all");
    setSortBy("createdAt");
    setSortOrder("desc");
    cursor.goFirst();
  };

  const handleRetryLoad = () => {
    if (invalidCursorError && cursor.canGoBack) {
      cursor.goFirst();
      return;
    }
    void loadUsers();
  };

  const handleConfirmToggleStatus = async (reason?: string) => {
    if (!toggleTarget) return;
    const nextStatus =
      toggleTarget.status === "active" ? "disabled" : "active";
    setIsToggling(true);
    try {
      await adminFetch(`/api/admin/users/${toggleTarget.id}/status`, {
        method: "PATCH",
        body: { status: nextStatus, reason },
      });
      toast.success(t.users.toggleStatusSuccess);
      setToggleTarget(null);
      await loadUsers();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsToggling(false);
    }
  };

  const handleConfirmBulkAction = async (reason?: string) => {
    if (!bulkAction || selectedIds.size === 0 || isRunningBulk) return;
    const userIds = Array.from(selectedIds);
    setIsRunningBulk(true);
    try {
      if (bulkAction === "enable" || bulkAction === "disable") {
        const data = await adminFetch<AdminBatchUserStatusResult>(
          "/api/admin/users/batch-status",
          {
            method: "POST",
            body: {
              userIds,
              status: bulkAction === "enable" ? "active" : "disabled",
              reason,
            },
          }
        );
        toast.success(
          formatMessage(t.users.bulkStatusResultToast, {
            updated: data.updatedCount.toLocaleString(numberLocale),
            skipped: data.skippedCount.toLocaleString(numberLocale),
            failed: data.failures.length.toLocaleString(numberLocale),
          })
        );
      } else {
        const data = await adminFetch<AdminBatchRevokeSessionsResult>(
          "/api/admin/users/batch-revoke-sessions",
          {
            method: "POST",
            body: { userIds, reason },
          }
        );
        toast.success(
          formatMessage(t.users.bulkRevokeResultToast, {
            affected: data.affectedUserCount.toLocaleString(numberLocale),
            revoked: data.revokedSessionCount.toLocaleString(numberLocale),
            failed: data.failures.length.toLocaleString(numberLocale),
          })
        );
      }
      setBulkAction(null);
      clearSelection();
      await loadUsers();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsRunningBulk(false);
    }
  };

  const bulkDialogMeta = React.useMemo(() => {
    const count = selectedIds.size.toLocaleString(numberLocale);
    if (bulkAction === "enable") {
      return {
        title: t.users.bulkConfirmEnableTitle,
        description: formatMessage(t.users.bulkConfirmEnableDesc, { count }),
        variant: "accent" as const,
      };
    }
    if (bulkAction === "disable") {
      return {
        title: t.users.bulkConfirmDisableTitle,
        description: formatMessage(t.users.bulkConfirmDisableDesc, { count }),
        variant: "danger" as const,
      };
    }
    if (bulkAction === "revoke") {
      return {
        title: t.users.bulkConfirmRevokeTitle,
        description: formatMessage(t.users.bulkConfirmRevokeDesc, { count }),
        variant: "danger" as const,
      };
    }
    return null;
  }, [bulkAction, selectedIds.size, numberLocale, t]);

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.users.title}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">{t.users.subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadUsers()}
            isLoading={isLoading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.common.refresh}</span>
          </Button>
          {allowWrite ? (
            <Button
              type="button"
              variant="accent"
              size="sm"
              onClick={() => setCreateOpen(true)}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t.users.createUserButton}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* 检索与多维筛选栏 */}
      <Card>
        <CardContent className="p-4">
          <form
            onSubmit={handleSearchSubmit}
            className="grid grid-cols-1 gap-3 md:grid-cols-12"
          >
            <div className="relative md:col-span-5">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <Input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder={t.users.searchPlaceholder}
                aria-label={t.common.search}
                className="h-9 pl-9 text-xs"
              />
            </div>

            <div className="md:col-span-2">
              <Select
                value={statusFilter}
                aria-label={t.users.statusFilterLabel}
                onChange={(event) => {
                  clearSelection();
                  setStatusFilter(event.target.value as StatusFilter);
                  cursor.goFirst();
                }}
                className="h-9 text-xs"
              >
                <option value="all">{t.common.all}</option>
                <option value="active">{t.common.statusActive}</option>
                <option value="disabled">{t.common.statusDisabled}</option>
              </Select>
            </div>

            <div className="md:col-span-2">
              <Select
                value={sortBy}
                aria-label={t.users.sortByLabel}
                onChange={(event) => {
                  clearSelection();
                  setSortBy(event.target.value as SortByField);
                  cursor.goFirst();
                }}
                className="h-9 text-xs"
              >
                <option value="createdAt">{t.users.sortCreatedAt}</option>
                <option value="lastLoginAt">{t.users.sortLastLoginAt}</option>
                <option value="loginCount">{t.users.sortLoginCount}</option>
              </Select>
            </div>

            <div className="flex items-center gap-2 md:col-span-3">
              <Select
                value={sortOrder}
                aria-label={t.users.sortOrderLabel}
                onChange={(event) => {
                  clearSelection();
                  setSortOrder(event.target.value as SortOrder);
                  cursor.goFirst();
                }}
                className="h-9 text-xs"
              >
                <option value="desc">{t.users.orderDesc}</option>
                <option value="asc">{t.users.orderAsc}</option>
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
        </CardContent>
      </Card>

      {/* 瑞士极简批量治理工具条（仅写权限且已勾选 ≥1 名用户时呈现） */}
      {allowWrite && selectedIds.size > 0 ? (
        <div
          role="region"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent-border bg-accent-soft px-4 py-2.5"
        >
          <div className="flex items-center gap-2.5">
            <Badge variant="emerald" dot className="tabular-mono">
              {formatMessage(t.users.bulkSelectedCount, {
                count: selectedIds.size.toLocaleString(numberLocale),
              })}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setBulkAction("enable")}
              disabled={isRunningBulk}
              className="h-8 text-xs"
            >
              <Power className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{t.users.bulkEnableAction}</span>
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={() => setBulkAction("disable")}
              disabled={isRunningBulk}
              className="h-8 text-xs"
            >
              <Ban className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.users.bulkDisableAction}</span>
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={() => setBulkAction("revoke")}
              disabled={isRunningBulk}
              className="h-8 text-xs"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.users.bulkRevokeAction}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={clearSelection}
              disabled={isRunningBulk}
              className="h-8 text-xs"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.users.bulkClearSelection}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <ErrorBanner message={error} onRetry={handleRetryLoad} />
      ) : null}

      {/* 高密度桌面表格 + 移动端自动降级卡片 */}
      {!(error && !result && !isLoading) ? (
        <Card>
          {isLoading && !result ? (
            <div className="space-y-3 p-5" aria-hidden="true">
              {Array.from({ length: 6 }).map((_, index) => (
                <div
                  key={index}
                  className="h-12 animate-pulse rounded bg-surface-subtle"
                />
              ))}
            </div>
          ) : users.length === 0 ? (
            <EmptyState
              icon={UsersIcon}
              title={t.users.emptyTitle}
              description={t.users.emptyDesc}
              action={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleResetFilters}
                >
                  {t.common.reset}
                </Button>
              }
            />
          ) : (
            <>
              {/* 桌面端 1px 高密度数据表 */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                      {allowWrite ? (
                        <th className="w-10 py-3 pl-5 pr-2">
                          <input
                            ref={selectAllRef}
                            type="checkbox"
                            checked={allOnPageSelected}
                            onChange={toggleSelectAllPage}
                            aria-label={t.users.selectAllPage}
                            className="h-4 w-4 cursor-pointer rounded border-hairline-strong accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          />
                        </th>
                      ) : null}
                      <th className={allowWrite ? "px-3 py-3" : "px-5 py-3"}>
                        {t.users.colUser}
                      </th>
                      <th className="px-4 py-3">{t.users.colStatus}</th>
                      <th className="px-4 py-3 text-right">
                        {t.users.colSessions}
                      </th>
                      <th className="px-4 py-3 text-right">
                        {t.users.colLogins}
                      </th>
                      <th className="px-4 py-3">{t.users.colLastLogin}</th>
                      <th className="px-4 py-3">{t.users.colCreatedAt}</th>
                      <th className="px-5 py-3 text-right">
                        {t.common.actions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {users.map((user) => {
                      const isSelected = selectedIds.has(user.id);
                      return (
                        <tr
                          key={user.id}
                          className={cn(
                            "transition-colors hover:bg-surface-subtle/40",
                            isSelected && "bg-accent-soft/35"
                          )}
                        >
                          {allowWrite ? (
                            <td className="w-10 py-3 pl-5 pr-2 align-middle">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleSelectUser(user.id)}
                                aria-label={formatMessage(
                                  t.users.selectUserAria,
                                  { email: user.email }
                                )}
                                className="h-4 w-4 cursor-pointer rounded border-hairline-strong accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                              />
                            </td>
                          ) : null}
                          <td className={allowWrite ? "px-3 py-3" : "px-5 py-3"}>
                            <div className="flex min-w-0 items-center gap-2.5">
                              <div
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-hairline bg-canvas text-[11px] font-semibold text-ink tabular-mono"
                                aria-hidden="true"
                              >
                                {getInitials(user.displayName, user.email)}
                              </div>
                              <div className="min-w-0">
                                <Link
                                  href={`/users/${user.id}`}
                                  className="block truncate text-sm font-medium text-ink hover:text-accent-text hover:underline"
                                >
                                  {user.displayName}
                                </Link>
                                <p className="truncate text-[11px] text-ink-secondary">
                                  {user.email}
                                  <span className="ml-2 text-ink-secondary/70 tabular-mono">
                                    #{formatShortId(user.id)}
                                  </span>
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <AccountStatusBadge status={user.status} />
                          </td>
                          <td className="px-4 py-3 text-right font-medium text-ink tabular-mono">
                            {user.activeSessionCount.toLocaleString(
                              numberLocale
                            )}
                          </td>
                          <td className="px-4 py-3 text-right text-ink-secondary tabular-mono">
                            {user.loginCount.toLocaleString(numberLocale)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-ink-secondary tabular-mono">
                            {formatDateTime(
                              user.lastLoginAt,
                              clientTimeZone,
                              locale
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-ink-secondary tabular-mono">
                            {formatDateTime(
                              user.createdAt,
                              clientTimeZone,
                              locale
                            )}
                          </td>
                          <td className="whitespace-nowrap px-5 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {allowWrite ? (
                                <Button
                                  type="button"
                                  variant={
                                    user.status === "active"
                                      ? "danger"
                                      : "secondary"
                                  }
                                  size="sm"
                                  onClick={() => setToggleTarget(user)}
                                  className="h-7 px-2.5 text-xs"
                                >
                                  {user.status === "active"
                                    ? t.users.disableAction
                                    : t.users.enableAction}
                                </Button>
                              ) : null}
                              <Button
                                asChild
                                variant="secondary"
                                size="sm"
                                className="h-7 px-2.5 text-xs"
                              >
                                <Link href={`/users/${user.id}`}>
                                  <span>{t.users.viewDetail}</span>
                                  <ArrowRight
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                </Link>
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* 移动端卡片降级视图 */}
              <div className="divide-y divide-hairline md:hidden">
                {allowWrite ? (
                  <div className="flex items-center justify-between bg-surface-subtle/60 px-4 py-2.5 text-xs text-ink-secondary">
                    <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-ink">
                      <input
                        type="checkbox"
                        checked={allOnPageSelected}
                        onChange={toggleSelectAllPage}
                        className="h-4 w-4 cursor-pointer rounded border-hairline-strong accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      />
                      <span>{t.users.selectAllPage}</span>
                    </label>
                    <span className="tabular-mono">
                      {selectedIds.size.toLocaleString(numberLocale)} /{" "}
                      {users.length.toLocaleString(numberLocale)}
                    </span>
                  </div>
                ) : null}
                {users.map((user) => {
                  const isSelected = selectedIds.has(user.id);
                  return (
                    <div
                      key={user.id}
                      className={cn(
                        "space-y-3 p-4 transition-colors",
                        isSelected && "bg-accent-soft/35"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          {allowWrite ? (
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectUser(user.id)}
                              aria-label={formatMessage(
                                t.users.selectUserAria,
                                { email: user.email }
                              )}
                              className="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded border-hairline-strong accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            />
                          ) : null}
                          <div className="min-w-0">
                            <Link
                              href={`/users/${user.id}`}
                              className="block truncate text-sm font-semibold text-ink hover:text-accent-text"
                            >
                              {user.displayName}
                            </Link>
                            <p className="truncate text-xs text-ink-secondary">
                              {user.email}
                            </p>
                          </div>
                        </div>
                        <AccountStatusBadge status={user.status} />
                      </div>
                      <div className="grid grid-cols-2 gap-2 rounded-md border border-hairline bg-canvas px-3 py-2 text-xs">
                        <div>
                          <span className="text-ink-secondary">
                            {t.users.colSessions}:{" "}
                          </span>
                          <span className="font-medium text-ink tabular-mono">
                            {user.activeSessionCount.toLocaleString(
                              numberLocale
                            )}
                          </span>
                        </div>
                        <div>
                          <span className="text-ink-secondary">
                            {t.users.colLogins}:{" "}
                          </span>
                          <span className="font-medium text-ink tabular-mono">
                            {user.loginCount.toLocaleString(numberLocale)}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        {allowWrite ? (
                          <Button
                            type="button"
                            variant={
                              user.status === "active" ? "danger" : "secondary"
                            }
                            size="sm"
                            onClick={() => setToggleTarget(user)}
                          >
                            {user.status === "active"
                              ? t.users.disableAction
                              : t.users.enableAction}
                          </Button>
                        ) : null}
                        <Button asChild variant="secondary" size="sm">
                          <Link href={`/users/${user.id}`}>
                            {t.users.viewDetail}
                          </Link>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {result ? (
                <CursorPaginationBar
                  total={result.total}
                  shownCount={users.length}
                  pageNumber={cursor.pageNumber}
                  hasMore={result.hasMore}
                  nextCursor={result.nextCursor}
                  onFirst={() => {
                    clearSelection();
                    cursor.goFirst();
                  }}
                  onPrev={() => {
                    clearSelection();
                    cursor.goPrev();
                  }}
                  onNext={() => {
                    clearSelection();
                    cursor.goNext(result.nextCursor);
                  }}
                  disabled={isLoading}
                />
              ) : null}
            </>
          )}
        </Card>
      ) : null}

      {/* 新建门户用户弹窗 */}
      <CreateUserModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          clearSelection();
          if (cursor.canGoBack) {
            cursor.goFirst();
          } else {
            void loadUsers();
          }
        }}
      />

      {/* 单个快捷启停二次确认弹窗 */}
      <ConfirmDialog
        open={Boolean(toggleTarget)}
        onClose={() => setToggleTarget(null)}
        onConfirm={handleConfirmToggleStatus}
        isLoading={isToggling}
        withReasonInput
        confirmVariant={
          toggleTarget?.status === "active" ? "danger" : "accent"
        }
        title={
          toggleTarget?.status === "active"
            ? t.users.toggleStatusTitleDisable
            : t.users.toggleStatusTitleEnable
        }
        description={
          toggleTarget
            ? formatMessage(
                toggleTarget.status === "active"
                  ? t.users.toggleStatusDescDisable
                  : t.users.toggleStatusDescEnable,
                { email: toggleTarget.email }
              )
            : ""
        }
      />

      {/* 批量操作二次确认弹窗（附带可选操作备注输入） */}
      <ConfirmDialog
        open={Boolean(bulkAction && bulkDialogMeta)}
        onClose={() => setBulkAction(null)}
        onConfirm={handleConfirmBulkAction}
        isLoading={isRunningBulk}
        withReasonInput
        confirmVariant={bulkDialogMeta?.variant ?? "danger"}
        title={bulkDialogMeta?.title ?? ""}
        description={bulkDialogMeta?.description ?? ""}
      />
    </div>
  );
}
