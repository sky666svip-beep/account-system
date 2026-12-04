"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Link2,
  LogOut,
  Monitor,
  Power,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import type {
  ActiveSessionItem,
  AdminUserDetail,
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
  Input,
  Select,
  Textarea,
  useClientTimeZone,
} from "@account-system/shared/ui";
import {
  TIMEZONE_OPTIONS,
  adminUpdateUserProfileSchema,
} from "@account-system/shared/validations";
import {
  calculateJoinedDays,
  formatDateTime,
  formatShortId,
  getInitials,
} from "@account-system/shared/utils";
import { AdminApiError, adminFetch, isAbortError } from "@/lib/api-client";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedAuditDetail,
  getLocalizedAuditEventLabel,
  getLocalizedDeviceLabel,
  getLocalizedOAuthProviderLabel,
  getLocalizedTimezoneLabel,
} from "@/lib/i18n";
import { canManageUsers } from "@/lib/rbac";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useAdminSession } from "@/components/layout/AdminSessionContext";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { AccountStatusBadge, OutcomeBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";
import { ResetUserPasswordModal } from "@/components/users/ResetUserPasswordModal";

type ProfileFieldKey =
  | "displayName"
  | "timezone"
  | "avatarUrl"
  | "bio"
  | "reason";

const emptySubscribe = () => () => {};

/** 门户用户详情与治理页（资料编辑 + 实时启停 + 重置密码 + 多端强踢 + 安全日志） */
export default function UserDetailPage() {
  const params = useParams<{ userId: string }>();
  const userId = params.userId;
  const { admin } = useAdminSession();
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const isClient = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const uidCopyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const toast = useToast();
  const allowWrite = canManageUsers(admin?.role);

  const [detail, setDetail] = React.useState<AdminUserDetail | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [notFound, setNotFound] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [uidCopied, setUidCopied] = React.useState(false);

  // 资料表单状态
  const [displayName, setDisplayName] = React.useState("");
  const [timezone, setTimezone] = React.useState("Asia/Shanghai");
  const [avatarUrl, setAvatarUrl] = React.useState("");
  const [bio, setBio] = React.useState("");
  const [editReason, setEditReason] = React.useState("");
  const [profileErrors, setProfileErrors] = React.useState<
    Partial<Record<ProfileFieldKey, string>>
  >({});
  const [profileFormError, setProfileFormError] = React.useState<string | null>(
    null
  );
  const [isSavingProfile, setIsSavingProfile] = React.useState(false);

  // 二次确认与弹窗状态
  const [statusDialogOpen, setStatusDialogOpen] = React.useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = React.useState(false);
  const [resetPwdOpen, setResetPwdOpen] = React.useState(false);
  const [revokeAllOpen, setRevokeAllOpen] = React.useState(false);
  const [isRevokingAll, setIsRevokingAll] = React.useState(false);
  const [revokeSessionTarget, setRevokeSessionTarget] =
    React.useState<ActiveSessionItem | null>(null);
  const [isRevokingSession, setIsRevokingSession] = React.useState(false);

  const hydrateProfileForm = React.useCallback((nextDetail: AdminUserDetail) => {
    setDisplayName(nextDetail.user.displayName);
    setTimezone(nextDetail.user.timezone);
    setAvatarUrl(nextDetail.user.avatarUrl ?? "");
    setBio(nextDetail.user.bio ?? "");
    setEditReason("");
    setProfileErrors({});
    setProfileFormError(null);
  }, []);

  const loadDetail = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setNotFound(false);
    setError(null);
    try {
      const data = await adminFetch<AdminUserDetail>(
        `/api/admin/users/${userId}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setDetail(data);
      hydrateProfileForm(data);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        if (err.status === 404 || err.code === "INVALID_ID") {
          setNotFound(true);
          return;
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
  }, [userId, hydrateProfileForm]);

  React.useEffect(() => {
    void loadDetail();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadDetail]);

  React.useEffect(() => {
    return () => {
      if (uidCopyTimerRef.current) {
        clearTimeout(uidCopyTimerRef.current);
      }
    };
  }, []);

  const handleCopyUid = async () => {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.user.id);
      setUidCopied(true);
      if (uidCopyTimerRef.current) {
        clearTimeout(uidCopyTimerRef.current);
      }
      uidCopyTimerRef.current = setTimeout(() => setUidCopied(false), 1600);
    } catch {
      // 忽略受限剪贴板
    }
  };

  const handleSaveProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || !allowWrite || isSavingProfile) return;

    setProfileFormError(null);
    const parsed = adminUpdateUserProfileSchema.safeParse({
      displayName,
      timezone,
      bio,
      avatarUrl: avatarUrl.trim() || null,
      reason: editReason.trim() || undefined,
    });

    if (!parsed.success) {
      const next: Partial<Record<ProfileFieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as ProfileFieldKey | undefined;
        if (key && !next[key]) {
          next[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      setProfileErrors(next);
      return;
    }

    setProfileErrors({});
    setIsSavingProfile(true);
    try {
      await adminFetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        body: parsed.data,
      });
      toast.success(t.userDetail.profileSavedToast);
      await loadDetail();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        if (err.fieldErrors) {
          setProfileErrors(
            localizeFieldErrors<ProfileFieldKey>(err.fieldErrors, locale, t)
          );
        }
        setProfileFormError(
          getLocalizedApiError(err.code, err.message, locale)
        );
      } else {
        setProfileFormError(t.common.networkError);
      }
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleToggleStatus = async (reason?: string) => {
    if (!detail) return;
    const nextStatus = detail.user.status === "active" ? "disabled" : "active";
    setIsUpdatingStatus(true);
    try {
      await adminFetch(`/api/admin/users/${userId}/status`, {
        method: "PATCH",
        body: { status: nextStatus, reason },
      });
      toast.success(t.users.toggleStatusSuccess);
      setStatusDialogOpen(false);
      await loadDetail();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleRevokeAll = async () => {
    setIsRevokingAll(true);
    try {
      const data = await adminFetch<{
        revokedCount: number;
        sessionVersion: number;
        message: string;
      }>(`/api/admin/users/${userId}/sessions/revoke-all`, {
        method: "POST",
      });
      toast.success(
        formatMessage(t.userDetail.revokeAllSuccess, {
          count: data.revokedCount,
        })
      );
      setRevokeAllOpen(false);
      await loadDetail();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsRevokingAll(false);
    }
  };

  const handleRevokeSingleSession = async () => {
    if (!revokeSessionTarget) return;
    setIsRevokingSession(true);
    try {
      await adminFetch(
        `/api/admin/users/${userId}/sessions/${revokeSessionTarget.id}`,
        { method: "DELETE" }
      );
      toast.success(t.userDetail.revokeSessionSuccess);
      setRevokeSessionTarget(null);
      await loadDetail();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsRevokingSession(false);
    }
  };

  if (notFound) {
    return (
      <div className="space-y-4">
        <Button asChild variant="secondary" size="sm">
          <Link href="/users">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.userDetail.backToUsers}</span>
          </Link>
        </Button>
        <Card>
          <EmptyState
            icon={AlertCircle}
            title={t.userDetail.notFoundTitle}
            description={t.userDetail.notFoundDesc}
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 顶部返回与刷新 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="secondary" size="sm">
          <Link href="/users">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.userDetail.backToUsers}</span>
          </Link>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void loadDetail()}
          isLoading={isLoading}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.common.refresh}</span>
        </Button>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadDetail()} />
      ) : null}

      {isLoading && !detail ? (
        <div className="space-y-4" aria-hidden="true">
          <Card className="p-6">
            <div className="h-24 animate-pulse rounded bg-surface-subtle" />
          </Card>
          <Card className="p-6">
            <div className="h-52 animate-pulse rounded bg-surface-subtle" />
          </Card>
        </div>
      ) : detail ? (
        <>
          {/* 1. 用户概要与资料完整度卡 */}
          <Card>
            <CardContent className="p-5 sm:p-6">
              <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-start gap-4 min-w-0">
                  <div
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-accent-border bg-accent-soft text-base font-semibold text-accent-text tabular-mono"
                    aria-hidden="true"
                  >
                    {getInitials(detail.user.displayName, detail.user.email)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="truncate text-lg font-semibold tracking-tight text-ink">
                        {detail.user.displayName}
                      </h1>
                      <AccountStatusBadge status={detail.user.status} />
                    </div>
                    <p className="mt-0.5 truncate text-sm text-ink-secondary">
                      {detail.user.email}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                      <span className="tabular-mono">
                        {t.userDetail.uidLabel}: #{formatShortId(detail.user.id, 12)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyUid()}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-hairline bg-canvas px-1.5 py-0.5 text-[11px] text-ink-secondary transition-colors hover:border-hairline-strong hover:text-ink"
                      >
                        {uidCopied ? (
                          <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>{uidCopied ? t.common.copied : t.common.copy}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* 资料完整度指示器 */}
                <div className="w-full rounded-md border border-hairline bg-canvas p-3.5 lg:w-64">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-ink-secondary">
                      {t.userDetail.completenessLabel}
                    </span>
                    <span className="font-semibold text-accent-text tabular-mono">
                      {detail.user.profileCompleteness}%
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
                    <div
                      className="h-full rounded-full bg-accent transition-all duration-300"
                      style={{ width: `${detail.user.profileCompleteness}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* 4 列核心元数据条 */}
              <div className="mt-5 grid grid-cols-2 gap-3 border-t border-hairline pt-5 sm:grid-cols-4">
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.userDetail.joinedDaysLabel}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-ink tabular-mono">
                    {isClient
                      ? `${calculateJoinedDays(detail.user.createdAt).toLocaleString(numberLocale)} ${t.common.daysUnit}`
                      : "--"}
                  </p>
                </div>
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.userDetail.loginCountLabel}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-ink tabular-mono">
                    {detail.user.loginCount.toLocaleString(numberLocale)}
                  </p>
                </div>
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.userDetail.sessionVersionLabel}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-ink tabular-mono">
                    v{detail.user.sessionVersion}
                  </p>
                </div>
                <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <p className="text-[11px] text-ink-secondary">
                    {t.userDetail.lastLoginLabel}
                  </p>
                  <p className="mt-1 truncate text-xs font-medium text-ink tabular-mono">
                    {formatDateTime(detail.user.lastLoginAt, clientTimeZone, locale)}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* 2. 快捷安全管控条（admin+ 可操作） */}
          <Card>
            <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>{t.userDetail.quickActionsTitle}</CardTitle>
                <CardDescription>{t.userDetail.quickActionsDesc}</CardDescription>
              </div>
              {allowWrite ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant={
                      detail.user.status === "active" ? "danger" : "accent"
                    }
                    size="sm"
                    onClick={() => setStatusDialogOpen(true)}
                  >
                    {detail.user.status === "active" ? (
                      <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Power className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {detail.user.status === "active"
                        ? t.userDetail.disableUser
                        : t.userDetail.enableUser}
                    </span>
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setResetPwdOpen(true)}
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.userDetail.resetPassword}</span>
                  </Button>

                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => setRevokeAllOpen(true)}
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.userDetail.revokeAllSessions}</span>
                  </Button>
                </div>
              ) : (
                <Badge variant="neutral">{t.common.readOnlyBadge}</Badge>
              )}
            </CardHeader>
          </Card>

          {/* 3. 基本资料编辑表单 */}
          <Card>
            <CardHeader>
              <CardTitle>{t.userDetail.profileFormTitle}</CardTitle>
              <CardDescription>{t.userDetail.profileFormDesc}</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={handleSaveProfile}
                noValidate
                className="space-y-4"
              >
                {profileFormError ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger-text"
                  >
                    <AlertCircle
                      className="mt-0.5 h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{profileFormError}</span>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="detail-display-name" required>
                      {t.userDetail.displayNameLabel}
                    </FieldLabel>
                    <Input
                      id="detail-display-name"
                      value={displayName}
                      onChange={(event) => {
                        setDisplayName(event.target.value);
                        setProfileErrors((prev) => ({
                          ...prev,
                          displayName: undefined,
                        }));
                      }}
                      hasError={Boolean(profileErrors.displayName)}
                      aria-describedby={
                        profileErrors.displayName
                          ? "detail-display-name-error"
                          : undefined
                      }
                      disabled={!allowWrite || isSavingProfile}
                    />
                    {profileErrors.displayName ? (
                      <p
                        id="detail-display-name-error"
                        className="text-xs text-danger-text"
                      >
                        {profileErrors.displayName}
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="detail-timezone" required>
                      {t.userDetail.timezoneLabel}
                    </FieldLabel>
                    <Select
                      id="detail-timezone"
                      value={timezone}
                      onChange={(event) => {
                        setTimezone(event.target.value);
                        setProfileErrors((prev) => ({
                          ...prev,
                          timezone: undefined,
                        }));
                      }}
                      hasError={Boolean(profileErrors.timezone)}
                      aria-describedby={
                        profileErrors.timezone
                          ? "detail-timezone-error"
                          : undefined
                      }
                      disabled={!allowWrite || isSavingProfile}
                    >
                      {!TIMEZONE_OPTIONS.some((item) => item.value === timezone) ? (
                        <option value={timezone}>{timezone}</option>
                      ) : null}
                      {TIMEZONE_OPTIONS.map((tz) => (
                        <option key={tz.value} value={tz.value}>
                          {getLocalizedTimezoneLabel(tz.value, locale)}
                        </option>
                      ))}
                    </Select>
                    {profileErrors.timezone ? (
                      <p
                        id="detail-timezone-error"
                        className="text-xs text-danger-text"
                      >
                        {profileErrors.timezone}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <FieldLabel htmlFor="detail-avatar-url">
                    {t.userDetail.avatarUrlLabel} ({t.common.optional})
                  </FieldLabel>
                  <Input
                    id="detail-avatar-url"
                    type="url"
                    value={avatarUrl}
                    onChange={(event) => {
                      setAvatarUrl(event.target.value);
                      setProfileErrors((prev) => ({
                        ...prev,
                        avatarUrl: undefined,
                      }));
                    }}
                    placeholder={t.userDetail.avatarUrlPlaceholder}
                    hasError={Boolean(profileErrors.avatarUrl)}
                    aria-describedby={
                      profileErrors.avatarUrl
                        ? "detail-avatar-url-error"
                        : undefined
                    }
                    disabled={!allowWrite || isSavingProfile}
                  />
                  {profileErrors.avatarUrl ? (
                    <p
                      id="detail-avatar-url-error"
                      className="text-xs text-danger-text"
                    >
                      {profileErrors.avatarUrl}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="detail-bio">
                      {t.userDetail.bioLabel}
                    </FieldLabel>
                    <span className="text-[11px] text-ink-secondary tabular-mono">
                      {formatMessage(t.userDetail.bioCharCount, {
                        count: bio.length.toLocaleString(numberLocale),
                      })}
                    </span>
                  </div>
                  <Textarea
                    id="detail-bio"
                    value={bio}
                    onChange={(event) => {
                      setBio(event.target.value);
                      setProfileErrors((prev) => ({
                        ...prev,
                        bio: undefined,
                      }));
                    }}
                    maxLength={280}
                    hasError={Boolean(profileErrors.bio)}
                    aria-describedby={
                      profileErrors.bio ? "detail-bio-error" : undefined
                    }
                    disabled={!allowWrite || isSavingProfile}
                  />
                  {profileErrors.bio ? (
                    <p
                      id="detail-bio-error"
                      className="text-xs text-danger-text"
                    >
                      {profileErrors.bio}
                    </p>
                  ) : null}
                </div>

                {allowWrite ? (
                  <div className="flex flex-col gap-3 border-t border-hairline pt-4 sm:flex-row sm:items-end sm:justify-between">
                    <div className="flex-1 space-y-1.5">
                      <FieldLabel htmlFor="detail-edit-reason">
                        {t.common.reasonLabel} ({t.common.optional})
                      </FieldLabel>
                      <Input
                        id="detail-edit-reason"
                        value={editReason}
                        onChange={(event) => {
                          setEditReason(event.target.value);
                          setProfileErrors((prev) => ({
                            ...prev,
                            reason: undefined,
                          }));
                        }}
                        placeholder={t.common.reasonPlaceholder}
                        maxLength={200}
                        hasError={Boolean(profileErrors.reason)}
                        aria-describedby={
                          profileErrors.reason
                            ? "detail-edit-reason-error"
                            : undefined
                        }
                        disabled={isSavingProfile}
                      />
                      {profileErrors.reason ? (
                        <p
                          id="detail-edit-reason-error"
                          className="text-xs text-danger-text"
                        >
                          {profileErrors.reason}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      type="submit"
                      variant="accent"
                      size="md"
                      isLoading={isSavingProfile}
                      loadingText={t.common.saving}
                      className="shrink-0"
                    >
                      {t.userDetail.saveProfile}
                    </Button>
                  </div>
                ) : null}
              </form>
            </CardContent>
          </Card>

          {/* 4. 已关联外部身份（OAuth / OIDC 只读审计卡片） */}
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <div>
                <CardTitle>{t.userDetail.identitiesTitle}</CardTitle>
                <CardDescription>
                  {t.userDetail.identitiesSubtitle}
                </CardDescription>
              </div>
              <Badge variant="neutral" className="tabular-mono">
                {(detail.linkedIdentities?.length ?? 0).toLocaleString(
                  numberLocale
                )}
              </Badge>
            </CardHeader>
            <CardContent className="p-0">
              {!detail.linkedIdentities ||
              detail.linkedIdentities.length === 0 ? (
                <EmptyState
                  icon={Link2}
                  title={t.userDetail.identitiesEmpty}
                  className="py-10"
                />
              ) : (
                <>
                  {/* 桌面端外部身份表 */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                          <th className="px-5 py-3">
                            {t.userDetail.colProvider}
                          </th>
                          <th className="px-4 py-3">
                            {t.userDetail.colExternalId}
                          </th>
                          <th className="px-4 py-3">
                            {t.userDetail.colProviderEmail}
                          </th>
                          <th className="px-5 py-3 text-right">
                            {t.userDetail.colLinkedAt}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline">
                        {detail.linkedIdentities.map((identity) => (
                          <tr
                            key={identity.id}
                            className="transition-colors hover:bg-surface-subtle/40"
                          >
                            <td className="px-5 py-3">
                              <div className="flex items-center gap-2">
                                <Badge variant="outline">
                                  {getLocalizedOAuthProviderLabel(
                                    identity.provider,
                                    locale
                                  )}
                                </Badge>
                                {identity.displayName ? (
                                  <span className="truncate font-medium text-ink">
                                    {identity.displayName}
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-ink-secondary tabular-mono">
                              <span className="break-all">
                                {identity.providerAccountId}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-ink">
                                  {identity.providerEmail ?? "--"}
                                </span>
                                {identity.providerEmail ? (
                                  identity.emailVerified ? (
                                    <Badge variant="emerald">
                                      <CheckCircle2
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                      <span>{t.common.verified}</span>
                                    </Badge>
                                  ) : (
                                    <Badge variant="neutral">
                                      {t.common.unverified}
                                    </Badge>
                                  )
                                ) : null}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-5 py-3 text-right text-ink-secondary tabular-mono">
                              {formatDateTime(
                                identity.createdAt,
                                clientTimeZone,
                                locale
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* 移动端外部身份卡片 */}
                  <div className="divide-y divide-hairline md:hidden">
                    {detail.linkedIdentities.map((identity) => (
                      <div key={identity.id} className="space-y-2 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Badge variant="outline">
                              {getLocalizedOAuthProviderLabel(
                                identity.provider,
                                locale
                              )}
                            </Badge>
                            {identity.displayName ? (
                              <span className="text-sm font-medium text-ink">
                                {identity.displayName}
                              </span>
                            ) : null}
                          </div>
                          {identity.providerEmail ? (
                            identity.emailVerified ? (
                              <Badge variant="emerald">
                                <CheckCircle2
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                <span>{t.common.verified}</span>
                              </Badge>
                            ) : (
                              <Badge variant="neutral">
                                {t.common.unverified}
                              </Badge>
                            )
                          ) : null}
                        </div>
                        <div className="space-y-1 text-xs text-ink-secondary">
                          <p className="break-all tabular-mono">
                            {t.userDetail.colExternalId}:{" "}
                            {identity.providerAccountId}
                          </p>
                          <p>
                            {t.userDetail.colProviderEmail}:{" "}
                            {identity.providerEmail ?? "--"}
                          </p>
                          <p className="tabular-mono">
                            {t.userDetail.colLinkedAt}:{" "}
                            {formatDateTime(
                              identity.createdAt,
                              clientTimeZone,
                              locale
                            )}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* 5. 实时多端活跃会话表 */}
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <div>
                <CardTitle>{t.userDetail.sessionsTitle}</CardTitle>
                <CardDescription>{t.userDetail.sessionsSubtitle}</CardDescription>
              </div>
              <Badge variant="neutral" className="tabular-mono">
                {detail.activeSessions.length.toLocaleString(numberLocale)}
              </Badge>
            </CardHeader>
            <CardContent className="p-0">
              {detail.activeSessions.length === 0 ? (
                <EmptyState
                  icon={Monitor}
                  title={t.userDetail.sessionsEmpty}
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
                          <th className="px-4 py-3">
                            {t.userDetail.colExpiresAt}
                          </th>
                          {allowWrite ? (
                            <th className="px-5 py-3 text-right">
                              {t.common.actions}
                            </th>
                          ) : null}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline">
                        {detail.activeSessions.map((session) => (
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
                            {allowWrite ? (
                              <td className="px-5 py-3 text-right">
                                <Button
                                  type="button"
                                  variant="danger"
                                  size="sm"
                                  className="h-7 px-2.5 text-xs"
                                  onClick={() => setRevokeSessionTarget(session)}
                                >
                                  {t.userDetail.revokeSession}
                                </Button>
                              </td>
                            ) : null}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* 移动端会话卡片降级视图 */}
                  <div className="divide-y divide-hairline md:hidden">
                    {detail.activeSessions.map((session) => (
                      <div key={session.id} className="space-y-2.5 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <DeviceIcon deviceType={session.deviceType} />
                            <span className="truncate text-sm font-medium text-ink">
                              {getLocalizedDeviceLabel(
                                session.deviceLabel,
                                locale
                              )}
                            </span>
                          </div>
                          {allowWrite ? (
                            <Button
                              type="button"
                              variant="danger"
                              size="sm"
                              className="h-7 shrink-0 px-2.5 text-xs"
                              onClick={() => setRevokeSessionTarget(session)}
                            >
                              {t.userDetail.revokeSession}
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
                      </div>
                    ))}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* 5. 该用户近期安全审计日志 */}
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <div>
                <CardTitle>{t.userDetail.auditLogsTitle}</CardTitle>
                <CardDescription>
                  {t.userDetail.auditLogsSubtitle}
                </CardDescription>
              </div>
              <Link
                href={`/audit-logs?userId=${detail.user.id}`}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent-text hover:underline"
              >
                <span>{t.userDetail.viewUserAuditLogs}</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </CardHeader>
            <CardContent className="p-0">
              {detail.recentAuditLogs.length === 0 ? (
                <EmptyState
                  icon={ShieldAlert}
                  title={t.userDetail.auditLogsEmpty}
                  className="py-10"
                />
              ) : (
                <ul className="divide-y divide-hairline">
                  {detail.recentAuditLogs.map((log) => {
                    const visibleDetail = getLocalizedAuditDetail(
                      log.detail,
                      locale
                    );
                    return (
                      <li
                        key={log.id}
                        className="flex flex-col gap-1.5 px-5 py-3.5 transition-colors hover:bg-surface-subtle/40"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <OutcomeBadge status={log.status} />
                            <span className="text-sm font-medium text-ink">
                              {getLocalizedAuditEventLabel(
                                log.eventType,
                                locale
                              )}
                            </span>
                          </div>
                          <span className="text-[11px] text-ink-secondary tabular-mono">
                            {formatDateTime(log.createdAt, clientTimeZone, locale)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-secondary">
                          <span className="tabular-mono">{log.ipAddress}</span>
                          <span>·</span>
                          <span>
                            {getLocalizedDeviceLabel(log.deviceLabel, locale)}
                          </span>
                        </div>
                        {visibleDetail ? (
                          <p className="text-xs text-ink-secondary">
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

          {/* 启停账号确认弹窗 */}
          <ConfirmDialog
            open={statusDialogOpen}
            onClose={() => setStatusDialogOpen(false)}
            onConfirm={handleToggleStatus}
            isLoading={isUpdatingStatus}
            withReasonInput
            confirmVariant={
              detail.user.status === "active" ? "danger" : "accent"
            }
            title={
              detail.user.status === "active"
                ? t.userDetail.confirmDisableTitle
                : t.userDetail.confirmEnableTitle
            }
            description={formatMessage(
              detail.user.status === "active"
                ? t.userDetail.confirmDisableDesc
                : t.userDetail.confirmEnableDesc,
              { email: detail.user.email }
            )}
          />

          {/* 重置密码弹窗 */}
          <ResetUserPasswordModal
            open={resetPwdOpen}
            userId={detail.user.id}
            userEmail={detail.user.email}
            onClose={() => setResetPwdOpen(false)}
            onResetSuccess={() => void loadDetail()}
          />

          {/* 全端强踢二次确认 */}
          <ConfirmDialog
            open={revokeAllOpen}
            onClose={() => setRevokeAllOpen(false)}
            onConfirm={() => void handleRevokeAll()}
            isLoading={isRevokingAll}
            confirmVariant="danger"
            title={t.userDetail.confirmRevokeAllTitle}
            description={formatMessage(t.userDetail.confirmRevokeAllDesc, {
              email: detail.user.email,
            })}
          />

          {/* 单端强踢二次确认 */}
          <ConfirmDialog
            open={Boolean(revokeSessionTarget)}
            onClose={() => setRevokeSessionTarget(null)}
            onConfirm={() => void handleRevokeSingleSession()}
            isLoading={isRevokingSession}
            confirmVariant="danger"
            title={t.userDetail.confirmRevokeSessionTitle}
            description={
              revokeSessionTarget
                ? formatMessage(t.userDetail.confirmRevokeSessionDesc, {
                    device: getLocalizedDeviceLabel(
                      revokeSessionTarget.deviceLabel,
                      locale
                    ),
                    ip: revokeSessionTarget.ipAddress,
                  })
                : ""
            }
          />
        </>
      ) : null}
    </div>
  );
}
