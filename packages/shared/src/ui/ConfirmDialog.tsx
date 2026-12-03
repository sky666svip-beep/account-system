"use client";

import * as React from "react";
import { AlertTriangle } from "lucide-react";
import { Button, type ButtonVariant } from "./Button";
import { FieldLabel, Input } from "./Input";
import { Modal } from "./Modal";

export interface ConfirmDialogLabels {
  cancel?: string;
  confirm?: string;
  close?: string;
  reasonLabel?: string;
  optionalLabel?: string;
  reasonPlaceholder?: string;
}

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason?: string) => Promise<void> | void;
  title: string;
  description: string;
  confirmLabel?: string;
  confirmVariant?: ButtonVariant;
  isLoading?: boolean;
  /** 是否提供可选操作备注输入框（如写入审计备注） */
  withReasonInput?: boolean;
  /** 可选多语言文案覆盖（零 LocaleProvider 耦合） */
  labels?: ConfirmDialogLabels;
}

const DEFAULT_LABELS: Required<ConfirmDialogLabels> = {
  cancel: "取消",
  confirm: "确认",
  close: "关闭",
  reasonLabel: "操作备注",
  optionalLabel: "选填",
  reasonPlaceholder: "可选填写操作原因，将记入审计日志",
};

/** 高危操作统一二次确认对话框（瑞士极简风格，零 LocaleProvider 耦合） */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  confirmVariant = "danger",
  isLoading = false,
  withReasonInput = false,
  labels,
}: ConfirmDialogProps) {
  const merged = { ...DEFAULT_LABELS, ...labels };
  const reasonId = React.useId();
  const [reason, setReason] = React.useState("");

  React.useEffect(() => {
    if (!open) {
      setReason("");
    }
  }, [open]);

  const handleConfirm = async () => {
    await onConfirm(withReasonInput ? reason.trim() || undefined : undefined);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      maxWidthClass="max-w-md"
      preventClose={isLoading}
      closeLabel={merged.close}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={isLoading}
          >
            {merged.cancel}
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            size="sm"
            isLoading={isLoading}
            onClick={() => void handleConfirm()}
          >
            {confirmLabel ?? merged.confirm}
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        {confirmVariant === "danger" ? (
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-danger-border bg-danger-soft text-danger-text">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </div>
        ) : null}
        <p className="text-sm leading-relaxed text-ink-secondary">
          {description}
        </p>
      </div>

      {withReasonInput ? (
        <div className="mt-4 space-y-1.5">
          <FieldLabel htmlFor={reasonId}>
            {merged.reasonLabel} ({merged.optionalLabel})
          </FieldLabel>
          <Input
            id={reasonId}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={merged.reasonPlaceholder}
            maxLength={200}
            disabled={isLoading}
          />
        </div>
      ) : null}
    </Modal>
  );
}
