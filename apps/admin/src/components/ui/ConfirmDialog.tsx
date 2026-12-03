"use client";

import * as React from "react";
import {
  ConfirmDialog as SharedConfirmDialog,
  type ConfirmDialogProps as SharedConfirmDialogProps,
} from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

export type ConfirmDialogProps = Omit<SharedConfirmDialogProps, "labels">;

/** 高危管理操作统一二次确认对话框（薄封装共享 ConfirmDialog 并注入后台双语词典） */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { t } = useLocale();
  return (
    <SharedConfirmDialog
      labels={{
        cancel: t.common.cancel,
        confirm: t.common.confirm,
        close: t.common.close,
        reasonLabel: t.common.reasonLabel,
        optionalLabel: t.common.optional,
        reasonPlaceholder: t.common.reasonPlaceholder,
      }}
      {...props}
    />
  );
}
