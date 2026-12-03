"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, KeyRound, Mail } from "lucide-react";
import { getLocalizedApiError } from "@/lib/i18n";
import { resetPasswordSchema, sendCodeSchema } from "@account-system/shared/validations";
import type {
  ApiResponse,
  ResetPasswordResult,
  SendCodeResult,
} from "@account-system/shared/types";
import { AuthShell } from "@/components/auth/AuthShell";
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
import { Button } from "@account-system/shared/ui";
import { FieldLabel, Input } from "@account-system/shared/ui";
import { useToast } from "@/components/ui/Toast";

interface ResetFormValues {
  email: string;
  code: string;
  newPassword: string;
  confirmPassword: string;
}

type ResetFieldErrors = Partial<Record<keyof ResetFormValues, string>>;

function parseRetryAfterSeconds(response: Response): number | undefined {
  const raw = response.headers.get("Retry-After");
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

export default function ForgotPasswordPage() {
  const router = useRouter();
  const toast = useToast();
  const { locale, t } = useLocale();

  const [values, setValues] = React.useState<ResetFormValues>({
    email: "",
    code: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [fieldErrors, setFieldErrors] = React.useState<ResetFieldErrors>({});
  const [hasSubmitted, setHasSubmitted] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    setFieldErrors({});
    setFormError(null);
  }, [locale]);

  const extractErrors = React.useCallback(
    (nextValues: ResetFormValues): ResetFieldErrors => {
      const result = resetPasswordSchema.safeParse(nextValues);
      if (result.success) return {};

      const errors: ResetFieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof ResetFormValues | undefined;
        if (key && !(key in errors)) {
          errors[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      return errors;
    },
    [locale, t]
  );

  const handleFieldChange = <K extends keyof ResetFormValues>(
    key: K,
    rawValue: ResetFormValues[K]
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
      }));
    }
  };

  const handleBlurField = (key: keyof ResetFormValues) => {
    if (!values[key] && !hasSubmitted) return;
    const nextErrors = extractErrors(values);
    setFieldErrors((prev) => ({ ...prev, [key]: nextErrors[key] }));
  };

  const handleSendCode = async (): Promise<SendCodeOutcome> => {
    setFormError(null);

    const parsed = sendCodeSchema.safeParse({
      email: values.email,
      purpose: "reset_password",
    });

    if (!parsed.success) {
      const emailIssue = parsed.error.issues.find(
        (issue) => issue.path[0] === "email"
      );
      setFieldErrors((prev) => ({
        ...prev,
        email: emailIssue
          ? localizeValidationMessage(emailIssue.message, locale, t)
          : t.auth.enterValidEmailFirst,
      }));
      return { startCooldown: false };
    }

    setFieldErrors((prev) => ({ ...prev, email: undefined }));

    try {
      const response = await fetch("/api/auth/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(parsed.data),
      });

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

        if (payload && !payload.ok && payload.error.fieldErrors?.email) {
          setFieldErrors((prev) => ({
            ...prev,
            email: localizeValidationMessage(
              payload.error.fieldErrors?.email ?? "",
              locale,
              t
            ),
          }));
        }
        setFormError(errorMsg);
        toast.error(errorMsg);

        if (response.status === 429 && retryAfter && retryAfter <= 120) {
          return { startCooldown: true, cooldownSeconds: retryAfter };
        }
        return { startCooldown: false };
      }

      toast.success(t.auth.codeSentToast);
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

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setHasSubmitted(true);
    setFormError(null);

    const parsed = resetPasswordSchema.safeParse(values);
    if (!parsed.success) {
      setFieldErrors(extractErrors(values));
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(parsed.data),
      });

      let payload: ApiResponse<ResetPasswordResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<ResetPasswordResult>;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || !payload.ok) {
        if (payload && !payload.ok) {
          if (payload.error.fieldErrors) {
            setFieldErrors(
              localizeFieldErrors<keyof ResetFormValues>(
                payload.error.fieldErrors,
                locale,
                t
              )
            );
          }
          setFormError(
            getLocalizedApiError(
              payload.error.code,
              payload.error.message,
              locale
            )
          );
        } else if (response.status === 429) {
          setFormError(getLocalizedApiError("RATE_LIMITED", "", locale));
        } else {
          setFormError(
            getLocalizedApiError("PASSWORD_RESET_FAILED", "", locale)
          );
        }
        setIsSubmitting(false);
        return;
      }

      toast.success(t.auth.forgotSuccessToast);
      router.push("/login");
      router.refresh();
    } catch {
      setFormError(t.common.networkError);
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell
      title={t.auth.forgotTitle}
      subtitle={t.auth.forgotSubtitle}
      maxWidthClass="max-w-[440px]"
    >
      {formError ? (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2.5 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger-text"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{formError}</span>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="reset-email" required>
            {t.auth.emailLabel}
          </FieldLabel>
          <div className="relative">
            <Mail
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
              aria-hidden="true"
            />
            <Input
              id="reset-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder={t.auth.emailPlaceholder}
              value={values.email}
              onChange={(event) => handleFieldChange("email", event.target.value)}
              onBlur={() => handleBlurField("email")}
              hasError={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? "reset-email-error" : undefined}
              disabled={isSubmitting}
              className="pl-9"
            />
          </div>
          {fieldErrors.email ? (
            <p id="reset-email-error" className="text-xs text-danger-text">
              {fieldErrors.email}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="reset-code" required>
            {t.auth.codeLabel}
          </FieldLabel>
          <div className="flex items-stretch gap-2">
            <div className="relative min-w-0 flex-1">
              <KeyRound
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <Input
                id="reset-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder={t.auth.codePlaceholder}
                value={values.code}
                onChange={(event) => handleFieldChange("code", event.target.value)}
                onBlur={() => handleBlurField("code")}
                hasError={Boolean(fieldErrors.code)}
                aria-describedby={fieldErrors.code ? "reset-code-error" : undefined}
                disabled={isSubmitting}
                className="pl-9 tabular-mono tracking-[0.18em]"
              />
            </div>
            <SendCodeButton onSend={handleSendCode} disabled={isSubmitting} />
          </div>
          {fieldErrors.code ? (
            <p id="reset-code-error" className="text-xs text-danger-text">
              {fieldErrors.code}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="reset-new-password" required>
            {t.auth.newPasswordLabel}
          </FieldLabel>
          <PasswordInput
            id="reset-new-password"
            name="newPassword"
            autoComplete="new-password"
            maxLength={64}
            placeholder={t.auth.newPasswordPlaceholder}
            value={values.newPassword}
            onChange={(event) =>
              handleFieldChange("newPassword", event.target.value)
            }
            onBlur={() => handleBlurField("newPassword")}
            hasError={Boolean(fieldErrors.newPassword)}
            aria-describedby={
              fieldErrors.newPassword ? "reset-new-password-error" : undefined
            }
            disabled={isSubmitting}
          />
          {fieldErrors.newPassword ? (
            <p id="reset-new-password-error" className="text-xs text-danger-text">
              {fieldErrors.newPassword}
            </p>
          ) : null}
          <PasswordStrengthMeter password={values.newPassword} className="mt-2" />
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="reset-confirm-password" required>
            {t.auth.confirmPasswordLabel}
          </FieldLabel>
          <PasswordInput
            id="reset-confirm-password"
            name="confirmPassword"
            autoComplete="new-password"
            maxLength={64}
            placeholder={t.auth.confirmPasswordPlaceholder}
            value={values.confirmPassword}
            onChange={(event) =>
              handleFieldChange("confirmPassword", event.target.value)
            }
            onBlur={() => handleBlurField("confirmPassword")}
            hasError={Boolean(fieldErrors.confirmPassword)}
            aria-describedby={
              fieldErrors.confirmPassword
                ? "reset-confirm-password-error"
                : undefined
            }
            disabled={isSubmitting}
          />
          {fieldErrors.confirmPassword ? (
            <p
              id="reset-confirm-password-error"
              className="text-xs text-danger-text"
            >
              {fieldErrors.confirmPassword}
            </p>
          ) : null}
        </div>

        <p className="rounded-md border border-hairline bg-canvas px-3 py-2 text-[11px] leading-relaxed text-ink-secondary">
          {t.auth.forgotNotice}
        </p>

        <div className="pt-1">
          <Button
            type="submit"
            variant="accent"
            size="lg"
            isLoading={isSubmitting}
            loadingText={t.auth.forgotSubmitting}
            className="w-full"
          >
            <span>{t.auth.forgotSubmit}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </form>

      <p className="mt-5 text-center text-xs text-ink-secondary">
        <Link
          href="/login"
          className="cursor-pointer rounded-sm font-medium text-accent-text transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          {t.auth.backToLoginLink}
        </Link>
      </p>
    </AuthShell>
  );
}
