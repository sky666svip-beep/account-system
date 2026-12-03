"use client";

import * as React from "react";
import {
  PasswordInput as SharedPasswordInput,
  type PasswordInputProps as SharedPasswordInputProps,
} from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

export type PasswordInputProps = Omit<
  SharedPasswordInputProps,
  "showPasswordLabel" | "hidePasswordLabel"
>;

/** 门户密码输入框（薄封装共享 PasswordInput 并注入双语无障碍文案） */
export const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput(props, ref) {
    const { t } = useLocale();
    return (
      <SharedPasswordInput
        ref={ref}
        showPasswordLabel={t.auth.showPassword}
        hidePasswordLabel={t.auth.hidePassword}
        {...props}
      />
    );
  }
);
