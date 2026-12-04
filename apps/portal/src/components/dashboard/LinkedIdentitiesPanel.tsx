"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ExternalLink,
  Link2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unlink,
} from "lucide-react";
import { formatMessage, getLocalizedApiError } from "@/lib/i18n";
import type {
  ApiResponse,
  OAuthProviderInfo,
  UnlinkIdentityResult,
  UserIdentitiesResult,
  UserIdentityItem,
} from "@account-system/shared/types";
import { cn, formatDateTime } from "@account-system/shared/utils";
import { OAuthProviderIcon } from "@/components/auth/OAuthProvidersSection";
import { useLocale } from "@/components/layout/LocaleProvider";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
} from "@account-system/shared/ui";
import { useToast } from "@/components/ui/Toast";

interface LinkedIdentitiesPanelProps {
  data: UserIdentitiesResult | null;
  isLoading: boolean;
  error: string | null;
  timezone: string;
  onRefresh: () => void;
  onMutated: () => void;
}

function resolveProviderDisplayName(
  providerId: string,
  availableProviders: readonly OAuthProviderInfo[]
): string {
  const matched = availableProviders.find((item) => item.id === providerId);
  if (matched) {
    return matched.name;
  }
  const normalized = providerId.trim().toLowerCase();
  if (normalized === "github") return "GitHub";
  if (normalized === "google") return "Google";
  if (normalized === "oidc") return "OIDC SSO";
  return providerId;
}

/** 安全中心第三方外部身份管理面板（按需展示 + 绑定跳转 + 防自锁保护 + 二次确认解绑） */
export function LinkedIdentitiesPanel({
  data,
  isLoading,
  error,
  timezone,
  onRefresh,
  onMutated,
}: LinkedIdentitiesPanelProps) {
  const router = useRouter();
  const toast = useToast();
  const { locale, t } = useLocale();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";

  const [pendingUnlink, setPendingUnlink] =
    React.useState<UserIdentityItem | null>(null);
  const [isUnlinking, setIsUnlinking] = React.useState(false);

  const identities = data?.identities ?? [];
  const availableProviders = data?.availableProviders ?? [];
  const hasPassword = data?.hasPassword ?? true;
  const canUnlink = data?.canUnlink ?? false;

  // 若既无已绑定身份又无任何启用提供商，则隐藏区块保持界面简洁
  if (
    !isLoading &&
    !error &&
    data &&
    identities.length === 0 &&
    availableProviders.length === 0
  ) {
    return null;
  }

  const boundProviderSet = new Set(identities.map((item) => item.provider));
  const unboundProviders = availableProviders.filter(
    (item) => item.enabled && !boundProviderSet.has(item.id)
  );

  const handleConfirmUnlink = async () => {
    if (!pendingUnlink || isUnlinking) return;

    setIsUnlinking(true);
    try {
      const response = await fetch(
        `/api/account/identities/${encodeURIComponent(pendingUnlink.id)}`,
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

      let payload: ApiResponse<UnlinkIdentityResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<UnlinkIdentityResult>;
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

      setPendingUnlink(null);
      toast.success(t.security.identitiesUnlinkedToast);
      onMutated();
    } catch {
      toast.error(t.common.networkError);
    } finally {
      setIsUnlinking(false);
    }
  };

  const pendingProviderName = pendingUnlink
    ? resolveProviderDisplayName(pendingUnlink.provider, availableProviders)
    : "";

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="space-y-3 lg:col-span-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {t.security.identitiesTitle}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
            {t.security.identitiesDesc}
          </p>
        </div>

        <div className="rounded-lg border border-hairline bg-surface p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.identitiesCountLabel}
            </span>
            <span className="font-medium text-ink tabular-mono">
              {identities.length.toLocaleString(numberLocale)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.identitiesPasswordStatusLabel}
            </span>
            <span
              className={cn(
                "font-medium",
                hasPassword ? "text-accent-text" : "text-ink"
              )}
            >
              {hasPassword
                ? t.security.identitiesPasswordSet
                : t.security.identitiesPasswordUnset}
            </span>
          </div>
        </div>
      </div>

      <div className="lg:col-span-8">
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-hairline bg-canvas/50 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold tracking-wider text-ink-secondary uppercase">
                {t.security.identitiesTitle}
              </h3>
              <Badge variant="neutral" className="tabular-mono">
                {identities.length.toLocaleString(numberLocale)}
              </Badge>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="icon"
              onClick={onRefresh}
              disabled={isLoading || isUnlinking}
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

          {isLoading && !data ? (
            <div className="divide-y divide-hairline" aria-hidden="true">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-4 p-5"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="h-9 w-9 shrink-0 animate-pulse rounded-md bg-surface-subtle" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="h-4 w-36 animate-pulse rounded bg-surface-subtle" />
                      <div className="h-3 w-56 max-w-full animate-pulse rounded bg-surface-subtle" />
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
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onRefresh}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.common.retry}</span>
              </Button>
            </div>
          ) : (
            <>
              {identities.length === 0 ? (
                <div className="px-5 py-8 text-center">
                  <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-md border border-hairline bg-surface-subtle text-ink-secondary">
                    <Link2 className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <p className="mt-2.5 text-sm font-medium text-ink">
                    {t.security.identitiesEmpty}
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-hairline">
                  {identities.map((identity) => {
                    const providerName = resolveProviderDisplayName(
                      identity.provider,
                      availableProviders
                    );

                    return (
                      <li
                        key={identity.id}
                        className="flex flex-col gap-3 px-5 py-4 transition-colors duration-150 hover:bg-canvas/40 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-hairline bg-surface-subtle text-ink">
                            <OAuthProviderIcon providerId={identity.provider} />
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-ink">
                                {providerName}
                              </span>
                              <Badge variant="emerald" dot>
                                {t.security.identitiesBoundBadge}
                              </Badge>
                              {identity.emailVerified ? (
                                <Badge variant="neutral" className="text-[11px]">
                                  <ShieldCheck
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {t.security.identitiesVerifiedEmailBadge}
                                  </span>
                                </Badge>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-secondary tabular-mono">
                              {identity.displayName ? (
                                <span className="font-sans text-ink">
                                  {identity.displayName}
                                </span>
                              ) : null}
                              {identity.providerEmail ? (
                                <span className="truncate">
                                  {identity.providerEmail}
                                </span>
                              ) : null}
                              <span>
                                {t.security.identitiesLinkedAtLabel} ·{" "}
                                {formatDateTime(
                                  identity.createdAt,
                                  timezone,
                                  locale
                                )}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 self-start sm:self-center">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={!canUnlink || isUnlinking}
                            onClick={() => setPendingUnlink(identity)}
                            title={
                              !canUnlink
                                ? t.security.identitiesLastAuthLockHint
                                : undefined
                            }
                            className={cn(
                              canUnlink &&
                                "hover:border-danger-border hover:bg-danger-soft hover:text-danger-text"
                            )}
                          >
                            <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t.security.identitiesUnlinkButton}</span>
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {!canUnlink && identities.length > 0 ? (
                <div className="flex items-start gap-2 border-t border-hairline bg-canvas/50 px-5 py-3 text-xs leading-relaxed text-ink-secondary">
                  <Lock
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent"
                    aria-hidden="true"
                  />
                  <span>{t.security.identitiesLastAuthLockHint}</span>
                </div>
              ) : null}

              {unboundProviders.length > 0 ? (
                <div className="border-t border-hairline bg-canvas/40 px-5 py-4 space-y-3">
                  <p className="text-xs font-semibold tracking-wider text-ink-secondary uppercase">
                    {t.security.identitiesAvailableTitle}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {unboundProviders.map((provider) => {
                      const bindHref = `/api/auth/oauth/${encodeURIComponent(
                        provider.id
                      )}?mode=link&next=${encodeURIComponent(
                        "/dashboard/security"
                      )}`;

                      return (
                        <a
                          key={provider.id}
                          href={bindHref}
                          className="inline-flex h-9 items-center gap-2 rounded-md border border-hairline bg-surface px-3.5 text-xs font-medium text-ink transition-colors duration-150 hover:border-hairline-strong hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface"
                        >
                          <OAuthProviderIcon
                            providerId={provider.id}
                            className="h-3.5 w-3.5 text-ink-secondary"
                          />
                          <span>
                            {provider.name} · {t.security.identitiesBindButton}
                          </span>
                          <ExternalLink
                            className="h-3 w-3 text-ink-secondary"
                            aria-hidden="true"
                          />
                        </a>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </Card>
      </div>

      <ConfirmDialog
        open={Boolean(pendingUnlink)}
        onClose={() => setPendingUnlink(null)}
        onConfirm={handleConfirmUnlink}
        title={formatMessage(t.security.identitiesUnlinkConfirmTitle, {
          provider: pendingProviderName,
        })}
        description={formatMessage(t.security.identitiesUnlinkConfirmDesc, {
          provider: pendingProviderName,
        })}
        confirmLabel={t.security.identitiesUnlinkConfirmBtn}
        confirmVariant="danger"
        isLoading={isUnlinking}
        labels={{
          cancel: t.common.cancel,
          confirm: t.security.identitiesUnlinkConfirmBtn,
          close: t.common.close,
        }}
      />
    </div>
  );
}
