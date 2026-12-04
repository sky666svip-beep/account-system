"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  FileClock,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { formatMessage, getLocalizedApiError } from "@/lib/i18n";
import type {
  ActiveSessionsResult,
  ApiResponse,
  UserIdentitiesResult,
} from "@account-system/shared/types";
import { useLocale } from "@/components/layout/LocaleProvider";
import { useDashboardAccount } from "@/components/dashboard/DashboardAccountContext";
import { ActiveSessionsPanel } from "@/components/dashboard/ActiveSessionsPanel";
import {
  ChangePasswordForm,
  ChangePasswordSkeleton,
} from "@/components/dashboard/ChangePasswordForm";
import { LinkedIdentitiesPanel } from "@/components/dashboard/LinkedIdentitiesPanel";
import {
  SecurityAuditLogsPanel,
  type AuditLogSummary,
} from "@/components/dashboard/SecurityAuditLogsPanel";
import { Badge, Button, Card } from "@account-system/shared/ui";
import { useToast } from "@/components/ui/Toast";

function SecurityPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { locale, t } = useLocale();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const { account, isLoading, error, refreshAccount } = useDashboardAccount();

  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const [sessionsData, setSessionsData] =
    React.useState<ActiveSessionsResult | null>(null);
  const [sessionsLoading, setSessionsLoading] = React.useState(true);
  const [sessionsError, setSessionsError] = React.useState<string | null>(null);

  const [identitiesData, setIdentitiesData] =
    React.useState<UserIdentitiesResult | null>(null);
  const [identitiesLoading, setIdentitiesLoading] = React.useState(true);
  const [identitiesError, setIdentitiesError] = React.useState<string | null>(
    null
  );

  const [oauthBannerError, setOauthBannerError] = React.useState<string | null>(
    null
  );
  const [auditRefreshKey, setAuditRefreshKey] = React.useState(0);
  const [auditSummary, setAuditSummary] = React.useState<AuditLogSummary>({
    total: 0,
    recentFailures: 0,
    isLoaded: false,
  });

  const sessionsAbortRef = React.useRef<AbortController | null>(null);
  const identitiesAbortRef = React.useRef<AbortController | null>(null);

  const fetchSessions = React.useCallback(async () => {
    sessionsAbortRef.current?.abort();
    const controller = new AbortController();
    sessionsAbortRef.current = controller;

    setSessionsLoading(true);
    setSessionsError(null);

    try {
      const response = await fetch("/api/account/sessions", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      if (response.status === 401) {
        router.replace("/login");
        router.refresh();
        return;
      }

      let payload: ApiResponse<ActiveSessionsResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<ActiveSessionsResult>;
      } catch (parseErr) {
        if (parseErr instanceof Error && parseErr.name === "AbortError") {
          return;
        }
        payload = null;
      }

      if (controller.signal.aborted) return;

      if (!response.ok || !payload || !payload.ok) {
        setSessionsError(
          payload && !payload.ok
            ? getLocalizedApiError(
                payload.error.code,
                payload.error.message,
                localeRef.current
              )
            : dictRef.current.security.loadSessionsError
        );
        return;
      }

      setSessionsData(payload.data);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setSessionsError(dictRef.current.common.networkError);
    } finally {
      if (sessionsAbortRef.current === controller) {
        setSessionsLoading(false);
      }
    }
  }, [router]);

  const fetchIdentities = React.useCallback(async () => {
    identitiesAbortRef.current?.abort();
    const controller = new AbortController();
    identitiesAbortRef.current = controller;

    setIdentitiesLoading(true);
    setIdentitiesError(null);

    try {
      const response = await fetch("/api/account/identities", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      if (response.status === 401) {
        router.replace("/login");
        router.refresh();
        return;
      }

      let payload: ApiResponse<UserIdentitiesResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<UserIdentitiesResult>;
      } catch (parseErr) {
        if (parseErr instanceof Error && parseErr.name === "AbortError") {
          return;
        }
        payload = null;
      }

      if (controller.signal.aborted) return;

      if (!response.ok || !payload || !payload.ok) {
        setIdentitiesError(
          payload && !payload.ok
            ? getLocalizedApiError(
                payload.error.code,
                payload.error.message,
                localeRef.current
              )
            : dictRef.current.security.loadIdentitiesError
        );
        return;
      }

      setIdentitiesData(payload.data);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setIdentitiesError(dictRef.current.common.networkError);
    } finally {
      if (identitiesAbortRef.current === controller) {
        setIdentitiesLoading(false);
      }
    }
  }, [router]);

  React.useEffect(() => {
    if (!account) return;
    void fetchSessions();
    void fetchIdentities();
    return () => {
      sessionsAbortRef.current?.abort();
      identitiesAbortRef.current?.abort();
    };
  }, [account, fetchSessions, fetchIdentities]);

  // 处理第三方绑定回调回跳的状态查询参数（?oauth_linked= / ?oauth_error=）
  const oauthLinkedParam = searchParams.get("oauth_linked");
  const oauthErrorParam = searchParams.get("oauth_error");

  React.useEffect(() => {
    if (!oauthLinkedParam && !oauthErrorParam) return;

    if (oauthLinkedParam) {
      const displayName =
        oauthLinkedParam === "github"
          ? "GitHub"
          : oauthLinkedParam === "google"
            ? "Google"
            : oauthLinkedParam.toUpperCase();
      toast.success(
        formatMessage(dictRef.current.security.identitiesLinkedToast, {
          provider: displayName,
        })
      );
      setOauthBannerError(null);
      void fetchIdentities();
      setAuditRefreshKey((prev) => prev + 1);
    }

    if (oauthErrorParam) {
      const localizedError = getLocalizedApiError(
        oauthErrorParam,
        "",
        localeRef.current
      );
      setOauthBannerError(localizedError);
      toast.error(localizedError);
    }

    router.replace("/dashboard/security");
  }, [oauthLinkedParam, oauthErrorParam, router, toast, fetchIdentities]);

  const handleSecurityMutated = React.useCallback(() => {
    void fetchSessions();
    void fetchIdentities();
    setAuditRefreshKey((prev) => prev + 1);
  }, [fetchSessions, fetchIdentities]);

  const handleAuditSummaryChange = React.useCallback(
    (summary: AuditLogSummary) => {
      setAuditSummary(summary);
    },
    []
  );

  if (isLoading && !account) {
    return (
      <div className="space-y-8" aria-busy="true" aria-label={t.common.loading}>
        <div className="space-y-2">
          <div className="h-7 w-32 animate-pulse rounded bg-surface-subtle" />
          <div className="h-4 w-80 max-w-full animate-pulse rounded bg-surface-subtle" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3" aria-hidden="true">
          {[0, 1, 2].map((idx) => (
            <Card key={idx} className="flex min-h-[124px] flex-col justify-between p-5">
              <div className="h-3.5 w-20 animate-pulse rounded bg-surface-subtle" />
              <div className="h-7 w-24 animate-pulse rounded bg-surface-subtle" />
              <div className="h-3 w-40 animate-pulse rounded bg-surface-subtle" />
            </Card>
          ))}
        </div>
        <div className="border-t border-hairline pt-8">
          <ChangePasswordSkeleton />
        </div>
      </div>
    );
  }

  if (!account) {
    return (
      <Card className="mx-auto max-w-lg p-6 text-center">
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md border border-danger-border bg-danger-soft text-danger-text">
          <AlertCircle className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-base font-semibold tracking-tight text-ink">
          {t.dashboard.loadAccountError}
        </h1>
        <p className="mt-1.5 text-sm text-ink-secondary">
          {error ?? t.dashboard.loadAccountError}
        </p>
        <div className="mt-5 flex justify-center">
          <Button
            variant="primary"
            size="sm"
            onClick={() => void refreshAccount()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.common.retry}</span>
          </Button>
        </div>
      </Card>
    );
  }

  const totalActive = sessionsData?.totalActive ?? 0;
  const sessionVersion = sessionsData?.sessionVersion ?? 1;
  const shouldShowIdentitiesSection =
    Boolean(identitiesError) ||
    (identitiesData !== null &&
      (identitiesData.identities.length > 0 ||
        identitiesData.availableProviders.length > 0));

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            {t.security.pageTitle}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {t.security.pageSubtitle}
          </p>
        </div>

        <Badge variant="emerald" className="self-start sm:self-auto px-2.5 py-1">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.security.statProtectionAlgo}</span>
        </Badge>
      </div>

      {oauthBannerError ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-md border border-danger-border bg-danger-soft px-4 py-3 text-xs leading-relaxed text-danger-text"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{oauthBannerError}</span>
          </div>
          <button
            type="button"
            onClick={() => setOauthBannerError(null)}
            className="shrink-0 text-xs font-medium underline hover:opacity-80"
          >
            {t.common.close}
          </button>
        </div>
      ) : null}

      {/* 顶部安全态势摘要栏（3 列响应式卡片） */}
      <section aria-label={t.security.pageTitle} className="space-y-3">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* 1. 活跃设备数 */}
          <Card className="flex min-h-[124px] flex-col justify-between p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">
                {t.security.statActiveDevicesLabel}
              </span>
              <MonitorSmartphone
                className="h-4 w-4 text-ink-secondary"
                aria-hidden="true"
              />
            </div>

            {sessionsLoading && !sessionsData ? (
              <div className="mt-3 h-7 w-20 animate-pulse rounded bg-surface-subtle" />
            ) : (
              <div className="mt-3 flex items-center justify-between gap-2">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-2xl font-semibold tracking-tight text-ink tabular-mono">
                    {totalActive.toLocaleString(numberLocale)}
                  </span>
                  <span className="text-xs text-ink-secondary">
                    {t.security.statActiveDevicesUnit}
                  </span>
                </div>
                <Badge variant="emerald" dot>
                  {t.common.statusOnline}
                </Badge>
              </div>
            )}

            <p className="mt-3 truncate text-xs text-ink-secondary">
              {sessionsLoading && !sessionsData
                ? t.common.loading
                : t.security.statDevicesProtected}
            </p>
          </Card>

          {/* 2. 当前会话保护 */}
          <Card className="flex min-h-[124px] flex-col justify-between p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">
                {t.security.statSessionProtectionLabel}
              </span>
              <ShieldCheck
                className="h-4 w-4 text-ink-secondary"
                aria-hidden="true"
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Badge variant="emerald" dot className="px-2.5 py-1">
                Argon2id
              </Badge>
              <Badge variant="neutral" className="px-2 py-1 tabular-mono">
                v{sessionVersion}
              </Badge>
            </div>

            <p className="mt-3 truncate text-xs text-ink-secondary">
              {t.security.statProtectionAlgo}
            </p>
          </Card>

          {/* 3. 近期安全审计计数 */}
          <Card className="flex min-h-[124px] flex-col justify-between p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">
                {t.security.statRecentAuditsLabel}
              </span>
              <FileClock
                className="h-4 w-4 text-ink-secondary"
                aria-hidden="true"
              />
            </div>

            {!auditSummary.isLoaded ? (
              <div className="mt-3 h-7 w-20 animate-pulse rounded bg-surface-subtle" />
            ) : (
              <div className="mt-3 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold tracking-tight text-ink tabular-mono">
                  {auditSummary.total.toLocaleString(numberLocale)}
                </span>
                <span className="text-xs text-ink-secondary">
                  {t.security.statRecentAuditsUnit}
                </span>
              </div>
            )}

            {auditSummary.recentFailures > 0 ? (
              <p className="mt-3 flex items-center gap-1.5 truncate text-xs font-medium text-danger-text">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {formatMessage(t.security.statFailedLoginAlert, {
                    count: auditSummary.recentFailures.toLocaleString(numberLocale),
                  })}
                </span>
              </p>
            ) : (
              <p className="mt-3 truncate text-xs text-ink-secondary">
                {auditSummary.isLoaded
                  ? t.security.statNoFailedLogins
                  : t.common.loading}
              </p>
            )}
          </Card>
        </div>
      </section>

      <section
        id="sessions"
        aria-label={t.security.sessionsTitle}
        className="scroll-mt-20 border-t border-hairline pt-8"
      >
        <ActiveSessionsPanel
          data={sessionsData}
          isLoading={sessionsLoading}
          error={sessionsError}
          timezone={account.timezone}
          onRefresh={() => void fetchSessions()}
          onMutated={handleSecurityMutated}
        />
      </section>

      {shouldShowIdentitiesSection ? (
        <section
          id="identities"
          aria-label={t.security.identitiesTitle}
          className="scroll-mt-20 border-t border-hairline pt-8"
        >
          <LinkedIdentitiesPanel
            data={identitiesData}
            isLoading={identitiesLoading}
            error={identitiesError}
            timezone={account.timezone}
            onRefresh={() => void fetchIdentities()}
            onMutated={handleSecurityMutated}
          />
        </section>
      ) : null}

      <section
        id="password"
        aria-label={t.security.passwordTitle}
        className="scroll-mt-20 border-t border-hairline pt-8"
      >
        <ChangePasswordForm
          account={account}
          hasPassword={identitiesData?.hasPassword ?? true}
          onSuccess={handleSecurityMutated}
        />
      </section>

      <section
        id="audit-logs"
        aria-label={t.security.auditTitle}
        className="scroll-mt-20 border-t border-hairline pt-8"
      >
        <SecurityAuditLogsPanel
          timezone={account.timezone}
          refreshKey={auditRefreshKey}
          onSummaryChange={handleAuditSummaryChange}
        />
      </section>
    </div>
  );
}

function SecurityPageFallback() {
  const { t } = useLocale();
  return (
    <div className="space-y-8" aria-busy="true" aria-label={t.common.loading}>
      <div className="space-y-2">
        <div className="h-7 w-32 animate-pulse rounded bg-surface-subtle" />
        <div className="h-4 w-80 max-w-full animate-pulse rounded bg-surface-subtle" />
      </div>
      <div className="border-t border-hairline pt-8">
        <ChangePasswordSkeleton />
      </div>
    </div>
  );
}

export default function SecurityPage() {
  return (
    <React.Suspense fallback={<SecurityPageFallback />}>
      <SecurityPageContent />
    </React.Suspense>
  );
}
