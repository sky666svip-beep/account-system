"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Globe,
  LogOut,
  Monitor,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Tablet,
} from "lucide-react";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedDeviceLabel,
} from "@/lib/i18n";
import type {
  ActiveSessionItem,
  ActiveSessionsResult,
  ApiResponse,
  DeviceType,
  RevokeOtherSessionsResult,
  RevokeSessionResult,
} from "@/lib/types";
import { cn, formatDateTime } from "@/lib/utils";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useToast } from "@/components/ui/Toast";

interface ActiveSessionsPanelProps {
  data: ActiveSessionsResult | null;
  isLoading: boolean;
  error: string | null;
  timezone: string;
  onRefresh: () => void;
  onMutated: () => void;
}

const DEVICE_ICON_MAP: Record<
  DeviceType,
  React.ComponentType<{ className?: string }>
> = {
  desktop: Monitor,
  mobile: Smartphone,
  tablet: Tablet,
  unknown: Globe,
};

/** 多端活跃会话管理面板（双语 + 远程单设备下线 + 内联二次确认一键下线其他设备） */
export function ActiveSessionsPanel({
  data,
  isLoading,
  error,
  timezone,
  onRefresh,
  onMutated,
}: ActiveSessionsPanelProps) {
  const router = useRouter();
  const toast = useToast();
  const { locale, t } = useLocale();

  const [revokingId, setRevokingId] = React.useState<string | null>(null);
  const [confirmingRevokeOthers, setConfirmingRevokeOthers] =
    React.useState(false);
  const [isRevokingOthers, setIsRevokingOthers] = React.useState(false);

  const sessions = data?.sessions ?? [];
  const totalActive = data?.totalActive ?? sessions.length;
  const sessionVersion = data?.sessionVersion ?? 1;
  const otherSessionsCount = sessions.filter((item) => !item.isCurrent).length;

  React.useEffect(() => {
    if (otherSessionsCount === 0 && confirmingRevokeOthers) {
      setConfirmingRevokeOthers(false);
    }
  }, [otherSessionsCount, confirmingRevokeOthers]);

  React.useEffect(() => {
    if (!confirmingRevokeOthers) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isRevokingOthers) {
        setConfirmingRevokeOthers(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [confirmingRevokeOthers, isRevokingOthers]);

  const handleRevokeSingle = async (session: ActiveSessionItem) => {
    if (session.isCurrent || revokingId || isRevokingOthers) return;

    setRevokingId(session.id);
    try {
      const response = await fetch(
        `/api/account/sessions/${encodeURIComponent(session.id)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        }
      );

      if (response.status === 401) {
        router.replace("/login");
        router.refresh();
        return;
      }

      let payload: ApiResponse<RevokeSessionResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<RevokeSessionResult>;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || !payload.ok) {
        const message =
          payload && !payload.ok
            ? getLocalizedApiError(
                payload.error.code,
                payload.error.message,
                locale
              )
            : getLocalizedApiError("INTERNAL_ERROR", "", locale);
        toast.error(message);
        return;
      }

      toast.success(
        t.security.sessionRevokedToast,
        getLocalizedDeviceLabel(session.deviceLabel, locale)
      );
      onMutated();
    } catch {
      toast.error(t.common.networkError);
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeOthers = async () => {
    if (isRevokingOthers || otherSessionsCount === 0) return;

    setIsRevokingOthers(true);
    try {
      const response = await fetch("/api/account/sessions/revoke-others", {
        method: "POST",
        credentials: "same-origin",
      });

      if (response.status === 401) {
        router.replace("/login");
        router.refresh();
        return;
      }

      let payload: ApiResponse<RevokeOtherSessionsResult> | null = null;
      try {
        payload =
          (await response.json()) as ApiResponse<RevokeOtherSessionsResult>;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || !payload.ok) {
        const message =
          payload && !payload.ok
            ? getLocalizedApiError(
                payload.error.code,
                payload.error.message,
                locale
              )
            : getLocalizedApiError("INTERNAL_ERROR", "", locale);
        toast.error(message);
        return;
      }

      setConfirmingRevokeOthers(false);
      const revokedCount = payload.data.revokedCount;
      toast.success(
        revokedCount > 0
          ? formatMessage(t.security.otherSessionsRevokedToast, {
              count: revokedCount,
            })
          : t.security.otherSessionsNoneToast
      );
      onMutated();
      router.refresh();
    } catch {
      toast.error(t.common.networkError);
    } finally {
      setIsRevokingOthers(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="space-y-3 lg:col-span-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {t.security.sessionsTitle}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
            {t.security.sessionsDesc}
          </p>
        </div>

        <div className="rounded-lg border border-hairline bg-surface p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.statActiveDevicesLabel}
            </span>
            <span className="font-medium text-ink tabular-mono">
              {totalActive} {t.security.statActiveDevicesUnit}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.statSessionVersionPrefix}
            </span>
            <span className="font-medium text-accent-text tabular-mono">
              v{sessionVersion}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.statSessionProtectionLabel}
            </span>
            <span className="font-medium text-ink">
              {t.security.statDevicesProtected}
            </span>
          </div>
        </div>
      </div>

      <div className="lg:col-span-8">
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-hairline bg-canvas/50 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold tracking-wider text-ink-secondary uppercase">
                {t.security.sessionsTitle}
              </h3>
              <Badge variant="neutral" className="tabular-mono">
                {sessions.length}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {otherSessionsCount > 0 ? (
                confirmingRevokeOthers ? (
                  <div
                    role="alertdialog"
                    aria-label={t.security.revokeOthersConfirmTitle}
                    className="flex flex-wrap items-center gap-2 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1.5"
                  >
                    <span className="flex items-center gap-1.5 text-xs font-medium text-danger-text">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{t.security.revokeOthersConfirmTitle}</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        onClick={() => void handleRevokeOthers()}
                        isLoading={isRevokingOthers}
                        loadingText={t.security.revokeOthersProcessing}
                        className="h-7 px-2.5"
                      >
                        {t.security.revokeOthersConfirmBtn}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setConfirmingRevokeOthers(false)}
                        disabled={isRevokingOthers}
                        className="h-7 px-2.5"
                      >
                        {t.common.cancel}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => setConfirmingRevokeOthers(true)}
                    disabled={isLoading || Boolean(revokingId)}
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.security.revokeOthers}</span>
                  </Button>
                )
              ) : null}

              <Button
                type="button"
                variant="secondary"
                size="icon"
                onClick={onRefresh}
                disabled={isLoading || isRevokingOthers}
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
          </div>

          {isLoading && !data ? (
            <div className="divide-y divide-hairline" aria-hidden="true">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-4 p-5"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="h-10 w-10 shrink-0 animate-pulse rounded-md bg-surface-subtle" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="h-4 w-40 animate-pulse rounded bg-surface-subtle" />
                      <div className="h-3 w-64 max-w-full animate-pulse rounded bg-surface-subtle" />
                    </div>
                  </div>
                  <div className="h-8 w-16 shrink-0 animate-pulse rounded-md bg-surface-subtle" />
                </div>
              ))}
            </div>
          ) : error && !data ? (
            <div className="flex flex-col items-center justify-center gap-3 px-5 py-10 text-center">
              <div className="flex h-9 w-9 items-center justify-center rounded-md border border-danger-border bg-danger-soft text-danger-text">
                <AlertCircle className="h-4 w-4" aria-hidden="true" />
              </div>
              <p className="text-sm text-ink-secondary">{error}</p>
              <Button type="button" variant="secondary" size="sm" onClick={onRefresh}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.common.retry}</span>
              </Button>
            </div>
          ) : sessions.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm font-medium text-ink">
                {t.security.sessionsEmpty}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-hairline">
              {sessions.map((session) => {
                const Icon =
                  DEVICE_ICON_MAP[session.deviceType] ?? DEVICE_ICON_MAP.unknown;
                const isRowRevoking = revokingId === session.id;
                const localizedDevice = getLocalizedDeviceLabel(
                  session.deviceLabel,
                  locale
                );

                return (
                  <li
                    key={session.id}
                    className="flex flex-col gap-3 px-5 py-4 transition-colors duration-150 hover:bg-canvas/40 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div
                        className={cn(
                          "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border",
                          session.isCurrent
                            ? "border-accent-border bg-accent-soft text-accent-text"
                            : "border-hairline bg-surface-subtle text-ink-secondary"
                        )}
                        aria-hidden="true"
                      >
                        <Icon className="h-4 w-4" />
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {localizedDevice}
                          </span>
                          {session.isCurrent ? (
                            <Badge variant="emerald" dot>
                              {t.security.currentDeviceBadge}
                            </Badge>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-secondary tabular-mono">
                          <span>
                            {t.security.sessionIpLabel} · {session.ipAddress}
                          </span>
                          <span>
                            {t.security.sessionLastActiveLabel} ·{" "}
                            {formatDateTime(session.lastActiveAt, timezone, locale)}
                          </span>
                          <span>
                            {t.security.sessionCreatedLabel} ·{" "}
                            {formatDateTime(session.createdAt, timezone, locale)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {!session.isCurrent ? (
                      <div className="shrink-0 self-start sm:self-center">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleRevokeSingle(session)}
                          isLoading={isRowRevoking}
                          loadingText={t.security.revokingOne}
                          disabled={
                            isRevokingOthers ||
                            (Boolean(revokingId) && !isRowRevoking)
                          }
                          className="hover:border-danger-border hover:bg-danger-soft hover:text-danger-text"
                          aria-label={`${t.security.revokeOne} ${localizedDevice}`}
                        >
                          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t.security.revokeOne}</span>
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
