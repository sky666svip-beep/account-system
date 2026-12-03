"use client";

import * as React from "react";
import {
  ToastProvider as SharedToastProvider,
  useToast,
  type ToastContextValue,
  type ToastTone,
} from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

export { useToast, type ToastContextValue, type ToastTone };

/** 门户通知容器：复用共享 ToastProvider 并注入当前界面语言的关闭按钮文案 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { t } = useLocale();
  return (
    <SharedToastProvider closeLabel={t.common.close}>
      {children}
    </SharedToastProvider>
  );
}
