"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, ArrowRight, Check, KeyRound, Mail } from "lucide-react";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { getLocalizedApiError } from "@/lib/i18n";
import { loginSchema } from "@account-system/shared/validations";
import { sanitizeRedirectPath } from "@account-system/shared/validations";
import type { ApiResponse, LoginResult } from "@account-system/shared/types";
import { AuthShell } from "@/components/auth/AuthShell";
import { OAuthProvidersSection } from "@/components/auth/OAuthProvidersSection";
import { PasswordInput } from "@/components/auth/PasswordInput";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Button } from "@account-system/shared/ui";
import { FieldLabel, Input } from "@account-system/shared/ui";
import { useToast } from "@/components/ui/Toast";

interface FieldErrors {
  email?: string;
  password?: string;
}

function LoginPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { locale, t } = useLocale();

  const redirectTarget = React.useMemo(
    () => sanitizeRedirectPath(searchParams.get("next")),
    [searchParams]
  );
  const rawOAuthError = searchParams.get("oauth_error");
  const registerHref =
    redirectTarget !== "/dashboard"
      ? `/register?next=${encodeURIComponent(redirectTarget)}`
      : "/register";

  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [hasSubmitted, setHasSubmitted] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [dismissedOAuthError, setDismissedOAuthError] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [demoFilled, setDemoFilled] = React.useState(false);

  const oauthErrorMessage = React.useMemo(() => {
    if (!rawOAuthError || dismissedOAuthError) return null;
    return getLocalizedApiError(rawOAuthError, "", locale);
  }, [rawOAuthError, dismissedOAuthError, locale]);

  const activeErrorMessage = formError ?? oauthErrorMessage;

  const demoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (demoTimerRef.current) {
        clearTimeout(demoTimerRef.current);
      }
    };
  }, []);

  // 切换语言时清空旧语种的错误提示，避免残留另一语种文本
  React.useEffect(() => {
    setFieldErrors({});
    setFormError(null);
  }, [locale]);

  const extractErrors = React.useCallback(
    (nextEmail: string, nextPassword: string): FieldErrors => {
      const result = loginSchema.safeParse({
        email: nextEmail,
        password: nextPassword,
      });
      if (result.success) return {};

      const errors: FieldErrors = {};
      for (const issue of result.error.issues) {
        const field = issue.path[0];
        if (field === "email" && !errors.email) {
          errors.email = localizeValidationMessage(issue.message, locale, t);
        } else if (field === "password" && !errors.password) {
          errors.password = localizeValidationMessage(issue.message, locale, t);
        }
      }
      return errors;
    },
    [locale, t]
  );

  const handleEmailChange = (value: string) => {
    setEmail(value);
    setFormError(null);
    setDismissedOAuthError(true);
    if (hasSubmitted || fieldErrors.email) {
      const next = extractErrors(value, password);
      setFieldErrors((prev) => ({ ...prev, email: next.email }));
    }
  };

  const handlePasswordChange = (value: string) => {
    setPassword(value);
    setFormError(null);
    setDismissedOAuthError(true);
    if (hasSubmitted || fieldErrors.password) {
      const next = extractErrors(email, value);
      setFieldErrors((prev) => ({ ...prev, password: next.password }));
    }
  };

  const handleBlurField = (field: keyof FieldErrors) => {
    const next = extractErrors(email, password);
    setFieldErrors((prev) => ({ ...prev, [field]: next[field] }));
  };

  const demoEmail = PORTAL_BRAND.demoEmail;
  const demoPassword = PORTAL_BRAND.demoPassword;
  const showDemoQuickFill = Boolean(
    PORTAL_BRAND.demoMode && demoEmail && demoPassword
  );

  const handleFillDemoAccount = () => {
    if (!demoEmail || !demoPassword) return;
    setEmail(demoEmail);
    setPassword(demoPassword);
    setFieldErrors({});
    setFormError(null);
    setDemoFilled(true);
    if (demoTimerRef.current) {
      clearTimeout(demoTimerRef.current);
    }
    demoTimerRef.current = setTimeout(() => setDemoFilled(false), 1800);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setHasSubmitted(true);
    setFormError(null);

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setFieldErrors(extractErrors(email, password));
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(parsed.data),
      });

      let payload: ApiResponse<LoginResult> | null = null;
      try {
        payload = (await response.json()) as ApiResponse<LoginResult>;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || !payload.ok) {
        if (payload && !payload.ok) {
          if (payload.error.fieldErrors) {
            setFieldErrors(
              localizeFieldErrors<"email" | "password">(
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
        } else if (response.status === 401) {
          setFormError(getLocalizedApiError("INVALID_CREDENTIALS", "", locale));
        } else {
          setFormError(getLocalizedApiError("INTERNAL_ERROR", "", locale));
        }
        setIsSubmitting(false);
        return;
      }

      toast.success(t.auth.loginSuccessToast);
      router.push(redirectTarget);
      router.refresh();
    } catch {
      setFormError(t.common.networkError);
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell
      title={t.auth.loginTitle}
      subtitle={t.auth.loginSubtitle}
      maxWidthClass="max-w-[420px]"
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
          <FieldLabel htmlFor="login-email" required>
            {t.auth.emailLabel}
          </FieldLabel>
          <div className="relative">
            <Mail
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
              aria-hidden="true"
            />
            <Input
              id="login-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder={t.auth.emailPlaceholder}
              value={email}
              onChange={(event) => handleEmailChange(event.target.value)}
              onBlur={() => handleBlurField("email")}
              hasError={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? "login-email-error" : undefined}
              disabled={isSubmitting}
              className="pl-9"
            />
          </div>
          {fieldErrors.email ? (
            <p id="login-email-error" className="text-xs text-danger-text">
              {fieldErrors.email}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <FieldLabel htmlFor="login-password" required>
              {t.auth.passwordLabel}
            </FieldLabel>
            <Link
              href="/forgot-password"
              className="cursor-pointer rounded-sm text-xs font-medium text-accent-text transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              {t.auth.forgotPasswordLink}
            </Link>
          </div>
          <PasswordInput
            id="login-password"
            name="password"
            autoComplete="current-password"
            placeholder={t.auth.passwordPlaceholder}
            value={password}
            onChange={(event) => handlePasswordChange(event.target.value)}
            onBlur={() => handleBlurField("password")}
            hasError={Boolean(fieldErrors.password)}
            aria-describedby={
              fieldErrors.password ? "login-password-error" : undefined
            }
            disabled={isSubmitting}
          />
          {fieldErrors.password ? (
            <p id="login-password-error" className="text-xs text-danger-text">
              {fieldErrors.password}
            </p>
          ) : null}
        </div>

        <div className="pt-2">
          <Button
            type="submit"
            variant="accent"
            size="lg"
            isLoading={isSubmitting}
            loadingText={t.auth.loginSubmitting}
            className="w-full"
          >
            <span>{t.auth.loginSubmit}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </form>

      <OAuthProvidersSection
        redirectTarget={redirectTarget}
        disabled={isSubmitting}
      />

      <p className="mt-5 text-center text-xs text-ink-secondary">
        {t.auth.noAccountPrompt}{" "}
        <Link
          href={registerHref}
          className="cursor-pointer rounded-sm font-medium text-accent-text transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          {t.auth.goToRegisterLink}
        </Link>
      </p>

      {showDemoQuickFill ? (
        <div className="mt-5 border-t border-hairline pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
            <div className="min-w-0 space-y-0.5">
              <p className="flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary">
                <KeyRound className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>{t.auth.demoSectionLabel}</span>
              </p>
              <p className="truncate text-xs text-ink tabular-mono">
                {demoEmail}
                <span className="mx-1.5 text-ink-secondary">/</span>
                {demoPassword}
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleFillDemoAccount}
              disabled={isSubmitting}
              className="shrink-0"
            >
              {demoFilled ? (
                <>
                  <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>{t.common.copied}</span>
                </>
              ) : (
                <span>{t.auth.demoFillButton}</span>
              )}
            </Button>
          </div>
        </div>
      ) : null}
    </AuthShell>
  );
}

function LoginPageFallback() {
  const { t } = useLocale();
  return (
    <AuthShell
      title={t.auth.loginTitle}
      subtitle={t.auth.loginSubtitle}
      maxWidthClass="max-w-[420px]"
    >
      <div className="mt-6 space-y-4" aria-hidden="true">
        <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
        <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
        <div className="h-11 w-full animate-pulse rounded-md bg-surface-subtle" />
      </div>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <React.Suspense fallback={<LoginPageFallback />}>
      <LoginPageContent />
    </React.Suspense>
  );
}
