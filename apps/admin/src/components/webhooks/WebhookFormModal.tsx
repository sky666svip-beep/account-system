"use client";

import * as React from "react";
import { AlertCircle } from "lucide-react";
import type {
  WebhookEndpointCreatedResult,
  WebhookEndpointItem,
  WebhookEndpointStatus,
  WebhookEventType,
} from "@account-system/shared/types";
import {
  Button,
  FieldLabel,
  Input,
  Select,
  Textarea,
} from "@account-system/shared/ui";
import {
  WEBHOOK_EVENT_TYPES,
  adminCreateWebhookSchema,
  adminUpdateWebhookSchema,
} from "@account-system/shared/validations";
import { cn } from "@account-system/shared/utils";
import { AdminApiError, adminFetch } from "@/lib/api-client";
import {
  getLocalizedApiError,
  getLocalizedWebhookEventLabel,
} from "@/lib/i18n";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

interface WebhookFormModalProps {
  open: boolean;
  editing: WebhookEndpointItem | null;
  onClose: () => void;
  onCreated: (result: WebhookEndpointCreatedResult) => void;
  onUpdated: (endpoint: WebhookEndpointItem) => void;
}

type FieldKey =
  | "name"
  | "url"
  | "description"
  | "events"
  | "status"
  | "timeoutMs"
  | "maxRetries";

/** 新建 / 编辑 Webhook 端点弹窗（支持通配符 * 或 11 类通用事件多选、超时与重试参数校验） */
export function WebhookFormModal({
  open,
  editing,
  onClose,
  onCreated,
  onUpdated,
}: WebhookFormModalProps) {
  const { locale, t } = useLocale();
  const toast = useToast();
  const isEdit = Boolean(editing);

  const [name, setName] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [subscribeAll, setSubscribeAll] = React.useState(true);
  const [selectedEvents, setSelectedEvents] = React.useState<
    readonly WebhookEventType[]
  >([]);
  const [status, setStatus] = React.useState<WebhookEndpointStatus>("active");
  const [timeoutMs, setTimeoutMs] = React.useState("5000");
  const [maxRetries, setMaxRetries] = React.useState("5");

  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<FieldKey, string>>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!open) {
      setFieldErrors({});
      setFormError(null);
      setIsSubmitting(false);
      return;
    }

    if (editing) {
      setName(editing.name);
      setUrl(editing.url);
      setDescription(editing.description);
      const hasWildcard = editing.events.includes("*");
      setSubscribeAll(hasWildcard);
      setSelectedEvents(
        hasWildcard
          ? []
          : editing.events.filter((ev): ev is WebhookEventType =>
              (WEBHOOK_EVENT_TYPES as readonly string[]).includes(ev)
            )
      );
      setStatus(editing.status);
      setTimeoutMs(String(editing.timeoutMs));
      setMaxRetries(String(editing.maxRetries));
    } else {
      setName("");
      setUrl("");
      setDescription("");
      setSubscribeAll(true);
      setSelectedEvents([]);
      setStatus("active");
      setTimeoutMs("5000");
      setMaxRetries("5");
    }
    setFieldErrors({});
    setFormError(null);
  }, [open, editing]);

  const toggleEvent = (eventType: WebhookEventType) => {
    setSubscribeAll(false);
    setSelectedEvents((prev) =>
      prev.includes(eventType)
        ? prev.filter((item) => item !== eventType)
        : [...prev, eventType]
    );
    setFieldErrors((prev) => ({ ...prev, events: undefined }));
  };

  const handleToggleAllEvents = (checked: boolean) => {
    setSubscribeAll(checked);
    if (checked) {
      setSelectedEvents([]);
    }
    setFieldErrors((prev) => ({ ...prev, events: undefined }));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setFormError(null);
    const eventsPayload = subscribeAll ? ["*"] : [...selectedEvents];
    const rawPayload = {
      name,
      url,
      description,
      events: eventsPayload,
      status,
      timeoutMs,
      maxRetries,
    };

    const parsed = isEdit
      ? adminUpdateWebhookSchema.safeParse(rawPayload)
      : adminCreateWebhookSchema.safeParse(rawPayload);

    if (!parsed.success) {
      const nextErrors: Partial<Record<FieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as FieldKey | undefined;
        if (key && !nextErrors[key]) {
          nextErrors[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);
    try {
      if (isEdit && editing) {
        const data = await adminFetch<{ endpoint: WebhookEndpointItem }>(
          `/api/admin/webhooks/${editing.id}`,
          {
            method: "PATCH",
            body: parsed.data,
          }
        );
        toast.success(t.webhooks.updateSuccessToast);
        onUpdated(data.endpoint);
        onClose();
      } else {
        const data = await adminFetch<WebhookEndpointCreatedResult>(
          "/api/admin/webhooks",
          {
            method: "POST",
            body: parsed.data,
          }
        );
        toast.success(t.webhooks.createSuccessToast);
        onCreated(data);
        onClose();
      }
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        if (err.fieldErrors) {
          setFieldErrors(
            localizeFieldErrors<FieldKey>(err.fieldErrors, locale, t)
          );
        }
        setFormError(getLocalizedApiError(err.code, err.message, locale));
      } else {
        setFormError(t.common.networkError);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEdit ? t.webhooks.editModalTitle : t.webhooks.createModalTitle}
      description={
        isEdit ? t.webhooks.editModalDesc : t.webhooks.createModalDesc
      }
      maxWidthClass="max-w-2xl"
      preventClose={isSubmitting}
    >
      <form
        id="webhook-endpoint-form"
        onSubmit={handleSubmit}
        noValidate
        className="space-y-4"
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

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="webhook-name" required>
              {t.webhooks.fieldName}
            </FieldLabel>
            <Input
              id="webhook-name"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setFieldErrors((prev) => ({ ...prev, name: undefined }));
              }}
              placeholder={t.webhooks.fieldNamePlaceholder}
              maxLength={100}
              hasError={Boolean(fieldErrors.name)}
              aria-describedby={
                fieldErrors.name ? "webhook-name-error" : undefined
              }
              disabled={isSubmitting}
            />
            {fieldErrors.name ? (
              <p id="webhook-name-error" className="text-xs text-danger-text">
                {fieldErrors.name}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <FieldLabel htmlFor="webhook-status">
              {t.webhooks.fieldStatus}
            </FieldLabel>
            <Select
              id="webhook-status"
              value={status}
              onChange={(event) =>
                setStatus(event.target.value as WebhookEndpointStatus)
              }
              disabled={isSubmitting}
            >
              <option value="active">{t.common.statusActive}</option>
              <option value="disabled">{t.common.statusDisabled}</option>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="webhook-url" required>
            {t.webhooks.fieldUrl}
          </FieldLabel>
          <Input
            id="webhook-url"
            type="url"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              setFieldErrors((prev) => ({ ...prev, url: undefined }));
            }}
            placeholder={t.webhooks.fieldUrlPlaceholder}
            maxLength={512}
            hasError={Boolean(fieldErrors.url)}
            aria-describedby={
              fieldErrors.url ? "webhook-url-error" : "webhook-url-hint"
            }
            disabled={isSubmitting}
            className="font-mono text-xs"
          />
          {fieldErrors.url ? (
            <p id="webhook-url-error" className="text-xs text-danger-text">
              {fieldErrors.url}
            </p>
          ) : (
            <p
              id="webhook-url-hint"
              className="text-[11px] leading-relaxed text-ink-secondary"
            >
              {t.webhooks.fieldUrlHint}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="webhook-description">
            {t.webhooks.fieldDescription} ({t.common.optional})
          </FieldLabel>
          <Textarea
            id="webhook-description"
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
              setFieldErrors((prev) => ({ ...prev, description: undefined }));
            }}
            placeholder={t.webhooks.fieldDescriptionPlaceholder}
            maxLength={256}
            hasError={Boolean(fieldErrors.description)}
            aria-describedby={
              fieldErrors.description ? "webhook-description-error" : undefined
            }
            disabled={isSubmitting}
            className="min-h-[68px]"
          />
          {fieldErrors.description ? (
            <p
              id="webhook-description-error"
              className="text-xs text-danger-text"
            >
              {fieldErrors.description}
            </p>
          ) : null}
        </div>

        {/* 订阅事件多选区（支持通配符 * 或逐项勾选 11 类通用事件） */}
        <div className="space-y-2">
          <FieldLabel required>{t.webhooks.fieldEvents}</FieldLabel>
          <div className="rounded-md border border-hairline bg-canvas p-3">
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={subscribeAll}
                onChange={(event) =>
                  handleToggleAllEvents(event.target.checked)
                }
                disabled={isSubmitting}
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-hairline-strong accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-ink">
                  {t.webhooks.fieldAllEventsOption}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-secondary">
                  {t.webhooks.fieldAllEventsHint}
                </p>
              </div>
            </label>

            <div className="mt-3 grid grid-cols-1 gap-2 border-t border-hairline pt-3 sm:grid-cols-2">
              {WEBHOOK_EVENT_TYPES.map((eventType) => {
                const checked =
                  subscribeAll || selectedEvents.includes(eventType);
                return (
                  <label
                    key={eventType}
                    className={cn(
                      "flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors",
                      subscribeAll
                        ? "border-hairline bg-surface-subtle/50 opacity-65"
                        : checked
                          ? "border-accent-border bg-accent-soft/40"
                          : "border-hairline bg-surface hover:border-hairline-strong"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleEvent(eventType)}
                      disabled={isSubmitting}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-hairline-strong accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">
                        {getLocalizedWebhookEventLabel(eventType, locale)}
                      </p>
                      <p className="truncate text-[11px] text-ink-secondary tabular-mono">
                        {eventType}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
          {fieldErrors.events ? (
            <p className="text-xs text-danger-text">{fieldErrors.events}</p>
          ) : null}
        </div>

        {/* 超时与最大重试配置 */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="webhook-timeout" required>
              {t.webhooks.fieldTimeoutMs}
            </FieldLabel>
            <Input
              id="webhook-timeout"
              type="number"
              min={1000}
              max={30000}
              step={500}
              value={timeoutMs}
              onChange={(event) => {
                setTimeoutMs(event.target.value);
                setFieldErrors((prev) => ({ ...prev, timeoutMs: undefined }));
              }}
              hasError={Boolean(fieldErrors.timeoutMs)}
              aria-describedby={
                fieldErrors.timeoutMs
                  ? "webhook-timeout-error"
                  : "webhook-timeout-hint"
              }
              disabled={isSubmitting}
              className="tabular-mono"
            />
            {fieldErrors.timeoutMs ? (
              <p id="webhook-timeout-error" className="text-xs text-danger-text">
                {fieldErrors.timeoutMs}
              </p>
            ) : (
              <p
                id="webhook-timeout-hint"
                className="text-[11px] text-ink-secondary"
              >
                {t.webhooks.fieldTimeoutHint}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <FieldLabel htmlFor="webhook-retries" required>
              {t.webhooks.fieldMaxRetries}
            </FieldLabel>
            <Input
              id="webhook-retries"
              type="number"
              min={0}
              max={10}
              step={1}
              value={maxRetries}
              onChange={(event) => {
                setMaxRetries(event.target.value);
                setFieldErrors((prev) => ({ ...prev, maxRetries: undefined }));
              }}
              hasError={Boolean(fieldErrors.maxRetries)}
              aria-describedby={
                fieldErrors.maxRetries
                  ? "webhook-retries-error"
                  : "webhook-retries-hint"
              }
              disabled={isSubmitting}
              className="tabular-mono"
            />
            {fieldErrors.maxRetries ? (
              <p id="webhook-retries-error" className="text-xs text-danger-text">
                {fieldErrors.maxRetries}
              </p>
            ) : (
              <p
                id="webhook-retries-hint"
                className="text-[11px] text-ink-secondary"
              >
                {t.webhooks.fieldMaxRetriesHint}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-hairline pt-4">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={isSubmitting}
          >
            {t.common.cancel}
          </Button>
          <Button
            type="submit"
            variant="accent"
            size="sm"
            isLoading={isSubmitting}
            loadingText={isEdit ? t.common.saving : t.common.creating}
          >
            {isEdit ? t.common.save : t.common.create}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
