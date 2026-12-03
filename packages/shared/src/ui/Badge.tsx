import * as React from "react";
import { cn } from "../utils";

export type BadgeVariant =
  | "emerald"
  | "neutral"
  | "warning"
  | "danger"
  | "outline";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  dot?: boolean;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  emerald: "bg-accent-soft text-accent-text border-accent-border",
  neutral: "bg-surface-subtle text-ink-secondary border-hairline",
  warning: "bg-warning-soft text-warning-text border-warning-border",
  danger: "bg-danger-soft text-danger-text border-danger-border",
  outline: "bg-transparent text-ink-secondary border-hairline",
};

const DOT_CLASSES: Record<BadgeVariant, string> = {
  emerald: "bg-accent",
  neutral: "bg-ink-secondary",
  warning: "bg-warning",
  danger: "bg-danger",
  outline: "bg-ink-secondary",
};

/** 轻量状态徽标组件（支持 emerald / neutral / warning / danger / outline 五种语义变体） */
export function Badge({
  className,
  variant = "neutral",
  dot = false,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium leading-tight whitespace-nowrap",
        VARIANT_CLASSES[variant],
        className
      )}
      {...props}
    >
      {dot ? (
        <span
          className={cn(
            "h-1.5 w-1.5 rounded-full shrink-0",
            DOT_CLASSES[variant]
          )}
          aria-hidden="true"
        />
      ) : null}
      {children}
    </span>
  );
}
