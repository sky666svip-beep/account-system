"use client";

import * as React from "react";
import { History, RefreshCw, RotateCw } from "lucide-react";
import type {
  WebhookDeliveryItem,
  WebhookDeliveryListResult,
  WebhookDeliveryStatus,
  WebhookEndpointItem,
} from "@account-system/shared/types";
import { Button, Select, useClientTimeZone } from "@account-system/shared/ui";
import { WEBHOOK_DELIVERY_STATUSES } from "@account-system/shared/validations";
import { formatDateTime } from "@account-system/shared/utils";
import {
  AdminApiError,
  adminFetch,
  buildQueryString,
  isAbortError,
} from "@/lib/api-client";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedDeliveryError,
  getLocalizedWebhookDeliveryStatus,
  getLocalizedWebhookEventLabel,
} from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";
import {
  CursorPaginationBar,
  useCursorStack,
} from "@/components/ui/CursorPaginationBar";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { WebhookDeliveryStatusBadge } from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";

const PAGE_LIMIT = 15;

type DeliveryStatusFilter = "all" | WebhookDeliveryStatus;

interface WebhookDeliveriesModalProps {
  endpoint: WebhookEndpointItem | null;
  allowWrite: boolean;
  onClose: () => void;
}

/** Webhook 端点投递历史记录弹窗（支持状态筛选、Keyset 游标翻页与非 delivered 记录一键重投） */
export function WebhookDeliveriesModal({
  endpoint,
  allowWrite,
  onClose,
}: WebhookDeliveriesModalProps) {
  const { locale, t } = useLocale();
  const clientTimeZone = useClientTimeZone();
  const toast = useToast();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);

  const [statusFilter, setStatusFilter] =
    React.useState<DeliveryStatusFilter>("all");
  const { currentCursor, pageNumber, canGoBack, goFirst, goPrev, goNext } =
    useCursorStack();
  const [result, setResult] = React.useState<WebhookDeliveryListResult | null>(
    null
  );
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [invalidCursorError, setInvalidCursorError] = React.useState(false);
  const [retryingId, setRetryingId] = React.useState<string | null>(null);

  // 切换端点或关闭弹窗时重置筛选与游标栈
  React.useEffect(() => {
    setStatusFilter("all");
    goFirst();
    setResult(null);
    setError(null);
    setInvalidCursorError(false);
  }, [endpoint?.id, goFirst]);

  const loadDeliveries = React.useCallback(async () => {
    if (!endpoint) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    setInvalidCursorError(false);
    try {
      const qs = buildQueryString({
        status: statusFilter,
        limit: PAGE_LIMIT,
        cursor: currentCursor,
      });
      const data = await adminFetch<WebhookDeliveryListResult>(
        `/api/admin/webhooks/${endpoint.id}/deliveries${qs}`,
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
  }, [endpoint, statusFilter, currentCursor]);

  React.useEffect(() => {
    if (!endpoint) return;
    void loadDeliveries();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [endpoint, loadDeliveries]);

  const handleRetryDelivery = async (delivery: WebhookDeliveryItem) => {
    if (!allowWrite || retryingId) return;
    setRetryingId(delivery.id);
    try {
      const data = await adminFetch<{ delivery: WebhookDeliveryItem }>(
        `/api/admin/webhooks/deliveries/${delivery.id}/retry`,
        { method: "POST" }
      );
      if (data.delivery.status === "delivered") {
        toast.success(
          formatMessage(t.webhooks.retrySuccessToast, {
            status: data.delivery.lastHttpStatus ?? 200,
          })
        );
      } else {
        toast.info(
          formatMessage(t.webhooks.retryFailedToast, {
            status: getLocalizedWebhookDeliveryStatus(
              data.delivery.status,
              locale
            ),
          })
        );
      }
      await loadDeliveries();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setRetryingId(null);
    }
  };

  const handleRetryLoad = () => {
    if (invalidCursorError && canGoBack) {
      goFirst();
      return;
    }
    void loadDeliveries();
  };

  const deliveries = result?.deliveries ?? [];

  return (
    <Modal
      open={Boolean(endpoint)}
      onClose={onClose}
      title={t.webhooks.deliveriesTitle}
      description={
        endpoint
          ? formatMessage(t.webhooks.deliveriesDesc, { name: endpoint.name })
          : undefined
      }
      maxWidthClass="max-w-5xl"
    >
      {endpoint ? (
        <div className="space-y-4">
          {/* 状态筛选与刷新条 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="w-48">
              <Select
                value={statusFilter}
                aria-label={t.webhooks.deliveriesStatusFilter}
                onChange={(event) => {
                  setStatusFilter(event.target.value as DeliveryStatusFilter);
                  goFirst();
                }}
                className="h-8 text-xs"
              >
                <option value="all">{t.common.all}</option>
                {WEBHOOK_DELIVERY_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {getLocalizedWebhookDeliveryStatus(st, locale)}
                  </option>
                ))}
              </Select>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadDeliveries()}
              isLoading={isLoading}
              className="h-8 text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.common.refresh}</span>
            </Button>
          </div>

          {error ? (
            <ErrorBanner message={error} onRetry={handleRetryLoad} />
          ) : null}

          <div className="overflow-hidden rounded-lg border border-hairline bg-surface">
            {isLoading && !result ? (
              <div className="space-y-2.5 p-4" aria-hidden="true">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-10 animate-pulse rounded bg-surface-subtle"
                  />
                ))}
              </div>
            ) : deliveries.length === 0 ? (
              <EmptyState
                icon={History}
                title={t.webhooks.deliveriesEmptyTitle}
                description={t.webhooks.deliveriesEmptyDesc}
                className="py-10"
              />
            ) : (
              <>
                {/* 桌面端投递记录表 */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                        <th className="px-4 py-2.5">
                          {t.webhooks.deliveriesColTime}
                        </th>
                        <th className="px-3 py-2.5">
                          {t.webhooks.deliveriesColEvent}
                        </th>
                        <th className="px-3 py-2.5">
                          {t.webhooks.deliveriesColStatus}
                        </th>
                        <th className="px-3 py-2.5 text-right">
                          {t.webhooks.deliveriesColAttempts}
                        </th>
                        <th className="px-3 py-2.5 text-right">
                          {t.webhooks.deliveriesColHttp}
                        </th>
                        <th className="px-3 py-2.5 text-right">
                          {t.webhooks.deliveriesColDuration}
                        </th>
                        <th className="px-3 py-2.5">
                          {t.webhooks.deliveriesColNextAttempt}
                        </th>
                        <th className="px-3 py-2.5">
                          {t.webhooks.deliveriesColError}
                        </th>
                        {allowWrite ? (
                          <th className="px-4 py-2.5 text-right">
                            {t.common.actions}
                          </th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {deliveries.map((item) => {
                        const errorSummary = getLocalizedDeliveryError(
                          item.lastError,
                          item.lastHttpStatus,
                          locale
                        );
                        const canRetry =
                          allowWrite && item.status !== "delivered";
                        return (
                          <tr
                            key={item.id}
                            className="transition-colors hover:bg-surface-subtle/40"
                          >
                            <td className="whitespace-nowrap px-4 py-2.5 text-ink-secondary tabular-mono">
                              {formatDateTime(
                                item.createdAt,
                                clientTimeZone,
                                locale
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              <p className="font-medium text-ink">
                                {getLocalizedWebhookEventLabel(
                                  item.eventType,
                                  locale
                                )}
                              </p>
                              <p className="text-[11px] text-ink-secondary tabular-mono">
                                {item.eventType}
                              </p>
                            </td>
                            <td className="px-3 py-2.5">
                              <WebhookDeliveryStatusBadge
                                status={item.status}
                              />
                            </td>
                            <td className="px-3 py-2.5 text-right font-medium text-ink tabular-mono">
                              {item.attemptCount}/{item.maxAttempts}
                            </td>
                            <td className="px-3 py-2.5 text-right text-ink tabular-mono">
                              {item.lastHttpStatus ?? "--"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right text-ink-secondary tabular-mono">
                              {item.lastDurationMs !== null
                                ? `${item.lastDurationMs.toLocaleString(numberLocale)} ${t.common.msUnit}`
                                : "--"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-ink-secondary tabular-mono">
                              {item.nextAttemptAt
                                ? formatDateTime(
                                    item.nextAttemptAt,
                                    clientTimeZone,
                                    locale
                                  )
                                : "--"}
                            </td>
                            <td className="max-w-[200px] px-3 py-2.5 text-ink-secondary">
                              <span
                                className="line-clamp-2 break-words"
                                title={errorSummary ?? undefined}
                              >
                                {errorSummary ?? "--"}
                              </span>
                            </td>
                            {allowWrite ? (
                              <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                {canRetry ? (
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() =>
                                      void handleRetryDelivery(item)
                                    }
                                    disabled={retryingId !== null}
                                    isLoading={retryingId === item.id}
                                    loadingText={t.webhooks.retryingAction}
                                    className="h-7 px-2.5 text-xs"
                                  >
                                    <RotateCw
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>{t.webhooks.retryAction}</span>
                                  </Button>
                                ) : (
                                  <span className="text-ink-secondary/60">
                                    --
                                  </span>
                                )}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* 移动端投递记录卡片 */}
                <div className="divide-y divide-hairline md:hidden">
                  {deliveries.map((item) => {
                    const errorSummary = getLocalizedDeliveryError(
                      item.lastError,
                      item.lastHttpStatus,
                      locale
                    );
                    const canRetry = allowWrite && item.status !== "delivered";
                    return (
                      <div key={item.id} className="space-y-2 p-4 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink">
                            {getLocalizedWebhookEventLabel(
                              item.eventType,
                              locale
                            )}
                          </span>
                          <WebhookDeliveryStatusBadge status={item.status} />
                        </div>
                        <p className="text-[11px] text-ink-secondary tabular-mono">
                          {item.eventType} ·{" "}
                          {formatDateTime(
                            item.createdAt,
                            clientTimeZone,
                            locale
                          )}
                        </p>
                        <div className="grid grid-cols-3 gap-2 rounded border border-hairline bg-canvas px-2.5 py-2 tabular-mono">
                          <div>
                            <span className="text-[10px] text-ink-secondary">
                              {t.webhooks.deliveriesColAttempts}
                            </span>
                            <p className="font-medium text-ink">
                              {item.attemptCount}/{item.maxAttempts}
                            </p>
                          </div>
                          <div>
                            <span className="text-[10px] text-ink-secondary">
                              {t.webhooks.deliveriesColHttp}
                            </span>
                            <p className="font-medium text-ink">
                              {item.lastHttpStatus ?? "--"}
                            </p>
                          </div>
                          <div>
                            <span className="text-[10px] text-ink-secondary">
                              {t.webhooks.deliveriesColDuration}
                            </span>
                            <p className="font-medium text-ink">
                              {item.lastDurationMs !== null
                                ? `${item.lastDurationMs} ${t.common.msUnit}`
                                : "--"}
                            </p>
                          </div>
                        </div>
                        {item.nextAttemptAt ? (
                          <p className="text-[11px] text-ink-secondary tabular-mono">
                            {t.webhooks.deliveriesColNextAttempt}:{" "}
                            {formatDateTime(
                              item.nextAttemptAt,
                              clientTimeZone,
                              locale
                            )}
                          </p>
                        ) : null}
                        {errorSummary ? (
                          <p className="break-words text-danger-text">
                            {errorSummary}
                          </p>
                        ) : null}
                        {canRetry ? (
                          <div className="flex justify-end pt-1">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleRetryDelivery(item)}
                              disabled={retryingId !== null}
                              isLoading={retryingId === item.id}
                              loadingText={t.webhooks.retryingAction}
                              className="h-7 px-2.5 text-xs"
                            >
                              <RotateCw
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              <span>{t.webhooks.retryAction}</span>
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
                    shownCount={deliveries.length}
                    pageNumber={pageNumber}
                    hasMore={result.hasMore}
                    nextCursor={result.nextCursor}
                    onFirst={goFirst}
                    onPrev={goPrev}
                    onNext={() => goNext(result.nextCursor)}
                    disabled={isLoading}
                  />
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
