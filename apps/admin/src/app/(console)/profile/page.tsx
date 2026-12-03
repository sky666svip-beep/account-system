"use client";

import * as React from "react";
import {
  AlertCircle,
  Monitor,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type {
  AdminSessionItem,
  AdminSessionsResult,
} from "@account-system/shared/types";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DeviceIcon,
  FieldLabel,
  useClientTimeZone,
} from "@account-system/shared/ui";
import { adminChangePasswordSchema } from "@account-system/shared/validations";
import { formatDateTime, getInitials } from "@account-system/shared/utils";
import { AdminApiError, adminFetch, isAbortError } from "@/lib/api-client";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedDeviceLabel,
} from "@/lib/i18n";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useAdminSession } from "@/components/layout/AdminSessionContext";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { PasswordStrengthMeter } from "@/components/ui/PasswordStrengthMeter";
import { RoleBadge } from "@/components/ui/RoleBadge";
import { AccountStatusBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";

type PasswordFieldKey = "currentPassword" | "newPassword" | "confirmPassword";

/** 当前管理员个人设置页（身份权限摘要 + 修改自身密码 + 管理本人后台活跃会话） */
export default function AdminProfilePage() {
  const {
    admin,
    isLoading: adminLoading,
    error: adminError,
    refreshAdmin,
  } = useAdminSession();
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const sessionsAbortRef = React.useRef<AbortController | null>(null);
  const toast = useToast();

  // 修改密码表单
  const [currentPassword, setCurrentPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<PasswordFieldKey, string>>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isChangingPassword, setIsChangingPassword] = React.useState(false);

  // 本人活跃会话
  const [sessionsData, setSessionsData] =
    React.useState<AdminSessionsResult | null>(null);
  const [sessionsLoading, setSessionsLoading] = React.useState(true);
  const [sessionsError, setSessionsError] = React.useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] =
    React.useState<AdminSessionItem | null>(null);
  const [isRevoking, setIsRevoking] = React.useState(false);

  const loadSessions = React.useCallback(async () => {
    sessionsAbortRef.current?.abort();
    const controller = new AbortController();
    sessionsAbortRef.current = controller;

    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const data = await adminFetch<AdminSessionsResult>(
        "/api/admin/me/sessions",
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setSessionsData(data);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        setSessionsError(
          getLocalizedApiError(err.code, err.message, localeRef.current)
        );
      } else {
        setSessionsError(dictRef.current.common.networkError);
      }
    } finally {
      if (sessionsAbortRef.current === controller) {
        setSessionsLoading(false);
      }
    }
  }, []);

  React.useEffect(() => {
    void loadSessions();
    return () => {
      sessionsAbortRef.current?.abort();
    };
  }, [loadSessions]);

  const handleChangePassword = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    if (isChangingPassword) return;

    setFormError(null);
    const parsed = adminChangePasswordSchema.safeParse({
      currentPassword,
      newPassword,
      confirmPassword,
    });

    if (!parsed.success) {
      const next: Partial<Record<PasswordFieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as PasswordFieldKey | undefined;
        if (key && !next[key]) {
          next[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      setFieldErrors(next);
      return;
    }

    setFieldErrors({});
    setIsChangingPassword(true);
    try {
      await adminFetch<{ changed: true; message: string }>(
        "/api/admin/me/change-password",
        {
          method: "POST",
          body: parsed.data,
        }
      );
      toast.success(t.profile.changePasswordSuccess);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      await Promise.all([refreshAdmin(), loadSessions()]);
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        if (err.fieldErrors) {
          setFieldErrors(
            localizeFieldErrors<PasswordFieldKey>(err.fieldErrors, locale, t)
          );
        }
        setFormError(getLocalizedApiError(err.code, err.message, locale));
      } else {
        setFormError(t.common.networkError);
      }
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setIsRevoking(true);
    try {
      await adminFetch(`/api/admin/me/sessions/${revokeTarget.id}`, {
        method: "DELETE",
      });
      toast.success(t.profile.revokeSuccess);
      setRevokeTarget(null);
      await loadSessions();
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

  const sessions = sessionsData?.sessions ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink">
          {t.profile.title}
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">{t.profile.subtitle}</p>
      </div>

      {/* 1. 当前管理员身份与权限摘要 */}
      <Card>
        <CardHeader>
          <CardTitle>{t.profile.identityTitle}</CardTitle>
          <CardDescription>{t.profile.identitySubtitle}</CardDescription>
        </CardHeader>
        <CardContent>
          {adminError && !admin && !adminLoading ? (
            <ErrorBanner
              message={adminError}
              onRetry={() => void refreshAdmin()}
            />
          ) : adminLoading || !admin ? (
            <div
              className="h-24 animate-pulse rounded bg-surface-subtle"
              aria-hidden="true"
            />
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-accent-border bg-accent-soft text-base font-semibold text-accent-text tabular-mono"
                    aria-hidden="true"
                  >
                    {getInitials(admin.displayName, admin.email)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-base font-semibold text-ink">
                        {admin.displayName}
                      </p>
                      <RoleBadge role={admin.role} showReadOnlyIcon />
                      <AccountStatusBadge status={admin.status} />
                    </div>
                    <p className="mt-0.5 truncate text-xs text-ink-secondary">
                      {admin.email}
                    </p>
                    <p className="mt-1 text-xs text-ink-secondary">
                      {t.roles.descriptions[admin.role]}
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 border-t border-hairline pt-4 sm:grid-cols-4">
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.profile.loginCountLabel}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-ink tabular-mono">
                    {admin.loginCount.toLocaleString(numberLocale)}
                  </p>
                </div>
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.profile.sessionVersionLabel}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-ink tabular-mono">
                    v{admin.sessionVersion}
                  </p>
                </div>
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.profile.lastLoginLabel}
                  </p>
                  <p className="mt-1 truncate text-xs font-medium text-ink tabular-mono">
                    {formatDateTime(admin.lastLoginAt, clientTimeZone, locale)}
                  </p>
                </div>
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.profile.createdAtLabel}
                  </p>
                  <p className="mt-1 truncate text-xs font-medium text-ink tabular-mono">
                    {formatDateTime(admin.createdAt, clientTimeZone, locale)}
                  </p>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 2. 修改自身后台密码（带实时强度条与规则绿勾清单） */}
      <Card>
        <CardHeader>
          <CardTitle>{t.profile.passwordTitle}</CardTitle>
          <CardDescription>{t.profile.passwordSubtitle}</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={handleChangePassword}
            noValidate
            className="max-w-xl space-y-4"
          >
            {formError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger-text"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span>{formError}</span>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <FieldLabel htmlFor="admin-current-password" required>
                {t.profile.currentPasswordLabel}
              </FieldLabel>
              <PasswordInput
                id="admin-current-password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => {
                  setCurrentPassword(event.target.value);
                  setFieldErrors((prev) => ({
                    ...prev,
                    currentPassword: undefined,
                  }));
                }}
                hasError={Boolean(fieldErrors.currentPassword)}
                aria-describedby={
                  fieldErrors.currentPassword
                    ? "admin-current-password-error"
                    : undefined
                }
                disabled={isChangingPassword}
              />
              {fieldErrors.currentPassword ? (
                <p
                  id="admin-current-password-error"
                  className="text-xs text-danger-text"
                >
                  {fieldErrors.currentPassword}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="admin-new-password" required>
                {t.profile.newPasswordLabel}
              </FieldLabel>
              <PasswordInput
                id="admin-new-password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => {
                  setNewPassword(event.target.value);
                  setFieldErrors((prev) => ({
                    ...prev,
                    newPassword: undefined,
                  }));
                }}
                hasError={Boolean(fieldErrors.newPassword)}
                aria-describedby={
                  fieldErrors.newPassword
                    ? "admin-new-password-error"
                    : undefined
                }
                disabled={isChangingPassword}
              />
              {fieldErrors.newPassword ? (
                <p
                  id="admin-new-password-error"
                  className="text-xs text-danger-text"
                >
                  {fieldErrors.newPassword}
                </p>
              ) : null}
              <PasswordStrengthMeter password={newPassword} className="mt-2" />
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="admin-confirm-password" required>
                {t.profile.confirmPasswordLabel}
              </FieldLabel>
              <PasswordInput
                id="admin-confirm-password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  setFieldErrors((prev) => ({
                    ...prev,
                    confirmPassword: undefined,
                  }));
                }}
                hasError={Boolean(fieldErrors.confirmPassword)}
                aria-describedby={
                  fieldErrors.confirmPassword
                    ? "admin-confirm-password-error"
                    : undefined
                }
                disabled={isChangingPassword}
              />
              {fieldErrors.confirmPassword ? (
                <p
                  id="admin-confirm-password-error"
                  className="text-xs text-danger-text"
                >
                  {fieldErrors.confirmPassword}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
              <p className="flex items-center gap-1.5 text-xs text-ink-secondary">
                <ShieldCheck
                  className="h-3.5 w-3.5 shrink-0 text-accent"
                  aria-hidden="true"
                />
                <span>{t.profile.changePasswordNote}</span>
              </p>
              <Button
                type="submit"
                variant="accent"
                size="md"
                isLoading={isChangingPassword}
                loadingText={t.profile.changePasswordSubmitting}
              >
                {t.profile.changePasswordSubmit}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* 3. 本人后台活跃会话管理 */}
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-3">
          <div>
            <CardTitle>{t.profile.sessionsTitle}</CardTitle>
            <CardDescription>{t.profile.sessionsSubtitle}</CardDescription>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadSessions()}
            isLoading={sessionsLoading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.common.refresh}</span>
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {sessionsError ? (
            <div className="p-4">
              <ErrorBanner
                message={sessionsError}
                onRetry={() => void loadSessions()}
              />
            </div>
          ) : sessionsLoading && !sessionsData ? (
            <div className="space-y-3 p-5" aria-hidden="true">
              {Array.from({ length: 2 }).map((_, i) => (
                <div
                  key={i}
                  className="h-12 animate-pulse rounded bg-surface-subtle"
                />
              ))}
            </div>
          ) : sessions.length === 0 ? (
            <EmptyState
              icon={Monitor}
              title={t.profile.sessionsEmpty}
              className="py-10"
            />
          ) : (
            <>
              {/* 桌面端会话表 */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                      <th className="px-5 py-3">{t.userDetail.colDevice}</th>
                      <th className="px-4 py-3">{t.userDetail.colIp}</th>
                      <th className="px-4 py-3">
                        {t.userDetail.colLastActive}
                      </th>
                      <th className="px-4 py-3">{t.userDetail.colExpiresAt}</th>
                      <th className="px-5 py-3 text-right">
                        {t.common.actions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {sessions.map((session) => (
                      <tr
                        key={session.id}
                        className="transition-colors hover:bg-surface-subtle/40"
                      >
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-2">
                            <DeviceIcon deviceType={session.deviceType} />
                            <span className="font-medium text-ink">
                              {getLocalizedDeviceLabel(
                                session.deviceLabel,
                                locale
                              )}
                            </span>
                            {session.isCurrent ? (
                              <Badge variant="emerald" dot>
                                {t.common.currentSessionTag}
                              </Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-ink-secondary tabular-mono">
                          {session.ipAddress}
                        </td>
                        <td className="px-4 py-3 text-ink-secondary tabular-mono whitespace-nowrap">
                          {formatDateTime(session.lastActiveAt, clientTimeZone, locale)}
                        </td>
                        <td className="px-4 py-3 text-ink-secondary tabular-mono whitespace-nowrap">
                          {formatDateTime(session.expiresAt, clientTimeZone, locale)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          {session.isCurrent ? (
                            <span className="text-[11px] text-ink-secondary">
                              {t.profile.currentCannotRevoke}
                            </span>
                          ) : (
                            <Button
                              type="button"
                              variant="danger"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => setRevokeTarget(session)}
                            >
                              {t.profile.revokeSession}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 移动端会话卡片降级视图 */}
              <div className="divide-y divide-hairline md:hidden">
                {sessions.map((session) => (
                  <div key={session.id} className="space-y-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <DeviceIcon deviceType={session.deviceType} />
                        <span className="truncate text-sm font-medium text-ink">
                          {getLocalizedDeviceLabel(
                            session.deviceLabel,
                            locale
                          )}
                        </span>
                        {session.isCurrent ? (
                          <Badge variant="emerald" dot>
                            {t.common.currentSessionTag}
                          </Badge>
                        ) : null}
                      </div>
                      {!session.isCurrent ? (
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          className="h-7 shrink-0 px-2.5 text-xs"
                          onClick={() => setRevokeTarget(session)}
                        >
                          {t.profile.revokeSession}
                        </Button>
                      ) : null}
                    </div>
                    <div className="space-y-1 text-xs text-ink-secondary tabular-mono">
                      <p>
                        {t.userDetail.colIp}: {session.ipAddress}
                      </p>
                      <p>
                        {t.userDetail.colLastActive}:{" "}
                        {formatDateTime(session.lastActiveAt, clientTimeZone, locale)}
                      </p>
                      <p>
                        {t.userDetail.colExpiresAt}:{" "}
                        {formatDateTime(session.expiresAt, clientTimeZone, locale)}
                      </p>
                    </div>
                    {session.isCurrent ? (
                      <p className="text-[11px] text-ink-secondary">
                        {t.profile.currentCannotRevoke}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => void handleConfirmRevoke()}
        isLoading={isRevoking}
        confirmVariant="danger"
        title={t.profile.confirmRevokeTitle}
        description={
          revokeTarget
            ? formatMessage(t.profile.confirmRevokeDesc, {
                device: getLocalizedDeviceLabel(
                  revokeTarget.deviceLabel,
                  locale
                ),
                ip: revokeTarget.ipAddress,
              })
            : ""
        }
      />
    </div>
  );
}
