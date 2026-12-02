"use client";

import * as React from "react";
import { Check, Circle, X } from "lucide-react";
import {
  evaluatePasswordStrength,
  type PasswordStrengthLevel,
} from "@/lib/validations/auth";
import { useLocale } from "@/components/layout/LocaleProvider";
import { cn } from "@/lib/utils";

interface PasswordStrengthMeterProps {
  password: string;
  className?: string;
}

const LEVEL_STYLES: Record<
  PasswordStrengthLevel,
  { textClass: string; activeBarClass: string; filledBars: number }
> = {
  weak: {
    textClass: "text-danger-text",
    activeBarClass: "bg-danger",
    filledBars: 1,
  },
  medium: {
    textClass: "text-amber-700 dark:text-amber-400",
    activeBarClass: "bg-amber-500",
    filledBars: 2,
  },
  strong: {
    textClass: "text-accent-text",
    activeBarClass: "bg-accent",
    filledBars: 3,
  },
};

/** 瑞士极简实时密码强度指示条与 4 项规则清单（双语支持） */
export function PasswordStrengthMeter({
  password,
  className,
}: PasswordStrengthMeterProps) {
  const { t } = useLocale();
  const { score, level, checks } = React.useMemo(
    () => evaluatePasswordStrength(password),
    [password]
  );

  const hasInput = password.length > 0;
  const style = LEVEL_STYLES[level];
  const filledBars = hasInput ? style.filledBars : 0;

  const levelLabelMap: Record<PasswordStrengthLevel, string> = {
    weak: t.auth.strengthWeak,
    medium: t.auth.strengthMedium,
    strong: t.auth.strengthStrong,
  };

  const rules: ReadonlyArray<{
    key: "length" | "hasUpper" | "hasLower" | "hasNumber";
    label: string;
  }> = [
    { key: "length", label: t.auth.ruleLength },
    { key: "hasUpper", label: t.auth.ruleUpper },
    { key: "hasLower", label: t.auth.ruleLower },
    { key: "hasNumber", label: t.auth.ruleNumber },
  ];

  return (
    <div
      className={cn(
        "rounded-md border border-hairline bg-canvas px-3 py-2.5",
        className
      )}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-ink-secondary">
          {t.auth.strengthLabel}
        </span>
        <span
          className={cn(
            "font-medium tabular-mono",
            hasInput ? style.textClass : "text-ink-secondary"
          )}
          aria-live="polite"
        >
          {hasInput ? levelLabelMap[level] : t.common.none}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label={t.auth.strengthLabel}
        aria-valuenow={score}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-2 grid grid-cols-3 gap-1.5"
      >
        {[1, 2, 3].map((segment) => (
          <span
            key={segment}
            className={cn(
              "h-1 rounded-full transition-colors duration-150 ease-out",
              segment <= filledBars ? style.activeBarClass : "bg-surface-subtle"
            )}
          />
        ))}
      </div>

      <ul className="mt-2.5 grid grid-cols-1 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-2">
        {rules.map(({ key, label }) => {
          const passed = checks[key];
          return (
            <li
              key={key}
              className={cn(
                "flex items-center gap-1.5 transition-colors duration-150",
                passed ? "text-ink" : "text-ink-secondary"
              )}
            >
              {passed ? (
                <span
                  className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text"
                  aria-hidden="true"
                >
                  <Check className="h-2.5 w-2.5 stroke-[2.75]" />
                </span>
              ) : (
                <Circle
                  className="h-3.5 w-3.5 shrink-0 text-ink-secondary/50"
                  aria-hidden="true"
                />
              )}
              <span>{label}</span>
            </li>
          );
        })}
      </ul>

      {hasInput && !checks.noWhitespace ? (
        <p
          role="alert"
          className="mt-2 flex items-center gap-1.5 border-t border-hairline pt-2 text-xs text-danger-text"
        >
          <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t.auth.whitespaceWarning}</span>
        </p>
      ) : null}
    </div>
  );
}
