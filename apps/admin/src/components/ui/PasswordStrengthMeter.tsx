"use client";

import * as React from "react";
import { Check, Copy, Dices } from "lucide-react";
import {
  Button,
  FieldLabel,
  PasswordStrengthMeter as SharedPasswordStrengthMeter,
} from "@account-system/shared/ui";
import { generateStrongPassword } from "@/lib/password-generator";
import { useLocale } from "@/components/layout/LocaleProvider";
import { useToast } from "@/components/ui/Toast";
import { PasswordInput } from "./PasswordInput";

/** 实时密码强度条与 4 项规则清单（薄封装共享原语并注入后台双语词典） */
export function PasswordStrengthMeter({
  password,
  className,
}: {
  password: string;
  className?: string;
}) {
  const { t } = useLocale();
  return (
    <SharedPasswordStrengthMeter
      password={password}
      className={className}
      labels={{
        strengthLabel: t.auth.strengthLabel,
        noneLabel: t.common.none,
        weakLabel: t.auth.strengthWeak,
        mediumLabel: t.auth.strengthMedium,
        strongLabel: t.auth.strengthStrong,
        ruleLength: t.auth.ruleLength,
        ruleUpper: t.auth.ruleUpper,
        ruleLower: t.auth.ruleLower,
        ruleNumber: t.auth.ruleNumber,
        whitespaceWarning: t.auth.whitespaceWarning,
      }}
    />
  );
}

interface StrongPasswordFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
  disabled?: boolean;
  allowGenerate?: boolean;
}

/** 集成强密码生成、一键复制与实时强度指示的后台密码输入组合控件 */
export function StrongPasswordField({
  id,
  label,
  value,
  onChange,
  error,
  hint,
  disabled = false,
  allowGenerate = true,
}: StrongPasswordFieldProps) {
  const { t } = useLocale();
  const toast = useToast();
  const [copied, setCopied] = React.useState(false);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleGenerate = () => {
    const nextPassword = generateStrongPassword(14);
    onChange(nextPassword);
    setCopied(false);
  };

  const handleCopy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(t.common.passwordCopied);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // 受限浏览器上下文忽略剪贴板错误
    }
  };

  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = error ? errorId : hint ? hintId : undefined;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldLabel htmlFor={id} required>
          {label}
        </FieldLabel>
        {allowGenerate ? (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleGenerate}
              disabled={disabled}
              className="h-7 px-2 text-xs"
            >
              <Dices className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{t.common.generatePassword}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void handleCopy()}
              disabled={disabled || !value}
              className="h-7 px-2 text-xs"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? t.common.copied : t.common.copy}</span>
            </Button>
          </div>
        ) : null}
      </div>

      <PasswordInput
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        hasError={Boolean(error)}
        aria-describedby={describedBy}
        disabled={disabled}
        autoComplete="new-password"
        className="tabular-mono"
      />

      {error ? (
        <p id={errorId} className="text-xs text-danger-text">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs text-ink-secondary">
          {hint}
        </p>
      ) : null}

      <PasswordStrengthMeter password={value} />
    </div>
  );
}
