"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  KeyRound,
  Lock,
  Mail,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { formatMessage, getLocalizedApiError } from "@/lib/i18n";
import type {
  AccountProfile,
  ApiResponse,
  ChangePasswordResult,
  SendCodeResult,
} from "@account-system/shared/types";
import {
  changePasswordSchema,
  otpCodeSchema,
  strongPasswordSchema,
} from "@account-system/shared/validations";
import { z } from "zod";
import { PasswordInput } from "@/components/auth/PasswordInput";
import { PasswordStrengthMeter } from "@/components/auth/PasswordStrengthMeter";
import {
  SendCodeButton,
  type SendCodeOutcome,
} from "@/components/auth/SendCodeButton";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Badge } from "@account-system/shared/ui";
import { Button } from "@account-system/shared/ui";
import { Card, CardFooter } from "@account-system/shared/ui";
import { FieldLabel, Input } from "@account-system/shared/ui";
import { useToast } from "@/components/ui/Toast";

interface ChangePasswordFormProps {
  account: AccountProfile;
  /** 是否已设置本地密码（纯 OAuth 账户为 false 时切为免原密码初始设密模式） */
  hasPassword?: boolean;
  onSuccess?: () => void;
}

const initialPasswordClientSchema = z
  .object({
    code: otpCodeSchema,
    newPassword: strongPasswordSchema,
    confirmPassword: z
      .string({ required_error: "请再次输入新密码" })
      .min(1, "请再次输入新密码"),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "两次输入的密码不一致",
      });
    }
  });

interface ChangePasswordValues {
  code: string;
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

type ChangePasswordFieldErrors = Partial<
  Record<keyof ChangePasswordValues, string>
>;

const INITIAL_VALUES: ChangePasswordValues = {
  code: "",
  currentPassword: "",
  newPassword: "",
  confirmPassword: "",
};

function parseRetryAfterSeconds(response: Response): number | undefined {
  const raw = response.headers.get("Retry-After");
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

/** 安全中心密码修改面板（双语 + 分区双栏瑞士极简卡片布局） */
export function ChangePasswordForm({
  account,
  hasPassword = true,
  onSuccess,
}: ChangePasswordFormProps) {
  const router = useRouter();
  const toast = useToast();
  const { locale, t } = useLocale();

  const [values, setValues] =
    React.useState<ChangePasswordValues>(INITIAL_VALUES);
  const [fieldErrors, setFieldErrors] = React.useState<ChangePasswordFieldErrors>(
    {}
  );
  const [hasSubmitted, setHasSubmitted] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);

  React.useEffect(() => {
    setFieldErrors({});
    setFormError(null);
  }, [locale]);

  const extractErrors = React.useCallback(
    (nextValues: ChangePasswordValues): ChangePasswordFieldErrors => {
      const result = hasPassword
        ? changePasswordSchema.safeParse(nextValues)
        : initialPasswordClientSchema.safeParse(nextValues);
      if (result.success) return {};

      const errors: ChangePasswordFieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof ChangePasswordValues | undefined;
        if (key && !(key in errors)) {
          errors[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      return errors;
    },
    [hasPassword, locale, t]
  );

  const hasAnyInput = React.useMemo(
    () =>
      Boolean(
        values.code ||
          values.currentPassword ||
          values.newPassword ||
          values.confirmPassword
      ),
    [values]
  );

  const handleFieldChange = <K extends keyof ChangePasswordValues>(
    key: K,
    rawValue: ChangePasswordValues[K]
  ) => {
    const nextValue =
      key === "code" ? rawValue.replace(/\D/g, "").slice(0, 6) : rawValue;
    const nextValues = { ...values, [key]: nextValue };
    setValues(nextValues);
    setFormError(null);

    if (hasSubmitted || fieldErrors[key]) {
      const nextErrors = extractErrors(nextValues);
      setFieldErrors((prev) => ({
        ...prev,
        [key]: nextErrors[key],
        ...(key === "newPassword" && prev.confirmPassword
          ? { confirmPassword: nextErrors.confirmPassword }
          : {}),
        ...(key === "currentPassword" && prev.newPassword
          ? { newPassword: nextErrors.newPassword }
          : {}),
      }));
    }
  };

  const handleSendPasswordCode = async (): Promise<SendCodeOutcome> => {
    setFormError(null);

    try {
      const response = await fetch("/api/account/send-password-code", {
        method: "POST",
        credentials: "same-origin",
      });

      if (response.status === 401) {
        router.replace("/login");
        router.refresh();
        return { startCooldown: false };
      }

      let payload: ApiResponse<SendCodeResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<SendCodeResult>;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || !payload.ok) {
        const retryAfter = parseRetryAfterSeconds(response);
        const errorMsg =
          payload && !payload.ok
            ? getLocalizedApiError(
                payload.error.code,
                payload.error.message,
                locale
              )
            : response.status === 429
              ? getLocalizedApiError("OTP_COOLDOWN", "", locale)
              : getLocalizedApiError("MAIL_DELIVERY_FAILED", "", locale);

        setFormError(errorMsg);
        toast.error(errorMsg);

        if (response.status === 429 && retryAfter && retryAfter <= 120) {
          return { startCooldown: true, cooldownSeconds: retryAfter };
        }
        return { startCooldown: false };
      }

      toast.success(
        payload.data.maskedEmail
          ? formatMessage(t.auth.codeSentWithMask, {
              email: payload.data.maskedEmail,
            })
          : t.auth.codeSentToast
      );
      return {
        startCooldown: true,
        cooldownSeconds: payload.data.cooldownSeconds,
      };
    } catch {
      setFormError(t.common.networkError);
      toast.error(t.common.networkError);
      return { startCooldown: false };
    }
  };

  const handleReset = () => {
    setValues(INITIAL_VALUES);
    setFieldErrors({});
    setHasSubmitted(false);
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;

    setHasSubmitted(true);
    setFormError(null);

    const parsed = hasPassword
      ? changePasswordSchema.safeParse(values)
      : initialPasswordClientSchema.safeParse(values);
    if (!parsed.success) {
      setFieldErrors(extractErrors(values));
      return;
    }

    setFieldErrors({});
    setIsSaving(true);

    try {
      const response = await fetch("/api/account/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(parsed.data),
      });

      let payload: ApiResponse<ChangePasswordResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<ChangePasswordResult>;
      } catch {
        payload = null;
      }

      if (response.status === 401) {
        const isCurrentPasswordError =
          payload &&
          !payload.ok &&
          (Boolean(payload.error.fieldErrors?.currentPassword) ||
            payload.error.code.toUpperCase().includes("PASSWORD"));

        if (!isCurrentPasswordError) {
          router.replace("/login");
          router.refresh();
          return;
        }
      }

      if (!response.ok || !payload || !payload.ok) {
        if (payload && !payload.ok) {
          if (payload.error.fieldErrors) {
            setFieldErrors(
              localizeFieldErrors<keyof ChangePasswordValues>(
                payload.error.fieldErrors,
                locale,
                t
              )
            );
          }
          const message = getLocalizedApiError(
            payload.error.code,
            payload.error.message,
            locale
          );
          setFormError(message);
          toast.error(message);
        } else if (response.status === 429) {
          const message = getLocalizedApiError("RATE_LIMITED", "", locale);
          setFormError(message);
          toast.error(message);
        } else {
          const message = getLocalizedApiError(
            "PASSWORD_CHANGE_FAILED",
            "",
            locale
          );
          setFormError(message);
          toast.error(message);
        }
        return;
      }

      handleReset();
      toast.success(
        hasPassword
          ? t.security.changeSuccessToast
          : t.security.setPasswordSuccessToast
      );
      onSuccess?.();
      router.refresh();
    } catch {
      setFormError(t.common.networkError);
      toast.error(t.common.networkError);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="space-y-3 lg:col-span-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {hasPassword ? t.security.passwordTitle : t.security.setPasswordTitle}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
            {hasPassword ? t.security.passwordDesc : t.security.setPasswordDesc}
          </p>
        </div>

        <div className="rounded-lg border border-hairline bg-surface p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.statSessionProtectionLabel}
            </span>
            <span className="font-medium text-accent-text">
              {t.security.statProtectionAlgo}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.security.boundEmailLabel}
            </span>
            <span className="truncate font-medium text-ink tabular-mono">
              {account.email}
            </span>
          </div>
        </div>
      </div>

      <div className="lg:col-span-8">
        <Card className="overflow-hidden">
          <div className="border-b border-hairline bg-canvas/50 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold tracking-wider text-ink-secondary uppercase">
                {t.security.boundEmailLabel}
              </h3>
              <Badge variant="emerald" dot className="text-[11px]">
                {t.dashboard.emailBoundBadge}
              </Badge>
            </div>

            <div className="mt-4 flex flex-col gap-3 rounded-md border border-hairline bg-surface px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                <Mail
                  className="h-4 w-4 shrink-0 text-ink-secondary"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary">
                    <span className="truncate">{t.security.boundEmailHint}</span>
                    <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </p>
                  <p className="truncate text-sm font-medium text-ink tabular-mono">
                    {account.email}
                  </p>
                </div>
              </div>

              <SendCodeButton
                onSend={handleSendPasswordCode}
                disabled={isSaving}
                className="h-9 self-start sm:self-center"
              />
            </div>
          </div>

          <form onSubmit={handleSubmit} noValidate>
            <div className="p-5 sm:p-6 space-y-5">
              {formError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger-text"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{formError}</span>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <FieldLabel htmlFor="security-otp-code" required>
                  {t.security.codeLabel}
                </FieldLabel>
                <div className="relative">
                  <KeyRound
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                    aria-hidden="true"
                  />
                  <Input
                    id="security-otp-code"
                    name="code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder={t.security.codePlaceholder}
                    value={values.code}
                    onChange={(event) =>
                      handleFieldChange("code", event.target.value)
                    }
                    hasError={Boolean(fieldErrors.code)}
                    aria-describedby={
                      fieldErrors.code ? "security-otp-code-error" : undefined
                    }
                    disabled={isSaving}
                    className="pl-9 tabular-mono tracking-[0.18em]"
                  />
                </div>
                {fieldErrors.code ? (
                  <p id="security-otp-code-error" className="text-xs text-danger-text">
                    {fieldErrors.code}
                  </p>
                ) : null}
              </div>

              {hasPassword ? (
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="security-current-password" required>
                    {t.security.currentPasswordLabel}
                  </FieldLabel>
                  <PasswordInput
                    id="security-current-password"
                    name="currentPassword"
                    autoComplete="current-password"
                    maxLength={128}
                    placeholder={t.security.currentPasswordPlaceholder}
                    value={values.currentPassword}
                    onChange={(event) =>
                      handleFieldChange("currentPassword", event.target.value)
                    }
                    hasError={Boolean(fieldErrors.currentPassword)}
                    aria-describedby={
                      fieldErrors.currentPassword
                        ? "security-current-password-error"
                        : undefined
                    }
                    disabled={isSaving}
                  />
                  {fieldErrors.currentPassword ? (
                    <p
                      id="security-current-password-error"
                      className="text-xs text-danger-text"
                    >
                      {fieldErrors.currentPassword}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <FieldLabel htmlFor="security-new-password" required>
                  {t.security.newPasswordLabel}
                </FieldLabel>
                <PasswordInput
                  id="security-new-password"
                  name="newPassword"
                  autoComplete="new-password"
                  maxLength={64}
                  placeholder={t.security.newPasswordPlaceholder}
                  value={values.newPassword}
                  onChange={(event) =>
                    handleFieldChange("newPassword", event.target.value)
                  }
                  hasError={Boolean(fieldErrors.newPassword)}
                  aria-describedby={
                    fieldErrors.newPassword
                      ? "security-new-password-error"
                      : undefined
                  }
                  disabled={isSaving}
                />
                {fieldErrors.newPassword ? (
                  <p
                    id="security-new-password-error"
                    className="text-xs text-danger-text"
                  >
                    {fieldErrors.newPassword}
                  </p>
                ) : null}
                <PasswordStrengthMeter
                  password={values.newPassword}
                  className="mt-2"
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="security-confirm-password" required>
                  {t.security.confirmPasswordLabel}
                </FieldLabel>
                <PasswordInput
                  id="security-confirm-password"
                  name="confirmPassword"
                  autoComplete="new-password"
                  maxLength={64}
                  placeholder={t.security.confirmPasswordPlaceholder}
                  value={values.confirmPassword}
                  onChange={(event) =>
                    handleFieldChange("confirmPassword", event.target.value)
                  }
                  hasError={Boolean(fieldErrors.confirmPassword)}
                  aria-describedby={
                    fieldErrors.confirmPassword
                      ? "security-confirm-password-error"
                      : undefined
                  }
                  disabled={isSaving}
                />
                {fieldErrors.confirmPassword ? (
                  <p
                    id="security-confirm-password-error"
                    className="text-xs text-danger-text"
                  >
                    {fieldErrors.confirmPassword}
                  </p>
                ) : null}
              </div>
            </div>

            <CardFooter className="flex-wrap">
              <p className="text-xs text-ink-secondary">
                {t.security.revokeOthersConfirmDesc}
              </p>

              <div className="flex items-center gap-2.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleReset}
                  disabled={!hasAnyInput || isSaving}
                  className="h-9 px-3.5"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.common.reset}</span>
                </Button>

                <Button
                  type="submit"
                  variant="accent"
                  size="sm"
                  disabled={!hasAnyInput || isSaving}
                  isLoading={isSaving}
                  loadingText={t.security.submittingButton}
                  className="h-9 px-4"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {hasPassword
                      ? t.security.submitButton
                      : t.security.setPasswordSubmitButton}
                  </span>
                </Button>
              </div>
            </CardFooter>
          </form>
        </Card>
      </div>
    </div>
  );
}

/** 安全中心密码面板骨架屏 */
export function ChangePasswordSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12" aria-hidden="true">
      <div className="space-y-3 lg:col-span-4">
        <div className="h-5 w-28 animate-pulse rounded bg-surface-subtle" />
        <div className="h-4 w-full animate-pulse rounded bg-surface-subtle" />
        <div className="h-4 w-3/4 animate-pulse rounded bg-surface-subtle" />
        <div className="h-24 w-full animate-pulse rounded-lg bg-surface-subtle" />
      </div>
      <div className="lg:col-span-8">
        <Card className="p-6 space-y-5">
          <div className="h-16 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-24 w-full animate-pulse rounded-md bg-surface-subtle" />
        </Card>
      </div>
    </div>
  );
}
