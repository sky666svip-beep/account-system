"use client";

import * as React from "react";
import { PasswordStrengthMeter as SharedPasswordStrengthMeter } from "@account-system/shared/ui";
import { useLocale } from "@/components/layout/LocaleProvider";

interface PasswordStrengthMeterProps {
  password: string;
  className?: string;
}

/** 门户实时密码强度指示条与 4 项规则清单（复用共享原语，统一 --warning 语义令牌） */
export function PasswordStrengthMeter({
  password,
  className,
}: PasswordStrengthMeterProps) {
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
