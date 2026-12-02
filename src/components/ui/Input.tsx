"use client";

import * as React from "react";
import * as LabelPrimitive from "@radix-ui/react-label";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/** 表单字段标签（基于 Radix Label 原语保障无障碍语义） */
export const FieldLabel = React.forwardRef<
  React.ComponentRef<typeof LabelPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof LabelPrimitive.Root> & {
    required?: boolean;
  }
>(function FieldLabel({ className, children, required, ...props }, ref) {
  return (
    <LabelPrimitive.Root
      ref={ref}
      className={cn(
        "inline-flex items-center gap-1 text-sm font-medium text-ink leading-none",
        "peer-disabled:cursor-not-allowed peer-disabled:opacity-60",
        className
      )}
      {...props}
    >
      <span>{children}</span>
      {required ? (
        <span className="text-danger" aria-hidden="true">
          *
        </span>
      ) : null}
    </LabelPrimitive.Root>
  );
});

const FIELD_BASE_CLASSES = cn(
  "w-full rounded-md border bg-surface text-sm text-ink placeholder:text-ink-secondary/70",
  "transition-colors duration-150 ease-out",
  "focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25",
  "disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-ink-secondary"
);

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
}

/** 单行输入框 */
export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  function Input({ className, hasError, type = "text", ...props }, ref) {
    return (
      <input
        ref={ref}
        type={type}
        aria-invalid={hasError || undefined}
        className={cn(
          FIELD_BASE_CLASSES,
          "h-10 px-3",
          hasError
            ? "border-danger focus-visible:border-danger focus-visible:ring-danger/25"
            : "border-hairline hover:border-hairline-strong",
          className
        )}
        {...props}
      />
    );
  }
);

export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  hasError?: boolean;
}

/** 多行文本域 */
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea({ className, hasError, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        aria-invalid={hasError || undefined}
        className={cn(
          FIELD_BASE_CLASSES,
          "min-h-[96px] px-3 py-2.5 leading-relaxed resize-y",
          hasError
            ? "border-danger focus-visible:border-danger focus-visible:ring-danger/25"
            : "border-hairline hover:border-hairline-strong",
          className
        )}
        {...props}
      />
    );
  }
);

export interface SelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement> {
  hasError?: boolean;
}

/** 瑞士极简下拉选择框（保留原生键盘与移动端交互） */
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  function Select({ className, hasError, children, ...props }, ref) {
    return (
      <div className="relative">
        <select
          ref={ref}
          aria-invalid={hasError || undefined}
          className={cn(
            FIELD_BASE_CLASSES,
            "h-10 appearance-none pl-3 pr-9 cursor-pointer",
            hasError
              ? "border-danger focus-visible:border-danger focus-visible:ring-danger/25"
              : "border-hairline hover:border-hairline-strong",
            className
          )}
          {...props}
        >
          {children}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
          aria-hidden="true"
        />
      </div>
    );
  }
);
