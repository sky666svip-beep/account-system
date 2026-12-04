"use client";

import * as React from "react";
import {
  Check,
  KeyRound,
  Lock,
  LogOut,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  UserCog,
} from "lucide-react";
import type {
  AdminAccountListItem,
  AdminAccountListResult,
  AdminRole,
  AdminStatus,
} from "@account-system/shared/types";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Select,
  useClientTimeZone,
} from "@account-system/shared/ui";
import { ADMIN_ROLES } from "@account-system/shared/validations";
import { formatDateTime, getInitials } from "@account-system/shared/utils";
import {
  AdminApiError,
  adminFetch,
  buildQueryString,
  isAbortError,
} from "@/lib/api-client";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedRoleLabel,
} from "@/lib/i18n";
import { canManageAdmins } from "@/lib/rbac";
import { CreateAdminModal } from "@/components/admins/CreateAdminModal";
import { EditAdminModal } from "@/components/admins/EditAdminModal";
import { ResetAdminPasswordModal } from "@/components/admins/ResetAdminPasswordModal";
import { useAdminSession } from "@/components/layout/AdminSessionContext";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  CursorPaginationBar,
  useCursorStack,
} from "@/components/ui/CursorPaginationBar";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { RoleBadge } from "@/components/ui/RoleBadge";
import { AccountStatusBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";

const PAGE_LIMIT = 20;

type RoleFilter = "all" | AdminRole;
type StatusFilter = "all" | AdminStatus;

/** 管理员与三级 RBAC 权限管控页 */
export default function AdminsPage() {
  const { admin: currentAdmin, refreshAdmin } = useAdminSession();
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const toast = useToast();
  const isSuperAdmin = canManageAdmins(currentAdmin?.role);

  const [searchInput, setSearchInput] = React.useState("");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [roleFilter, setRoleFilter] = React.useState<RoleFilter>("all");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const cursor = useCursorStack();

  const [result, setResult] = React.useState<AdminAccountListResult | null>(
    null
  );
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [invalidCursorError, setInvalidCursorError] = React.useState(false);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [editTarget, setEditTarget] =
    React.useState<AdminAccountListItem | null>(null);
  const [resetPwdTarget, setResetPwdTarget] =
    React.useState<AdminAccountListItem | null>(null);
  const [revokeTarget, setRevokeTarget] =
    React.useState<AdminAccountListItem | null>(null);
  const [isRevoking, setIsRevoking] = React.useState(false);

  const loadAdmins = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    setInvalidCursorError(false);
    try {
      const qs = buildQueryString({
        search: searchQuery,
        role: roleFilter,
        status: statusFilter,
        limit: PAGE_LIMIT,
        cursor: cursor.currentCursor,
      });
      const data = await adminFetch<AdminAccountListResult>(
        `/api/admin/admins${qs}`,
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
  }, [searchQuery, roleFilter, statusFilter, cursor.currentCursor]);

  React.useEffect(() => {
    void loadAdmins();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadAdmins]);

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    cursor.goFirst();
    setSearchQuery(searchInput.trim());
  };

  const handleResetFilters = () => {
    setSearchInput("");
    setSearchQuery("");
    setRoleFilter("all");
    setStatusFilter("all");
    cursor.goFirst();
  };

  const handleRetryLoad = () => {
    if (invalidCursorError && cursor.canGoBack) {
      cursor.goFirst();
      return;
    }
    void loadAdmins();
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setIsRevoking(true);
    try {
      const data = await adminFetch<{
        revokedCount: number;
        sessionVersion: number;
        message: string;
      }>(`/api/admin/admins/${revokeTarget.id}/revoke-sessions`, {
        method: "POST",
      });
      toast.success(
        formatMessage(t.admins.revokeSessionsSuccess, {
          count: data.revokedCount,
        })
      );
      setRevokeTarget(null);
      await loadAdmins();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsRevoking(false);
    }
  };

  const matrixRows: ReadonlyArray<{
    label: string;
    super_admin: boolean;
    admin: boolean;
    auditor: boolean;
  }> = [
    {
      label: t.admins.matrixCapabilities.viewMetricsAndLogs,
      super_admin: true,
      admin: true,
      auditor: true,
    },
    {
      label: t.admins.matrixCapabilities.manageUsersAndSessions,
      super_admin: true,
      admin: true,
      auditor: false,
    },
    {
      label: t.admins.matrixCapabilities.manageWebhooks,
      super_admin: true,
      admin: true,
      auditor: false,
    },
    {
      label: t.admins.matrixCapabilities.manageAdminsAndRbac,
      super_admin: true,
      admin: false,
      auditor: false,
    },
    {
      label: t.admins.matrixCapabilities.triggerDataCleanup,
      super_admin: true,
      admin: false,
      auditor: false,
    },
    {
      label: t.admins.matrixCapabilities.manageOwnProfile,
      super_admin: true,
      admin: true,
      auditor: true,
    },
  ];

  const admins = result?.admins ?? [];

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.admins.title}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">{t.admins.subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadAdmins()}
            isLoading={isLoading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.common.refresh}</span>
          </Button>
          {isSuperAdmin ? (
            <Button
              type="button"
              variant="accent"
              size="sm"
              onClick={() => setCreateOpen(true)}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t.admins.createAdminButton}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* 三级 RBAC 权限矩阵说明卡 */}
      <Card>
        <CardHeader>
          <CardTitle>{t.admins.matrixTitle}</CardTitle>
          <CardDescription>{t.admins.matrixSubtitle}</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium text-ink-secondary">
                  <th className="px-5 py-2.5">{t.admins.matrixColCapability}</th>
                  {ADMIN_ROLES.map((role) => (
                    <th key={role} className="px-4 py-2.5 text-center">
                      <RoleBadge role={role} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {matrixRows.map((row) => (
                  <tr key={row.label}>
                    <td className="px-5 py-2.5 text-ink">{row.label}</td>
                    {ADMIN_ROLES.map((role) => {
                      const allowed = row[role];
                      return (
                        <td key={role} className="px-4 py-2.5 text-center">
                          {allowed ? (
                            <span
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft text-accent-text"
                              aria-label={t.common.yes}
                            >
                              <Check className="h-3 w-3 stroke-[2.75]" />
                            </span>
                          ) : (
                            <span
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface-subtle text-ink-secondary/60"
                              aria-label={t.common.no}
                            >
                              <Minus className="h-3 w-3" />
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* 筛选条 */}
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
                placeholder={t.admins.searchPlaceholder}
                aria-label={t.common.search}
                className="h-9 pl-9 text-xs"
              />
            </div>

            <div className="md:col-span-2">
              <Select
                value={roleFilter}
                aria-label={t.admins.roleFilterLabel}
                onChange={(event) => {
                  setRoleFilter(event.target.value as RoleFilter);
                  cursor.goFirst();
                }}
                className="h-9 text-xs"
              >
                <option value="all">{t.common.all}</option>
                {ADMIN_ROLES.map((item) => (
                  <option key={item} value={item}>
                    {getLocalizedRoleLabel(item, locale)}
                  </option>
                ))}
              </Select>
            </div>

            <div className="md:col-span-2">
              <Select
                value={statusFilter}
                aria-label={t.admins.statusFilterLabel}
                onChange={(event) => {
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
        <ErrorBanner message={error} onRetry={handleRetryLoad} />
      ) : null}

      {/* 管理员账号列表 */}
      {!(error && !result && !isLoading) ? (
      <Card>
        {isLoading && !result ? (
          <div className="space-y-3 p-5" aria-hidden="true">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded bg-surface-subtle"
              />
            ))}
          </div>
        ) : admins.length === 0 ? (
          <EmptyState
            icon={UserCog}
            title={t.admins.emptyTitle}
            description={t.admins.emptyDesc}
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
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                    <th className="px-5 py-3">{t.admins.colAdmin}</th>
                    <th className="px-4 py-3">{t.admins.colRole}</th>
                    <th className="px-4 py-3">{t.admins.colStatus}</th>
                    <th className="px-4 py-3 text-right">
                      {t.admins.colSessions}
                    </th>
                    <th className="px-4 py-3">{t.admins.colLastLogin}</th>
                    {isSuperAdmin ? (
                      <th className="px-5 py-3 text-right">
                        {t.common.actions}
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {admins.map((item) => {
                    const isSelf = item.id === currentAdmin?.id;
                    return (
                      <tr
                        key={item.id}
                        className="transition-colors hover:bg-surface-subtle/40"
                      >
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-hairline bg-canvas text-[11px] font-semibold text-ink tabular-mono"
                              aria-hidden="true"
                            >
                              {getInitials(item.displayName, item.email)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-ink">
                                  {item.displayName}
                                </span>
                                {isSelf ? (
                                  <Badge variant="emerald">
                                    {t.common.selfTag}
                                  </Badge>
                                ) : null}
                              </div>
                              <p className="truncate text-[11px] text-ink-secondary">
                                {item.email}
                              </p>
                              {isSelf && isSuperAdmin ? (
                                <p className="mt-0.5 flex items-center gap-1 text-[11px] text-warning-text">
                                  <Lock
                                    className="h-3 w-3 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>{t.admins.selfProtectedHint}</span>
                                </p>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <RoleBadge role={item.role} showReadOnlyIcon />
                        </td>
                        <td className="px-4 py-3">
                          <AccountStatusBadge status={item.status} />
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-ink tabular-mono">
                          {item.activeSessionCount.toLocaleString(numberLocale)}
                        </td>
                        <td className="px-4 py-3 text-ink-secondary tabular-mono whitespace-nowrap">
                          {formatDateTime(item.lastLoginAt, clientTimeZone, locale)}
                        </td>
                        {isSuperAdmin ? (
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="h-7 px-2.5 text-xs"
                                onClick={() => setEditTarget(item)}
                              >
                                <Pencil
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                <span>{t.admins.editAction}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="h-7 px-2.5 text-xs"
                                disabled={isSelf}
                                title={
                                  isSelf ? t.admins.selfProtectedHint : undefined
                                }
                                onClick={() => setResetPwdTarget(item)}
                              >
                                <KeyRound
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                <span>{t.admins.resetPasswordAction}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                className="h-7 px-2.5 text-xs"
                                disabled={isSelf}
                                title={
                                  isSelf ? t.admins.selfProtectedHint : undefined
                                }
                                onClick={() => setRevokeTarget(item)}
                              >
                                <LogOut
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                <span>{t.admins.revokeSessionsAction}</span>
                              </Button>
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* 移动端卡片降级 */}
            <div className="divide-y divide-hairline md:hidden">
              {admins.map((item) => {
                const isSelf = item.id === currentAdmin?.id;
                return (
                  <div key={item.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate text-sm font-semibold text-ink">
                            {item.displayName}
                          </p>
                          {isSelf ? (
                            <Badge variant="emerald">{t.common.selfTag}</Badge>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-ink-secondary">
                          {item.email}
                        </p>
                      </div>
                      <AccountStatusBadge status={item.status} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <RoleBadge role={item.role} showReadOnlyIcon />
                      <span className="text-xs text-ink-secondary tabular-mono">
                        {t.admins.colSessions}:{" "}
                        {item.activeSessionCount.toLocaleString(numberLocale)}
                      </span>
                    </div>
                    {isSelf && isSuperAdmin ? (
                      <p className="flex items-center gap-1 text-[11px] text-warning-text">
                        <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{t.admins.selfProtectedHint}</span>
                      </p>
                    ) : null}
                    {isSuperAdmin ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => setEditTarget(item)}
                        >
                          {t.admins.editAction}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isSelf}
                          onClick={() => setResetPwdTarget(item)}
                        >
                          {t.admins.resetPasswordAction}
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          disabled={isSelf}
                          onClick={() => setRevokeTarget(item)}
                        >
                          {t.admins.revokeSessionsAction}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {result ? (
              <CursorPaginationBar
                total={result.total}
                shownCount={admins.length}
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

      {/* 超级管理员弹窗组 */}
      <CreateAdminModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          if (cursor.canGoBack) {
            cursor.goFirst();
          } else {
            void loadAdmins();
          }
        }}
      />

      <EditAdminModal
        target={editTarget}
        isSelf={Boolean(editTarget && editTarget.id === currentAdmin?.id)}
        onClose={() => setEditTarget(null)}
        onUpdated={() => {
          void loadAdmins();
          if (editTarget && editTarget.id === currentAdmin?.id) {
            void refreshAdmin();
          }
        }}
      />

      <ResetAdminPasswordModal
        target={resetPwdTarget}
        onClose={() => setResetPwdTarget(null)}
        onResetSuccess={() => void loadAdmins()}
      />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => void handleConfirmRevoke()}
        isLoading={isRevoking}
        confirmVariant="danger"
        title={t.admins.revokeSessionsTitle}
        confirmLabel={t.admins.revokeSessionsSubmit}
        description={
          revokeTarget
            ? formatMessage(t.admins.revokeSessionsDesc, {
                email: revokeTarget.email,
              })
            : ""
        }
      />
    </div>
  );
}
