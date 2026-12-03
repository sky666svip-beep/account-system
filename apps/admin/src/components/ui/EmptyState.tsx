"use client";

import * as React from "react";
import {
  EmptyState,
  ErrorBanner as SharedErrorBanner,
  type EmptyStateProps,
  type ErrorBannerProps as SharedErrorBannerProps,
} from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

export { EmptyState, type EmptyStateProps };

export type ErrorBannerProps = Omit<
  SharedErrorBannerProps,
  "title" | "retryLabel"
>;

/** 后台统一错误提示与重试条（薄封装共享 ErrorBanner 并注入后台双语词典） */
export function ErrorBanner(props: ErrorBannerProps) {
  const { t } = useLocale();
  return (
    <SharedErrorBanner
      title={t.errors.loadFailedTitle}
      retryLabel={t.errors.retryButton}
      {...props}
    />
  );
}
