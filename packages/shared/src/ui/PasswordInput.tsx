"use client";

import * as React from "react";
import { Eye, EyeOff, Lock } from "lucide-react";
import { cn } from "../utils";
import { Input, type InputProps } from "./Input";

export interface PasswordInputProps extends Omit<InputProps, "type"> {
  /** 是否在左侧渲染锁形图标（默认 true） */
  withLeadingIcon?: boolean;
  /** 显示密码按钮无障碍文案 */
  showPasswordLabel?: string;
  /** 隐藏密码按钮无障碍文案 */
  hidePasswordLabel?: string;
}

/** 带显隐切换按钮的密码输入框（零 LocaleProvider 耦合，支持外部按语言注入无障碍文案） */
export const PasswordInput = React.forwardRef<
  HTMLInputElement,
  PasswordInputProps
>(function PasswordInput(
  {
    className,
    withLeadingIcon = true,
    showPasswordLabel = "显示密码",
    hidePasswordLabel = "隐藏密码",
    disabled,
    ...props
  },
  ref
) {
  const [visible, setVisible] = React.useState(false);
  const toggleLabel = visible ? hidePasswordLabel : showPasswordLabel;

  return (
    <div className="relative">
      {withLeadingIcon ? (
        <Lock
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
          aria-hidden="true"
        />
      ) : null}
      <Input
        ref={ref}
        type={visible ? "text" : "password"}
        disabled={disabled}
        className={cn(withLeadingIcon ? "pl-9 pr-10" : "pr-10", className)}
        {...props}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={toggleLabel}
        title={toggleLabel}
        disabled={disabled}
        className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-ink-secondary transition-colors duration-150 hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
      >
        {visible ? (
          <EyeOff className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Eye className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
});
