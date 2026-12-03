"use client";

import * as React from "react";
import { Check, Circle, X } from "lucide-react";
import { cn } from "../utils";
import {
  evaluatePasswordStrength,
  type PasswordStrengthLevel,
} from "../validations/auth";

export interface PasswordStrengthLabels {
  strengthLabel?: string;
  noneLabel?: string;
  weakLabel?: string;
  mediumLabel?: string;
  strongLabel?: string;
  ruleLength?: string;
  ruleUpper?: string;
  ruleLower?: string;
  ruleNumber?: string;
  whitespaceWarning?: string;
}

export interface PasswordStrengthMeterProps {
  password: string;
  className?: string;
  /** 可选多语言文案覆盖（默认提供中文文案，零 LocaleProvider 耦合） */
  labels?: PasswordStrengthLabels;
}

const DEFAULT_LABELS: Required<PasswordStrengthLabels> = {
  strengthLabel: "密码强度",
  noneLabel: "—",
  weakLabel: "弱",
  mediumLabel: "中",
  strongLabel: "强",
  ruleLength: "至少 8 位字符",
  ruleUpper: "包含大写字母",
  ruleLower: "包含小写字母",
  ruleNumber: "包含数字",
  whitespaceWarning: "密码中不能包含空白字符",
};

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
    textClass: "text-warning-text",
    activeBarClass: "bg-warning",
    filledBars: 2,
  },
  strong: {
    textClass: "text-accent-text",
    activeBarClass: "bg-accent",
    filledBars: 3,
  },
};

/** 瑞士极简实时密码强度指示条与 4 项规则清单（统一使用 --warning / --danger / --accent 设计令牌） */
export function PasswordStrengthMeter({
  password,
  className,
  labels,
}: PasswordStrengthMeterProps) {
  const merged = { ...DEFAULT_LABELS, ...labels };
  const { score, level, checks } = React.useMemo(
    () => evaluatePasswordStrength(password),
    [password]
  );

  const hasInput = password.length > 0;
  const style = LEVEL_STYLES[level];
  const filledBars = hasInput ? style.filledBars : 0;

  const levelLabelMap: Record<PasswordStrengthLevel, string> = {
    weak: merged.weakLabel,
    medium: merged.mediumLabel,
    strong: merged.strongLabel,
  };

  const rules: ReadonlyArray<{
    key: "length" | "hasUpper" | "hasLower" | "hasNumber";
    label: string;
  }> = [
    { key: "length", label: merged.ruleLength },
    { key: "hasUpper", label: merged.ruleUpper },
    { key: "hasLower", label: merged.ruleLower },
    { key: "hasNumber", label: merged.ruleNumber },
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
          {merged.strengthLabel}
        </span>
        <span
          className={cn(
            "font-medium tabular-mono",
            hasInput ? style.textClass : "text-ink-secondary"
          )}
          aria-live="polite"
        >
          {hasInput ? levelLabelMap[level] : merged.noneLabel}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label={merged.strengthLabel}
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
          <span>{merged.whitespaceWarning}</span>
        </p>
      ) : null}
    </div>
  );
}
