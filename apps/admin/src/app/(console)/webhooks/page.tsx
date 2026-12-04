"use client";

import * as React from "react";
import {
  Ban,
  History,
  KeyRound,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Send,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import type {
  WebhookEndpointCreatedResult,
  WebhookEndpointItem,
  WebhookEndpointListResult,
  WebhookTestPingResult,
} from "@account-system/shared/types";
import { Badge, Button, Card, CardContent } from "@account-system/shared/ui";
import { cn } from "@account-system/shared/utils";
import { AdminApiError, adminFetch, isAbortError } from "@/lib/api-client";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedDeliveryError,
  getLocalizedWebhookDeliveryStatus,
  getLocalizedWebhookEventLabel,
} from "@/lib/i18n";
import { canManageWebhooks } from "@/lib/rbac";
import { useAdminSession } from "@/components/layout/AdminSessionContext";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState, ErrorBanner } from "@/components/ui/EmptyState";
import {
  AccountStatusBadge,
  WebhookDeliveryStatusBadge,
} from "@/components/ui/StatusBadge";
import { useToast } from "@/components/ui/Toast";
import { WebhookDeliveriesModal } from "@/components/webhooks/WebhookDeliveriesModal";
import { WebhookFormModal } from "@/components/webhooks/WebhookFormModal";
import {
  WebhookSecretModal,
  type RevealedWebhookSecret,
} from "@/components/webhooks/WebhookSecretModal";

interface PingFeedbackState {
  endpointName: string;
  result: WebhookTestPingResult;
}

const MAX_VISIBLE_EVENT_BADGES = 3;

/** Webhook 事件集成控制台页（端点管理 / 一次性明文密钥揭示 / 测试 Ping / 投递历史与重投） */
export default function WebhooksPage() {
  const { admin } = useAdminSession();
  const { locale, t } = useLocale();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const toast = useToast();
  const allowWrite = canManageWebhooks(admin?.role);

  const [result, setResult] = React.useState<WebhookEndpointListResult | null>(
    null
  );
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // 弹窗与操作状态
  const [formOpen, setFormOpen] = React.useState(false);
  const [editingEndpoint, setEditingEndpoint] =
    React.useState<WebhookEndpointItem | null>(null);
  const [revealedSecret, setRevealedSecret] =
    React.useState<RevealedWebhookSecret | null>(null);
  const [deliveriesEndpoint, setDeliveriesEndpoint] =
    React.useState<WebhookEndpointItem | null>(null);

  const [toggleTarget, setToggleTarget] =
    React.useState<WebhookEndpointItem | null>(null);
  const [isToggling, setIsToggling] = React.useState(false);

  const [rotateTarget, setRotateTarget] =
    React.useState<WebhookEndpointItem | null>(null);
  const [isRotating, setIsRotating] = React.useState(false);

  const [deleteTarget, setDeleteTarget] =
    React.useState<WebhookEndpointItem | null>(null);
  const [isDeleting, setIsDeleting] = React.useState(false);

  const [pingingId, setPingingId] = React.useState<string | null>(null);
  const [lastPing, setLastPing] = React.useState<PingFeedbackState | null>(
    null
  );

  const loadEndpoints = React.useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    try {
      const data = await adminFetch<WebhookEndpointListResult>(
        "/api/admin/webhooks",
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setResult(data);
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
    void loadEndpoints();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadEndpoints]);

  const handleOpenCreate = () => {
    setEditingEndpoint(null);
    setFormOpen(true);
  };

  const handleOpenEdit = (endpoint: WebhookEndpointItem) => {
    setEditingEndpoint(endpoint);
    setFormOpen(true);
  };

  const handleEndpointCreated = (created: WebhookEndpointCreatedResult) => {
    setRevealedSecret({
      mode: "created",
      endpoint: created.endpoint,
      secret: created.secret,
    });
    void loadEndpoints();
  };

  const handleConfirmToggleStatus = async () => {
    if (!toggleTarget || isToggling) return;
    const nextStatus =
      toggleTarget.status === "active" ? "disabled" : "active";
    setIsToggling(true);
    try {
      await adminFetch<{ endpoint: WebhookEndpointItem }>(
        `/api/admin/webhooks/${toggleTarget.id}`,
        {
          method: "PATCH",
          body: { status: nextStatus },
        }
      );
      toast.success(t.webhooks.toggleSuccessToast);
      setToggleTarget(null);
      await loadEndpoints();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsToggling(false);
    }
  };

  const handleConfirmRotateSecret = async () => {
    if (!rotateTarget || isRotating) return;
    setIsRotating(true);
    try {
      const rotated = await adminFetch<WebhookEndpointCreatedResult>(
        `/api/admin/webhooks/${rotateTarget.id}/rotate-secret`,
        { method: "POST" }
      );
      toast.success(t.webhooks.rotateSuccessToast);
      setRotateTarget(null);
      setRevealedSecret({
        mode: "rotated",
        endpoint: rotated.endpoint,
        secret: rotated.secret,
      });
      await loadEndpoints();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsRotating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    try {
      await adminFetch<{ deletedId: string; message: string }>(
        `/api/admin/webhooks/${deleteTarget.id}`,
        { method: "DELETE" }
      );
      toast.success(t.webhooks.deleteSuccessToast);
      if (deliveriesEndpoint?.id === deleteTarget.id) {
        setDeliveriesEndpoint(null);
      }
      setDeleteTarget(null);
      await loadEndpoints();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const handleTestPing = async (endpoint: WebhookEndpointItem) => {
    if (!allowWrite || pingingId) return;
    setPingingId(endpoint.id);
    try {
      const pingResult = await adminFetch<WebhookTestPingResult>(
        `/api/admin/webhooks/${endpoint.id}/test`,
        { method: "POST" }
      );
      setLastPing({ endpointName: endpoint.name, result: pingResult });
      if (pingResult.status === "delivered") {
        toast.success(
          formatMessage(t.webhooks.pingSuccessToast, {
            status: pingResult.httpStatus ?? 200,
            ms: pingResult.durationMs.toLocaleString(numberLocale),
          })
        );
      } else {
        toast.error(
          formatMessage(t.webhooks.pingFailureToast, {
            status: getLocalizedWebhookDeliveryStatus(
              pingResult.status,
              locale
            ),
          })
        );
      }
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        toast.error(getLocalizedApiError(err.code, err.message, locale));
      } else {
        toast.error(t.common.networkError);
      }
    } finally {
      setPingingId(null);
    }
  };

  const renderEventsCell = (events: readonly string[]) => {
    if (events.includes("*")) {
      return <Badge variant="emerald">{t.webhooks.allEventsBadge}</Badge>;
    }
    const visible = events.slice(0, MAX_VISIBLE_EVENT_BADGES);
    const remaining = events.length - visible.length;
    return (
      <div className="flex flex-wrap items-center gap-1">
        {visible.map((eventType) => (
          <Badge key={eventType} variant="outline" className="text-[11px]">
            {getLocalizedWebhookEventLabel(eventType, locale)}
          </Badge>
        ))}
        {remaining > 0 ? (
          <Badge
            variant="neutral"
            className="text-[11px] tabular-mono"
            title={events
              .slice(MAX_VISIBLE_EVENT_BADGES)
              .map((ev) => getLocalizedWebhookEventLabel(ev, locale))
              .join(", ")}
          >
            +{remaining}
          </Badge>
        ) : null}
      </div>
    );
  };

  const endpoints = result?.endpoints ?? [];
  const pingErrorText = lastPing
    ? getLocalizedDeliveryError(
        lastPing.result.error,
        lastPing.result.httpStatus,
        locale
      )
    : null;

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.webhooks.title}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {t.webhooks.subtitle}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!allowWrite ? (
            <Badge variant="neutral">{t.common.readOnlyBadge}</Badge>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadEndpoints()}
            isLoading={isLoading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.common.refresh}</span>
          </Button>
          {allowWrite ? (
            <Button
              type="button"
              variant="accent"
              size="sm"
              onClick={handleOpenCreate}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t.webhooks.createButton}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* 最近一次测试 Ping 探测反馈面板 */}
      {lastPing ? (
        <Card
          className={cn(
            lastPing.result.status === "delivered"
              ? "border-accent-border bg-accent-soft/35"
              : "border-danger-border bg-danger-soft/35"
          )}
        >
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-ink">
                    {t.webhooks.pingResultTitle}: {lastPing.endpointName}
                  </span>
                  <WebhookDeliveryStatusBadge status={lastPing.result.status} />
                </div>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ink-secondary tabular-mono">
                  <span>
                    {t.webhooks.pingHttpStatusLabel}:{" "}
                    <strong className="font-medium text-ink">
                      {lastPing.result.httpStatus ?? "--"}
                    </strong>
                  </span>
                  <span>
                    {t.webhooks.pingDurationLabel}:{" "}
                    <strong className="font-medium text-ink">
                      {lastPing.result.durationMs.toLocaleString(numberLocale)}{" "}
                      {t.common.msUnit}
                    </strong>
                  </span>
                </div>
                {pingErrorText ? (
                  <p className="break-words text-xs text-danger-text">
                    {t.webhooks.pingErrorLabel}: {pingErrorText}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setLastPing(null)}
                aria-label={t.common.close}
                className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-subtle hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadEndpoints()} />
      ) : null}

      {/* Webhook 端点列表（桌面端高密度表格 + 移动端卡片） */}
      {!(error && !result && !isLoading) ? (
        <Card>
          {isLoading && !result ? (
            <div className="space-y-3 p-5" aria-hidden="true">
              {Array.from({ length: 4 }).map((_, index) => (
                <div
                  key={index}
                  className="h-14 animate-pulse rounded bg-surface-subtle"
                />
              ))}
            </div>
          ) : endpoints.length === 0 ? (
            <EmptyState
              icon={Webhook}
              title={t.webhooks.emptyTitle}
              description={t.webhooks.emptyDesc}
              action={
                allowWrite ? (
                  <Button
                    type="button"
                    variant="accent"
                    size="sm"
                    onClick={handleOpenCreate}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>{t.webhooks.createButton}</span>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              {/* 桌面端端点表 */}
              <div className="hidden overflow-x-auto lg:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-hairline bg-surface-subtle/60 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                      <th className="px-5 py-3">{t.webhooks.colEndpoint}</th>
                      <th className="px-4 py-3">{t.webhooks.colSecret}</th>
                      <th className="px-4 py-3">{t.webhooks.colEvents}</th>
                      <th className="px-4 py-3">{t.webhooks.colStatus}</th>
                      <th className="px-4 py-3">{t.webhooks.colPolicy}</th>
                      <th className="px-5 py-3 text-right">
                        {t.common.actions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {endpoints.map((ep) => (
                      <tr
                        key={ep.id}
                        className="transition-colors hover:bg-surface-subtle/40"
                      >
                        <td className="max-w-xs px-5 py-3.5 align-top">
                          <p className="truncate text-sm font-medium text-ink">
                            {ep.name}
                          </p>
                          <p className="mt-0.5 break-all text-[11px] text-ink-secondary tabular-mono">
                            {ep.url}
                          </p>
                          {ep.description ? (
                            <p className="mt-1 line-clamp-1 text-[11px] text-ink-secondary">
                              {ep.description}
                            </p>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 align-top">
                          <code className="rounded border border-hairline bg-canvas px-2 py-0.5 font-mono text-[11px] text-ink">
                            {ep.secretPrefix}
                          </code>
                        </td>
                        <td className="max-w-[240px] px-4 py-3.5 align-top">
                          {renderEventsCell(ep.events)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 align-top">
                          <AccountStatusBadge status={ep.status} />
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 align-top text-ink-secondary tabular-mono">
                          <p>
                            {formatMessage(t.webhooks.policyTimeout, {
                              ms: ep.timeoutMs.toLocaleString(numberLocale),
                            })}
                          </p>
                          <p className="mt-0.5 text-[11px]">
                            {formatMessage(t.webhooks.policyRetries, {
                              count: ep.maxRetries.toLocaleString(numberLocale),
                            })}
                          </p>
                        </td>
                        <td className="px-5 py-3.5 text-right align-top">
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => setDeliveriesEndpoint(ep)}
                              className="h-7 px-2.5 text-xs"
                            >
                              <History
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              <span>{t.webhooks.actionDeliveries}</span>
                            </Button>

                            {allowWrite ? (
                              <>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => void handleTestPing(ep)}
                                  disabled={pingingId !== null}
                                  isLoading={pingingId === ep.id}
                                  loadingText={t.webhooks.testingPing}
                                  className="h-7 px-2.5 text-xs"
                                >
                                  <Send
                                    className="h-3 w-3 text-accent"
                                    aria-hidden="true"
                                  />
                                  <span>{t.webhooks.actionTestPing}</span>
                                </Button>

                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handleOpenEdit(ep)}
                                  className="h-7 px-2.5 text-xs"
                                >
                                  <Pencil
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  <span>{t.webhooks.actionEdit}</span>
                                </Button>

                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => setToggleTarget(ep)}
                                  className="h-7 px-2.5 text-xs"
                                >
                                  {ep.status === "active" ? (
                                    <Ban
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Power
                                      className="h-3 w-3 text-accent"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span>
                                    {ep.status === "active"
                                      ? t.webhooks.actionDisable
                                      : t.webhooks.actionEnable}
                                  </span>
                                </Button>

                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => setRotateTarget(ep)}
                                  className="h-7 px-2.5 text-xs"
                                >
                                  <KeyRound
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  <span>{t.webhooks.actionRotateSecret}</span>
                                </Button>

                                <Button
                                  type="button"
                                  variant="danger"
                                  size="sm"
                                  onClick={() => setDeleteTarget(ep)}
                                  className="h-7 px-2.5 text-xs"
                                >
                                  <Trash2
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  <span>{t.webhooks.actionDelete}</span>
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 移动端与平板端点卡片视图 */}
              <div className="divide-y divide-hairline lg:hidden">
                {endpoints.map((ep) => (
                  <div key={ep.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">
                          {ep.name}
                        </p>
                        <p className="mt-0.5 break-all text-xs text-ink-secondary tabular-mono">
                          {ep.url}
                        </p>
                      </div>
                      <AccountStatusBadge status={ep.status} />
                    </div>

                    {ep.description ? (
                      <p className="text-xs text-ink-secondary">
                        {ep.description}
                      </p>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <code className="rounded border border-hairline bg-canvas px-2 py-0.5 font-mono text-[11px] text-ink">
                        {ep.secretPrefix}
                      </code>
                      <span className="text-ink-secondary tabular-mono">
                        {formatMessage(t.webhooks.policyTimeout, {
                          ms: ep.timeoutMs.toLocaleString(numberLocale),
                        })}{" "}
                        ·{" "}
                        {formatMessage(t.webhooks.policyRetries, {
                          count: ep.maxRetries.toLocaleString(numberLocale),
                        })}
                      </span>
                    </div>

                    <div>{renderEventsCell(ep.events)}</div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setDeliveriesEndpoint(ep)}
                        className="h-7 px-2.5 text-xs"
                      >
                        <History className="h-3 w-3" aria-hidden="true" />
                        <span>{t.webhooks.actionDeliveries}</span>
                      </Button>

                      {allowWrite ? (
                        <>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleTestPing(ep)}
                            disabled={pingingId !== null}
                            isLoading={pingingId === ep.id}
                            loadingText={t.webhooks.testingPing}
                            className="h-7 px-2.5 text-xs"
                          >
                            <Send
                              className="h-3 w-3 text-accent"
                              aria-hidden="true"
                            />
                            <span>{t.webhooks.actionTestPing}</span>
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => handleOpenEdit(ep)}
                            className="h-7 px-2.5 text-xs"
                          >
                            {t.webhooks.actionEdit}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setToggleTarget(ep)}
                            className="h-7 px-2.5 text-xs"
                          >
                            {ep.status === "active"
                              ? t.webhooks.actionDisable
                              : t.webhooks.actionEnable}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setRotateTarget(ep)}
                            className="h-7 px-2.5 text-xs"
                          >
                            {t.webhooks.actionRotateSecret}
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            onClick={() => setDeleteTarget(ep)}
                            className="h-7 px-2.5 text-xs"
                          >
                            {t.webhooks.actionDelete}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      ) : null}

      {/* 新建 / 编辑端点弹窗 */}
      <WebhookFormModal
        open={formOpen}
        editing={editingEndpoint}
        onClose={() => {
          setFormOpen(false);
          setEditingEndpoint(null);
        }}
        onCreated={handleEndpointCreated}
        onUpdated={() => void loadEndpoints()}
      />

      {/* 一次性明文密钥揭示弹窗 */}
      <WebhookSecretModal
        revealed={revealedSecret}
        onClose={() => setRevealedSecret(null)}
      />

      {/* 投递历史与重投弹窗 */}
      <WebhookDeliveriesModal
        endpoint={deliveriesEndpoint}
        allowWrite={allowWrite}
        onClose={() => setDeliveriesEndpoint(null)}
      />

      {/* 启停二次确认 */}
      <ConfirmDialog
        open={Boolean(toggleTarget)}
        onClose={() => setToggleTarget(null)}
        onConfirm={() => void handleConfirmToggleStatus()}
        isLoading={isToggling}
        confirmVariant={
          toggleTarget?.status === "active" ? "danger" : "accent"
        }
        title={
          toggleTarget?.status === "active"
            ? t.webhooks.confirmToggleDisableTitle
            : t.webhooks.confirmToggleEnableTitle
        }
        description={
          toggleTarget
            ? formatMessage(
                toggleTarget.status === "active"
                  ? t.webhooks.confirmToggleDisableDesc
                  : t.webhooks.confirmToggleEnableDesc,
                { name: toggleTarget.name }
              )
            : ""
        }
      />

      {/* 密钥轮换二次确认 */}
      <ConfirmDialog
        open={Boolean(rotateTarget)}
        onClose={() => setRotateTarget(null)}
        onConfirm={() => void handleConfirmRotateSecret()}
        isLoading={isRotating}
        confirmVariant="danger"
        confirmLabel={t.webhooks.rotateSubmit}
        title={t.webhooks.confirmRotateTitle}
        description={
          rotateTarget
            ? formatMessage(t.webhooks.confirmRotateDesc, {
                name: rotateTarget.name,
              })
            : ""
        }
      />

      {/* 删除端点二次确认 */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        isLoading={isDeleting}
        confirmVariant="danger"
        confirmLabel={t.common.delete}
        title={t.webhooks.confirmDeleteTitle}
        description={
          deleteTarget
            ? formatMessage(t.webhooks.confirmDeleteDesc, {
                name: deleteTarget.name,
              })
            : ""
        }
      />
    </div>
  );
}
