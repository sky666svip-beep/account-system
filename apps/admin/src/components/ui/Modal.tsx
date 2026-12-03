"use client";

import * as React from "react";
import {
  Modal as SharedModal,
  type ModalProps as SharedModalProps,
} from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

export type ModalProps = Omit<SharedModalProps, "closeLabel">;

/** 后台模态弹窗（薄封装共享 Modal，继承焦点陷阱与 onCloseRef 防抖并注入双语关闭文案） */
export function Modal(props: ModalProps) {
  const { t } = useLocale();
  return <SharedModal closeLabel={t.common.close} {...props} />;
}
