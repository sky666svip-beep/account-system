"use client";

import * as React from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  Lock,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { AdminSystemStatus } from "@account-system/shared/types";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  useClientTimeZone,
} from "@account-system/shared/ui";
import { formatDateTime } from "@account-system/shared/utils";
import {
  AdminApiError,
  adminFetch,
  isAbortError,
  type AdminCleanupResult,
} from "@/lib/api-client";
import {
  formatMessage,
  formatUptime,
  getLocalizedApiError,
  getLocalizedPreflightMessage,
} from "@/lib/i18n";
import { canTriggerSystemCleanup } from "@/lib/rbac";
import { useAdminSession } from "@/components/layout/AdminSessionContext";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ErrorBanner } from "@/components/ui/EmptyState";
import { ServiceHealthBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";

/** 系统监控、表体量统计、安全预检清单与历史数据分批清理页 */
export default function SystemPage() {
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
  const allowCleanup = canTriggerSystemCleanup(admin?.role);

  const [status, setStatus] = React.useState<AdminSystemStatus | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [cleanupDialogOpen, setCleanupDialogOpen] = React.useState(false);
  const [isCleaning, setIsCleaning] = React.useState(false);
  const [lastCleanup, setLastCleanup] =
    React.useState<AdminCleanupResult | null>(null);

  const loadSystem = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    try {
      const data = await adminFetch<AdminSystemStatus>("/api/admin/system", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStatus(data);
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
    void loadSystem();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadSystem]);

  const handleTriggerCleanup = async () => {
    if (!allowCleanup || isCleaning) return;
    setIsCleaning(true);
    try {
      const data = await adminFetch<{
        result: AdminCleanupResult;
        message: string;
      }>("/api/admin/system/cleanup", {
        method: "POST",
        body: {},
      });
      setLastCleanup(data.result);
      toast.success(t.system.cleanupSuccessToast);
      setCleanupDialogOpen(false);
      await loadSystem();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsCleaning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.system.title}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">{t.system.subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          {status ? (
            <Badge
              variant={status.health.status === "ok" ? "emerald" : "warning"}
              dot
            >
              {status.health.status === "ok"
                ? t.common.statusOnline
                : t.common.statusDegraded}
            </Badge>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadSystem()}
            isLoading={isLoading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.common.refresh}</span>
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadSystem()} />
      ) : null}

      {isLoading && !status ? (
        <div className="space-y-4" aria-hidden="true">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card className="h-32 animate-pulse bg-surface-subtle/40" />
            <Card className="h-32 animate-pulse bg-surface-subtle/40" />
          </div>
          <Card className="h-44 animate-pulse bg-surface-subtle/40" />
        </div>
      ) : status ? (
        <>
          {/* 1. DB / Redis 实时健康探针与延迟 */}
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <div>
                <CardTitle>{t.system.probesTitle}</CardTitle>
                <CardDescription>{t.system.probesSubtitle}</CardDescription>
              </div>
              <span className="text-xs text-ink-secondary tabular-mono">
                {t.system.uptimeLabel}:{" "}
                <strong className="font-medium text-ink">
                  {formatUptime(status.runtime.uptimeSeconds, locale)}
                </strong>
              </span>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-hairline bg-canvas p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database
                      className="h-4 w-4 text-accent"
                      aria-hidden="true"
                    />
                    <span className="text-sm font-medium text-ink">
                      {t.system.dbLabel}
                    </span>
                  </div>
                  <ServiceHealthBadge health={status.health.db} />
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-ink-secondary">{t.system.modeLabel}</p>
                    <p className="mt-1 font-medium text-ink tabular-mono uppercase">
                      {status.health.mode.db}
                    </p>
                  </div>
                  <div>
                    <p className="text-ink-secondary">
                      {t.system.latencyLabel}
                    </p>
                    <p className="mt-1 font-medium text-ink tabular-mono">
                      {status.health.latencyMs?.db !== undefined
                        ? `${status.health.latencyMs.db.toLocaleString(numberLocale)} ${t.common.msUnit}`
                        : "--"}
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-hairline bg-canvas p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Server
                      className="h-4 w-4 text-accent"
                      aria-hidden="true"
                    />
                    <span className="text-sm font-medium text-ink">
                      {t.system.redisLabel}
                    </span>
                  </div>
                  <ServiceHealthBadge health={status.health.redis} />
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-ink-secondary">{t.system.modeLabel}</p>
                    <p className="mt-1 font-medium text-ink tabular-mono uppercase">
                      {status.health.mode.redis}
                    </p>
                  </div>
                  <div>
                    <p className="text-ink-secondary">
                      {t.system.latencyLabel}
                    </p>
                    <p className="mt-1 font-medium text-ink tabular-mono">
                      {status.health.latencyMs?.redis !== undefined
                        ? `${status.health.latencyMs.redis.toLocaleString(numberLocale)} ${t.common.msUnit}`
                        : "--"}
                    </p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* 2. 9 张核心表体量与活跃/死信状态统计网格 */}
          <Card>
            <CardHeader>
              <CardTitle>{t.system.tablesTitle}</CardTitle>
              <CardDescription>{t.system.tablesSubtitle}</CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[
                {
                  label: t.system.tableUsers,
                  count: status.tables.users,
                },
                {
                  label: t.system.tableUserSessions,
                  count: status.tables.userSessions,
                  sub: formatMessage(t.system.activeSessionsTag, {
                    count:
                      status.tables.activeUserSessions.toLocaleString(
                        numberLocale
                      ),
                  }),
                  subVariant: "emerald" as const,
                },
                {
                  label: t.system.tableSecurityAuditLogs,
                  count: status.tables.securityAuditLogs,
                },
                {
                  label: t.system.tableUserIdentities,
                  count: status.tables.userIdentities ?? 0,
                },
                {
                  label: t.system.tableWebhookEndpoints,
                  count: status.tables.webhookEndpoints ?? 0,
                },
                {
                  label: t.system.tableWebhookDeliveries,
                  count: status.tables.webhookDeliveries ?? 0,
                  sub: formatMessage(t.system.deadLetterTag, {
                    count: (
                      status.tables.deadLetterWebhookDeliveries ?? 0
                    ).toLocaleString(numberLocale),
                  }),
                  subVariant:
                    (status.tables.deadLetterWebhookDeliveries ?? 0) > 0
                      ? ("danger" as const)
                      : ("neutral" as const),
                },
                {
                  label: t.system.tableAdminUsers,
                  count: status.tables.adminUsers,
                },
                {
                  label: t.system.tableAdminSessions,
                  count: status.tables.adminSessions,
                  sub: formatMessage(t.system.activeSessionsTag, {
                    count:
                      status.tables.activeAdminSessions.toLocaleString(
                        numberLocale
                      ),
                  }),
                  subVariant: "emerald" as const,
                },
                {
                  label: t.system.tableAdminAuditLogs,
                  count: status.tables.adminAuditLogs,
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-md border border-hairline bg-canvas px-4 py-3.5"
                >
                  <p className="truncate text-xs text-ink-secondary">
                    {item.label}
                  </p>
                  <div className="mt-2 flex items-baseline justify-between gap-2">
                    <span className="text-2xl font-semibold tracking-tight text-ink tabular-mono">
                      {item.count.toLocaleString(numberLocale)}
                    </span>
                    {item.sub ? (
                      <Badge
                        variant={item.subVariant ?? "emerald"}
                        className="tabular-mono"
                      >
                        {item.sub}
                      </Badge>
                    ) : null}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* 3. 脱敏运行时参数 + 安全基线预检清单 */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            {/* 脱敏运行时参数与云原生端点状态 */}
            <Card>
              <CardHeader>
                <CardTitle>{t.system.runtimeTitle}</CardTitle>
                <CardDescription>{t.system.runtimeSubtitle}</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <dl className="divide-y divide-hairline text-xs">
                  {[
                    {
                      k: t.system.nodeVersion,
                      v: status.runtime.nodeVersion,
                    },
                    {
                      k: t.system.nodeEnv,
                      v: status.runtime.nodeEnv,
                    },
                    {
                      k: t.system.cacheKeyPrefix,
                      v: status.runtime.cacheKeyPrefix,
                    },
                    {
                      k: t.system.sessionRetention,
                      v: `${status.runtime.sessionRetentionDays.toLocaleString(numberLocale)} ${t.common.daysUnit}`,
                    },
                    {
                      k: t.system.auditLogRetention,
                      v: `${status.runtime.auditLogRetentionDays.toLocaleString(numberLocale)} ${t.common.daysUnit}`,
                    },
                    {
                      k: t.system.adminAuditLogRetention,
                      v: `${status.runtime.adminAuditLogRetentionDays.toLocaleString(numberLocale)} ${t.common.daysUnit}`,
                    },
                    {
                      k: t.system.webhookDeliveryRetention,
                      v:
                        status.runtime.webhookDeliveryRetentionDays !== undefined
                          ? `${status.runtime.webhookDeliveryRetentionDays.toLocaleString(numberLocale)} ${t.common.daysUnit}`
                          : "--",
                    },
                  ].map((row) => (
                    <div
                      key={row.k}
                      className="flex items-center justify-between gap-4 px-5 py-3"
                    >
                      <dt className="text-ink-secondary">{row.k}</dt>
                      <dd className="font-medium text-ink tabular-mono">
                        {row.v}
                      </dd>
                    </div>
                  ))}
                </dl>

                {/* 云原生探针与指标端点状态摘要（零密钥泄露） */}
                <div className="border-t border-hairline px-5 py-4">
                  <p className="text-xs font-semibold text-ink">
                    {t.system.cloudEndpointsTitle}
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    {t.system.cloudEndpointsSubtitle}
                  </p>
                  <div className="mt-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-3 rounded-md border border-hairline bg-canvas px-3 py-2">
                      <span className="font-medium text-ink tabular-mono">
                        {t.system.probeLiveLabel}
                      </span>
                      <Badge variant="emerald" dot>
                        {t.system.probeAlwaysOn}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-hairline bg-canvas px-3 py-2">
                      <span className="font-medium text-ink tabular-mono">
                        {t.system.probeReadyLabel}
                      </span>
                      <Badge
                        variant={
                          status.health.status === "ok" ? "emerald" : "warning"
                        }
                        dot
                      >
                        {status.health.status === "ok"
                          ? t.common.statusOnline
                          : t.common.statusDegraded}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-hairline bg-canvas px-3 py-2">
                      <span className="font-medium text-ink tabular-mono">
                        {t.system.probeMetricsLabel}
                      </span>
                      <Badge
                        variant={
                          status.runtime.metricsEnabled ? "emerald" : "neutral"
                        }
                        dot
                      >
                        {status.runtime.metricsEnabled
                          ? t.system.probeMetricsEnabled
                          : t.system.probeMetricsDisabled}
                      </Badge>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* 安全基线预检清单 */}
            <Card>
              <CardHeader className="flex-row items-start justify-between gap-3">
                <div>
                  <CardTitle>{t.system.preflightTitle}</CardTitle>
                  <CardDescription>
                    {t.system.preflightSubtitle}
                  </CardDescription>
                </div>
                <Badge
                  variant={
                    status.preflight.errorCount > 0
                      ? "danger"
                      : status.preflight.warningCount > 0
                        ? "warning"
                        : "emerald"
                  }
                  dot
                >
                  {status.preflight.ok && status.preflight.warningCount === 0
                    ? t.system.preflightPassed
                    : t.system.preflightAttention}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs tabular-mono">
                  <Badge variant="neutral">
                    {status.preflight.isProduction
                      ? t.system.preflightEnvProd
                      : t.system.preflightEnvDev}
                  </Badge>
                  <Badge
                    variant={
                      status.preflight.errorCount > 0 ? "danger" : "neutral"
                    }
                  >
                    {formatMessage(t.system.preflightErrorsCount, {
                      count: status.preflight.errorCount.toLocaleString(
                        numberLocale
                      ),
                    })}
                  </Badge>
                  <Badge
                    variant={
                      status.preflight.warningCount > 0 ? "warning" : "neutral"
                    }
                  >
                    {formatMessage(t.system.preflightWarningsCount, {
                      count: status.preflight.warningCount.toLocaleString(
                        numberLocale
                      ),
                    })}
                  </Badge>
                </div>

                {status.preflight.errors.length === 0 &&
                status.preflight.warnings.length === 0 ? (
                  <div className="flex items-center gap-2.5 rounded-md border border-accent-border bg-accent-soft px-3.5 py-3 text-xs text-accent-text">
                    <CheckCircle2
                      className="h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{t.system.preflightEmpty}</span>
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {status.preflight.errors.map((item, idx) => (
                      <li
                        key={`${item.code}-${item.field}-${idx}`}
                        className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger-text"
                      >
                        <AlertCircle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="font-medium tabular-mono">
                            [{item.field}] {item.code}
                          </p>
                          <p className="mt-0.5 opacity-90">
                            {getLocalizedPreflightMessage(
                              item.code,
                              item.message,
                              locale
                            )}
                          </p>
                        </div>
                      </li>
                    ))}
                    {status.preflight.warnings.map((item, idx) => (
                      <li
                        key={`${item.code}-${item.field}-${idx}`}
                        className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-3.5 py-2.5 text-xs text-warning-text"
                      >
                        <AlertTriangle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="font-medium tabular-mono">
                            [{item.field}] {item.code}
                          </p>
                          <p className="mt-0.5 opacity-90">
                            {getLocalizedPreflightMessage(
                              item.code,
                              item.message,
                              locale
                            )}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <p className="text-[11px] text-ink-secondary tabular-mono">
                  {t.system.checkedAtLabel}:{" "}
                  {formatDateTime(status.preflight.checkedAt, clientTimeZone, locale)}
                </p>
              </CardContent>
            </Card>
          </div>

          {/* 4. super_admin 专属手动历史数据分批清理 */}
          <Card>
            <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>{t.system.cleanupTitle}</CardTitle>
                <CardDescription>{t.system.cleanupSubtitle}</CardDescription>
              </div>
              {allowCleanup ? (
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  onClick={() => setCleanupDialogOpen(true)}
                  isLoading={isCleaning}
                  loadingText={t.system.cleanupRunning}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.system.cleanupButton}</span>
                </Button>
              ) : (
                <div className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-canvas px-3 py-1.5 text-xs text-ink-secondary">
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.system.cleanupSuperAdminOnly}</span>
                </div>
              )}
            </CardHeader>

            {lastCleanup ? (
              <CardContent className="border-t border-hairline">
                <div className="flex items-center gap-2 text-xs font-medium text-accent-text">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>{t.system.cleanupLastResultTitle}</span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  <div className="rounded-md border border-hairline bg-canvas px-3 py-2.5">
                    <p className="text-[11px] text-ink-secondary">
                      {t.system.cleanupDeletedUserSessions}
                    </p>
                    <p className="mt-1 text-lg font-semibold text-ink tabular-mono">
                      {lastCleanup.deletedSessions.toLocaleString(numberLocale)}
                    </p>
                  </div>
                  <div className="rounded-md border border-hairline bg-canvas px-3 py-2.5">
                    <p className="text-[11px] text-ink-secondary">
                      {t.system.cleanupDeletedAuditLogs}
                    </p>
                    <p className="mt-1 text-lg font-semibold text-ink tabular-mono">
                      {lastCleanup.deletedAuditLogs.toLocaleString(numberLocale)}
                    </p>
                  </div>
                  <div className="rounded-md border border-hairline bg-canvas px-3 py-2.5">
                    <p className="text-[11px] text-ink-secondary">
                      {t.system.cleanupDeletedAdminSessions}
                    </p>
                    <p className="mt-1 text-lg font-semibold text-ink tabular-mono">
                      {lastCleanup.deletedAdminSessions.toLocaleString(
                        numberLocale
                      )}
                    </p>
                  </div>
                  <div className="rounded-md border border-hairline bg-canvas px-3 py-2.5">
                    <p className="text-[11px] text-ink-secondary">
                      {t.system.cleanupDeletedAdminAuditLogs}
                    </p>
                    <p className="mt-1 text-lg font-semibold text-ink tabular-mono">
                      {lastCleanup.deletedAdminAuditLogs.toLocaleString(
                        numberLocale
                      )}
                    </p>
                  </div>
                  <div className="rounded-md border border-hairline bg-canvas px-3 py-2.5">
                    <p className="text-[11px] text-ink-secondary">
                      {t.system.cleanupDeletedWebhookDeliveries}
                    </p>
                    <p className="mt-1 text-lg font-semibold text-ink tabular-mono">
                      {(
                        lastCleanup.deletedWebhookDeliveries ?? 0
                      ).toLocaleString(numberLocale)}
                    </p>
                  </div>
                </div>
                {lastCleanup.truncated ? (
                  <p className="mt-3 flex items-center gap-1.5 text-xs text-warning-text">
                    <AlertTriangle
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{t.system.cleanupTruncatedHint}</span>
                  </p>
                ) : null}
              </CardContent>
            ) : null}
          </Card>

          <ConfirmDialog
            open={cleanupDialogOpen}
            onClose={() => setCleanupDialogOpen(false)}
            onConfirm={() => void handleTriggerCleanup()}
            isLoading={isCleaning}
            confirmVariant="danger"
            title={t.system.cleanupConfirmTitle}
            description={t.system.cleanupConfirmDesc}
          />
        </>
      ) : null}
    </div>
  );
}
