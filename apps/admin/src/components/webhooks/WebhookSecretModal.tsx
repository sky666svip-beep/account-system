"use client";

import * as React from "react";
import { AlertTriangle, Check, Copy, KeyRound } from "lucide-react";
import type { WebhookEndpointItem } from "@account-system/shared/types";
import { Button } from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

export interface RevealedWebhookSecret {
  mode: "created" | "rotated";
  endpoint: WebhookEndpointItem;
  secret: string;
}

interface WebhookSecretModalProps {
  revealed: RevealedWebhookSecret | null;
  onClose: () => void;
}

/** 一次性明文签名密钥揭示弹窗（关闭后不可再查明文） */
export function WebhookSecretModal({
  revealed,
  onClose,
}: WebhookSecretModalProps) {
  const { t } = useLocale();
  const toast = useToast();
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    setCopied(false);
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, [revealed]);

  const handleCopySecret = async () => {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed.secret);
      setCopied(true);
      toast.success(t.webhooks.secretCopiedToast);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // 忽略受限剪贴板
    }
  };

  return (
    <Modal
      open={Boolean(revealed)}
      onClose={onClose}
      title={
        revealed?.mode === "rotated"
          ? t.webhooks.secretModalTitleRotated
          : t.webhooks.secretModalTitleCreated
      }
      description={t.webhooks.secretModalDesc}
      maxWidthClass="max-w-lg"
      footer={
        <Button type="button" variant="accent" size="sm" onClick={onClose}>
          {t.webhooks.secretModalAcknowledge}
        </Button>
      }
    >
      {revealed ? (
        <div className="space-y-4">
          {/* 高危安全警示条 */}
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-md border border-warning-border bg-warning-soft px-3.5 py-3 text-xs text-warning-text"
          >
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0"
              aria-hidden="true"
            />
            <p className="leading-relaxed">{t.webhooks.secretModalWarning}</p>
          </div>

          {/* 端点摘要 */}
          <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5 text-xs">
            <p className="text-[11px] text-ink-secondary">
              {t.webhooks.secretModalEndpointLabel}
            </p>
            <p className="mt-1 font-semibold text-ink">
              {revealed.endpoint.name}
            </p>
            <p className="mt-0.5 break-all text-[11px] text-ink-secondary tabular-mono">
              {revealed.endpoint.url}
            </p>
          </div>

          {/* 完整明文密钥 + 一键复制 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
                <KeyRound
                  className="h-3.5 w-3.5 text-accent"
                  aria-hidden="true"
                />
                <span>{t.webhooks.secretModalSecretLabel}</span>
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleCopySecret()}
                className="h-7 px-2.5 text-xs"
              >
                {copied ? (
                  <Check
                    className="h-3.5 w-3.5 text-accent"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copied ? t.common.copied : t.common.copy}</span>
              </Button>
            </div>
            <div className="rounded-md border border-accent-border bg-canvas px-3.5 py-3">
              <code
                data-testid="webhook-secret-value"
                className="block select-all break-all font-mono text-xs font-medium text-ink"
              >
                {revealed.secret}
              </code>
            </div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
