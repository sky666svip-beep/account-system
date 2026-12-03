"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Plus,
  RefreshCw,
  Search,
  Users as UsersIcon,
} from "lucide-react";
import type {
  AdminUserListItem,
  AdminUserListResult,
} from "@account-system/shared/types";
import {
  Button,
  Card,
  CardContent,
  Input,
  Select,
  useClientTimeZone,
} from "@account-system/shared/ui";
import {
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
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { PaginationBar } from "@/components/ui/PaginationBar";
import { AccountStatusBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";
import { CreateUserModal } from "@/components/users/CreateUserModal";

const PAGE_LIMIT = 20;

type StatusFilter = "all" | "active" | "disabled";
type SortByField = "createdAt" | "lastLoginAt" | "loginCount";
type SortOrder = "desc" | "asc";

/** 门户用户管理列表页（搜索/筛选/排序/分页/高密度表格/移动端卡片降级/快捷启停与代建用户） */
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
  const toast = useToast();
  const allowWrite = canManageUsers(admin?.role);

  const [searchInput, setSearchInput] = React.useState("");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const [sortBy, setSortBy] = React.useState<SortByField>("createdAt");
  const [sortOrder, setSortOrder] = React.useState<SortOrder>("desc");
  const [offset, setOffset] = React.useState(0);

  const [result, setResult] = React.useState<AdminUserListResult | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [toggleTarget, setToggleTarget] =
    React.useState<AdminUserListItem | null>(null);
  const [isToggling, setIsToggling] = React.useState(false);

  const loadUsers = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    try {
      const qs = buildQueryString({
        search: searchQuery,
        status: statusFilter,
        sortBy,
        sortOrder,
        limit: PAGE_LIMIT,
        offset,
      });
      const data = await adminFetch<AdminUserListResult>(
        `/api/admin/users${qs}`,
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
  }, [searchQuery, statusFilter, sortBy, sortOrder, offset]);

  React.useEffect(() => {
    void loadUsers();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadUsers]);

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setOffset(0);
    setSearchQuery(searchInput.trim());
  };

  const handleResetFilters = () => {
    setSearchInput("");
    setSearchQuery("");
    setStatusFilter("all");
    setSortBy("createdAt");
    setSortOrder("desc");
    setOffset(0);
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

  const users = result?.users ?? [];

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
                  setStatusFilter(event.target.value as StatusFilter);
                  setOffset(0);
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
                  setSortBy(event.target.value as SortByField);
                  setOffset(0);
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
                  setSortOrder(event.target.value as SortOrder);
                  setOffset(0);
                }}
                className="h-9 text-xs"
              >
                <option value="desc">{t.users.orderDesc}</option>
                <option value="asc">{t.users.orderAsc}</option>
              </Select>

              <Button type="submit" variant="primary" size="sm" className="h-9 shrink-0">
                {t.common.search}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadUsers()} />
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
                    <th className="px-5 py-3">{t.users.colUser}</th>
                    <th className="px-4 py-3">{t.users.colStatus}</th>
                    <th className="px-4 py-3 text-right">{t.users.colSessions}</th>
                    <th className="px-4 py-3 text-right">{t.users.colLogins}</th>
                    <th className="px-4 py-3">{t.users.colLastLogin}</th>
                    <th className="px-4 py-3">{t.users.colCreatedAt}</th>
                    <th className="px-5 py-3 text-right">{t.common.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {users.map((user) => (
                    <tr
                      key={user.id}
                      className="transition-colors hover:bg-surface-subtle/40"
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2.5 min-w-0">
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
                        {user.activeSessionCount.toLocaleString(numberLocale)}
                      </td>
                      <td className="px-4 py-3 text-right text-ink-secondary tabular-mono">
                        {user.loginCount.toLocaleString(numberLocale)}
                      </td>
                      <td className="px-4 py-3 text-ink-secondary tabular-mono whitespace-nowrap">
                        {formatDateTime(user.lastLoginAt, clientTimeZone, locale)}
                      </td>
                      <td className="px-4 py-3 text-ink-secondary tabular-mono whitespace-nowrap">
                        {formatDateTime(user.createdAt, clientTimeZone, locale)}
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {allowWrite ? (
                            <Button
                              type="button"
                              variant={
                                user.status === "active" ? "danger" : "secondary"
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
                  ))}
                </tbody>
              </table>
            </div>

            {/* 移动端卡片降级视图 */}
            <div className="divide-y divide-hairline md:hidden">
              {users.map((user) => (
                <div key={user.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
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
                    <AccountStatusBadge status={user.status} />
                  </div>
                  <div className="grid grid-cols-2 gap-2 rounded-md border border-hairline bg-canvas px-3 py-2 text-xs">
                    <div>
                      <span className="text-ink-secondary">
                        {t.users.colSessions}:{" "}
                      </span>
                      <span className="font-medium text-ink tabular-mono">
                        {user.activeSessionCount.toLocaleString(numberLocale)}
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
              ))}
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

      {/* 新建门户用户弹窗 */}
      <CreateUserModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          if (offset !== 0) {
            setOffset(0);
          } else {
            void loadUsers();
          }
        }}
      />

      {/* 快捷启停二次确认弹窗 */}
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
    </div>
  );
}
