"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Info,
  KeyRound,
  Mail,
  UserRound,
} from "lucide-react";
import { getLocalizedApiError } from "@/lib/i18n";
import { registerSchema, sendCodeSchema } from "@account-system/shared/validations";
import { sanitizeRedirectPath } from "@account-system/shared/validations";
import type { ApiResponse, RegisterResult, SendCodeResult } from "@account-system/shared/types";
import { AuthShell } from "@/components/auth/AuthShell";
import { OAuthProvidersSection } from "@/components/auth/OAuthProvidersSection";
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

interface RegisterFormValues {
  email: string;
  code: string;
  displayName: string;
  password: string;
  confirmPassword: string;
}

type RegisterFieldErrors = Partial<Record<keyof RegisterFormValues, string>>;

function parseRetryAfterSeconds(response: Response): number | undefined {
  const raw = response.headers.get("Retry-After");
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

function RegisterPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { locale, t } = useLocale();

  const redirectTarget = React.useMemo(
    () => sanitizeRedirectPath(searchParams.get("next")),
    [searchParams]
  );
  const rawOAuthError = searchParams.get("oauth_error");
  const loginHref =
    redirectTarget !== "/dashboard"
      ? `/login?next=${encodeURIComponent(redirectTarget)}`
      : "/login";

  const [values, setValues] = React.useState<RegisterFormValues>({
    email: "",
    code: "",
    displayName: "",
    password: "",
    confirmPassword: "",
  });
  const [fieldErrors, setFieldErrors] = React.useState<RegisterFieldErrors>({});
  const [hasSubmitted, setHasSubmitted] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [dismissedOAuthError, setDismissedOAuthError] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  const oauthErrorMessage = React.useMemo(() => {
    if (!rawOAuthError || dismissedOAuthError) return null;
    return getLocalizedApiError(rawOAuthError, "", locale);
  }, [rawOAuthError, dismissedOAuthError, locale]);

  const activeErrorMessage = formError ?? oauthErrorMessage;

  React.useEffect(() => {
    setFieldErrors({});
    setFormError(null);
  }, [locale]);

  const extractErrors = React.useCallback(
    (nextValues: RegisterFormValues): RegisterFieldErrors => {
      const result = registerSchema.safeParse(nextValues);
      if (result.success) return {};

      const errors: RegisterFieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof RegisterFormValues | undefined;
        if (key && !(key in errors)) {
          errors[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      return errors;
    },
    [locale, t]
  );

  const handleFieldChange = <K extends keyof RegisterFormValues>(
    key: K,
    rawValue: RegisterFormValues[K]
  ) => {
    const nextValue =
      key === "code" ? rawValue.replace(/\D/g, "").slice(0, 6) : rawValue;
    const nextValues = { ...values, [key]: nextValue };
    setValues(nextValues);
    setFormError(null);
    setDismissedOAuthError(true);

    if (hasSubmitted || fieldErrors[key]) {
      const nextErrors = extractErrors(nextValues);
      setFieldErrors((prev) => ({
        ...prev,
        [key]: nextErrors[key],
        ...(key === "password" && prev.confirmPassword
          ? { confirmPassword: nextErrors.confirmPassword }
          : {}),
      }));
    }
  };

  const handleBlurField = (key: keyof RegisterFormValues) => {
    if (!values[key] && !hasSubmitted) return;
    const nextErrors = extractErrors(values);
    setFieldErrors((prev) => ({ ...prev, [key]: nextErrors[key] }));
  };

  const handleSendCode = async (): Promise<SendCodeOutcome> => {
    setFormError(null);

    const parsed = sendCodeSchema.safeParse({
      email: values.email,
      purpose: "register",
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

    const parsed = registerSchema.safeParse(values);
    if (!parsed.success) {
      setFieldErrors(extractErrors(values));
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(parsed.data),
      });

      let payload: ApiResponse<RegisterResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<RegisterResult>;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || !payload.ok) {
        if (payload && !payload.ok) {
          if (payload.error.fieldErrors) {
            setFieldErrors(
              localizeFieldErrors<keyof RegisterFormValues>(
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
          setFormError(getLocalizedApiError("INTERNAL_ERROR", "", locale));
        }
        setIsSubmitting(false);
        return;
      }

      toast.success(t.auth.registerSuccessToast);
      router.push(redirectTarget);
      router.refresh();
    } catch {
      setFormError(t.common.networkError);
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell
      title={t.auth.registerTitle}
      subtitle={t.auth.registerSubtitle}
      maxWidthClass="max-w-[460px]"
    >
      {activeErrorMessage ? (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2.5 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger-text"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{activeErrorMessage}</span>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="register-email" required>
            {t.auth.emailLabel}
          </FieldLabel>
          <div className="relative">
            <Mail
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
              aria-hidden="true"
            />
            <Input
              id="register-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder={t.auth.emailPlaceholder}
              value={values.email}
              onChange={(event) => handleFieldChange("email", event.target.value)}
              onBlur={() => handleBlurField("email")}
              hasError={Boolean(fieldErrors.email)}
              aria-describedby={
                fieldErrors.email ? "register-email-error" : "register-email-hint"
              }
              disabled={isSubmitting}
              className="pl-9"
            />
          </div>
          {fieldErrors.email ? (
            <p id="register-email-error" className="text-xs text-danger-text">
              {fieldErrors.email}
            </p>
          ) : (
            <p
              id="register-email-hint"
              className="flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-secondary"
            >
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span>{t.auth.registerEmailHint}</span>
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="register-code" required>
            {t.auth.codeLabel}
          </FieldLabel>
          <div className="flex items-stretch gap-2">
            <div className="relative min-w-0 flex-1">
              <KeyRound
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <Input
                id="register-code"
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
                aria-describedby={
                  fieldErrors.code ? "register-code-error" : undefined
                }
                disabled={isSubmitting}
                className="pl-9 tabular-mono tracking-[0.18em]"
              />
            </div>
            <SendCodeButton onSend={handleSendCode} disabled={isSubmitting} />
          </div>
          {fieldErrors.code ? (
            <p id="register-code-error" className="text-xs text-danger-text">
              {fieldErrors.code}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="register-display-name" required>
            {t.auth.displayNameLabel}
          </FieldLabel>
          <div className="relative">
            <UserRound
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
              aria-hidden="true"
            />
            <Input
              id="register-display-name"
              name="displayName"
              type="text"
              autoComplete="name"
              maxLength={64}
              placeholder={t.auth.displayNamePlaceholder}
              value={values.displayName}
              onChange={(event) =>
                handleFieldChange("displayName", event.target.value)
              }
              onBlur={() => handleBlurField("displayName")}
              hasError={Boolean(fieldErrors.displayName)}
              aria-describedby={
                fieldErrors.displayName ? "register-display-name-error" : undefined
              }
              disabled={isSubmitting}
              className="pl-9"
            />
          </div>
          {fieldErrors.displayName ? (
            <p id="register-display-name-error" className="text-xs text-danger-text">
              {fieldErrors.displayName}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="register-password" required>
            {t.auth.passwordLabel}
          </FieldLabel>
          <PasswordInput
            id="register-password"
            name="password"
            autoComplete="new-password"
            maxLength={64}
            placeholder={t.auth.newPasswordPlaceholder}
            value={values.password}
            onChange={(event) => handleFieldChange("password", event.target.value)}
            onBlur={() => handleBlurField("password")}
            hasError={Boolean(fieldErrors.password)}
            aria-describedby={
              fieldErrors.password ? "register-password-error" : undefined
            }
            disabled={isSubmitting}
          />
          {fieldErrors.password ? (
            <p id="register-password-error" className="text-xs text-danger-text">
              {fieldErrors.password}
            </p>
          ) : null}
          <PasswordStrengthMeter password={values.password} className="mt-2" />
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="register-confirm-password" required>
            {t.auth.confirmPasswordLabel}
          </FieldLabel>
          <PasswordInput
            id="register-confirm-password"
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
                ? "register-confirm-password-error"
                : undefined
            }
            disabled={isSubmitting}
          />
          {fieldErrors.confirmPassword ? (
            <p
              id="register-confirm-password-error"
              className="text-xs text-danger-text"
            >
              {fieldErrors.confirmPassword}
            </p>
          ) : null}
        </div>

        <div className="pt-2">
          <Button
            type="submit"
            variant="accent"
            size="lg"
            isLoading={isSubmitting}
            loadingText={t.auth.registerSubmitting}
            className="w-full"
          >
            <span>{t.auth.registerSubmit}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </form>

      <OAuthProvidersSection
        redirectTarget={redirectTarget}
        disabled={isSubmitting}
      />

      <p className="mt-5 text-center text-xs text-ink-secondary">
        {t.auth.hasAccountPrompt}{" "}
        <Link
          href={loginHref}
          className="cursor-pointer rounded-sm font-medium text-accent-text transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          {t.auth.goToLoginLink}
        </Link>
      </p>
    </AuthShell>
  );
}

function RegisterPageFallback() {
  const { t } = useLocale();
  return (
    <AuthShell
      title={t.auth.registerTitle}
      subtitle={t.auth.registerSubtitle}
      maxWidthClass="max-w-[460px]"
    >
      <div className="mt-6 space-y-4" aria-hidden="true">
        <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
        <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
        <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
        <div className="h-11 w-full animate-pulse rounded-md bg-surface-subtle" />
      </div>
    </AuthShell>
  );
}

export default function RegisterPage() {
  return (
    <React.Suspense fallback={<RegisterPageFallback />}>
      <RegisterPageContent />
    </React.Suspense>
  );
}
