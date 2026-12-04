"use client";

import * as React from "react";
import { KeyRound } from "lucide-react";
import { formatMessage } from "@/lib/i18n";
import type { ApiResponse, OAuthProviderInfo } from "@account-system/shared/types";
import { cn } from "@account-system/shared/utils";
import { useLocale } from "@/components/layout/LocaleProvider";

interface OAuthProviderIconProps {
  providerId: string;
  className?: string;
}

/** 瑞士极简单色第三方身份图标（GitHub / Google / 通用 OIDC） */
export function OAuthProviderIcon({
  providerId,
  className,
}: OAuthProviderIconProps) {
  const normalized = providerId.trim().toLowerCase();

  if (normalized === "github") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
        className={cn("h-4 w-4 shrink-0", className)}
      >
        <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.96 10.96 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.7 5.38-5.27 5.67.42.36.79 1.07.79 2.15 0 1.56-.01 2.81-.01 3.19 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
      </svg>
    );
  }

  if (normalized === "google") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={cn("h-4 w-4 shrink-0", className)}
      >
        <path
          d="M21.8 12.23c0-.72-.06-1.41-.18-2.08H12v3.94h5.49a4.7 4.7 0 0 1-2.04 3.08v2.56h3.3c1.93-1.78 3.05-4.4 3.05-7.5Z"
          fill="currentColor"
          fillOpacity="0.92"
        />
        <path
          d="M12 22c2.76 0 5.07-.91 6.76-2.47l-3.3-2.56c-.91.61-2.08.97-3.46.97-2.66 0-4.92-1.8-5.73-4.22H2.86v2.64A10.2 10.2 0 0 0 12 22Z"
          fill="currentColor"
          fillOpacity="0.72"
        />
        <path
          d="M6.27 13.72a6.12 6.12 0 0 1 0-3.44V7.64H2.86a10.2 10.2 0 0 0 0 8.72l3.41-2.64Z"
          fill="currentColor"
          fillOpacity="0.55"
        />
        <path
          d="M12 6.06c1.5 0 2.84.52 3.9 1.53l2.93-2.93C17.06 3.01 14.76 2 12 2A10.2 10.2 0 0 0 2.86 7.64l3.41 2.64c.81-2.42 3.07-4.22 5.73-4.22Z"
          fill="currentColor"
          fillOpacity="0.82"
        />
      </svg>
    );
  }

  return (
    <KeyRound
      className={cn("h-4 w-4 shrink-0", className)}
      aria-hidden="true"
    />
  );
}

interface OAuthProvidersSectionProps {
  redirectTarget: string;
  disabled?: boolean;
}

/**
 * 门户登录/注册页按需第三方登录按钮区：
 * - 异步拉取 GET /api/auth/oauth/providers
 * - 未配置任何提供商（providers.length === 0）时返回 null，做到零 UI 渲染、零占位抖动
 */
export function OAuthProvidersSection({
  redirectTarget,
  disabled = false,
}: OAuthProvidersSectionProps) {
  const { t } = useLocale();
  const [providers, setProviders] = React.useState<OAuthProviderInfo[]>([]);

  React.useEffect(() => {
    const controller = new AbortController();

    async function loadProviders() {
      try {
        const response = await fetch("/api/auth/oauth/providers", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok || controller.signal.aborted) {
          return;
        }
        const payload = (await response.json()) as ApiResponse<{
          providers: OAuthProviderInfo[];
        }>;
        if (!controller.signal.aborted && payload.ok) {
          setProviders(payload.data.providers.filter((item) => item.enabled));
        }
      } catch {
        // 按需增强区块静默降级，不干扰账密主登录流程
      }
    }

    void loadProviders();
    return () => controller.abort();
  }, []);

  if (providers.length === 0) {
    return null;
  }

  return (
    <section
      aria-label={t.auth.oauthSectionAria}
      className="mt-5 space-y-3"
    >
      <div className="relative flex items-center" role="separator">
        <div className="h-px flex-1 bg-hairline" />
        <span className="px-3 text-[11px] font-medium tracking-wide text-ink-secondary">
          {t.auth.oauthDivider}
        </span>
        <div className="h-px flex-1 bg-hairline" />
      </div>

      <div className="space-y-2">
        {providers.map((provider) => {
          const href = `/api/auth/oauth/${encodeURIComponent(
            provider.id
          )}?mode=login&next=${encodeURIComponent(redirectTarget)}`;
          const label = formatMessage(t.auth.oauthContinueWith, {
            provider: provider.name,
          });

          return (
            <a
              key={provider.id}
              href={disabled ? undefined : href}
              aria-disabled={disabled}
              tabIndex={disabled ? -1 : undefined}
              className={cn(
                "flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-hairline bg-surface px-4 text-sm font-medium text-ink transition-colors duration-150 ease-out",
                "hover:border-hairline-strong hover:bg-canvas/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
                disabled && "pointer-events-none opacity-50"
              )}
            >
              <OAuthProviderIcon
                providerId={provider.id}
                className="text-ink-secondary"
              />
              <span>{label}</span>
            </a>
          );
        })}
      </div>
    </section>
  );
}
