"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Check,
  KeyRound,
  Mail,
  Shield,
  ShieldCheck,
} from "lucide-react";
import type { AdminLoginResult } from "@account-system/shared/types";
import { Badge, Button, FieldLabel, Input } from "@account-system/shared/ui";
import {
  adminLoginSchema,
  sanitizeRedirectPath,
} from "@account-system/shared/validations";
import { AdminApiError, adminFetch } from "@/lib/api-client";
import {
  ADMIN_BRAND,
  ADMIN_DISALLOWED_REDIRECT_PREFIXES,
} from "@/lib/config/admin";
import { getLocalizedApiError } from "@/lib/i18n";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { LanguageToggle } from "@/components/layout/LanguageToggle";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { AdminBrandMark } from "@/components/ui/AdminBrandMark";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { useToast } from "@/components/ui/Toast";

interface LoginFieldErrors {
  email?: string;
  password?: string;
}

function AdminLoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { locale, t, brandName } = useLocale();

  const redirectTarget = React.useMemo(
    () =>
      sanitizeRedirectPath(
        searchParams.get("next"),
        "/overview",
        ADMIN_DISALLOWED_REDIRECT_PREFIXES
      ),
    [searchParams]
  );

  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<LoginFieldErrors>({});
  const [hasSubmitted, setHasSubmitted] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [demoFilled, setDemoFilled] = React.useState(false);
  const demoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (demoTimerRef.current) clearTimeout(demoTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    setFieldErrors({});
    setFormError(null);
  }, [locale]);

  const extractErrors = React.useCallback(
    (nextEmail: string, nextPassword: string): LoginFieldErrors => {
      const parsed = adminLoginSchema.safeParse({
        email: nextEmail,
        password: nextPassword,
      });
      if (parsed.success) return {};
      const next: LoginFieldErrors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === "email" && !next.email) {
          next.email = localizeValidationMessage(issue.message, locale, t);
        } else if (field === "password" && !next.password) {
          next.password = localizeValidationMessage(issue.message, locale, t);
        }
      }
      return next;
    },
    [locale, t]
  );

  const demoEmail = ADMIN_BRAND.demoEmail;
  const demoPassword = ADMIN_BRAND.demoPassword;
  const showDemoQuickFill = Boolean(
    ADMIN_BRAND.demoMode && demoEmail && demoPassword
  );

  const handleFillDemo = () => {
    if (!demoEmail || !demoPassword) return;
    setEmail(demoEmail);
    setPassword(demoPassword);
    setFieldErrors({});
    setFormError(null);
    setDemoFilled(true);
    if (demoTimerRef.current) clearTimeout(demoTimerRef.current);
    demoTimerRef.current = setTimeout(() => setDemoFilled(false), 1800);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setHasSubmitted(true);
    setFormError(null);

    const parsed = adminLoginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setFieldErrors(extractErrors(email, password));
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    try {
      await adminFetch<AdminLoginResult>("/api/admin/auth/login", {
        method: "POST",
        body: parsed.data,
        skipAuthRedirect: true,
      });
      toast.success(t.auth.loginSuccessToast);
      router.push(redirectTarget);
      router.refresh();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.fieldErrors) {
          setFieldErrors(
            localizeFieldErrors<"email" | "password">(err.fieldErrors, locale, t)
          );
        }
        setFormError(getLocalizedApiError(err.code, err.message, locale));
      } else {
        setFormError(t.common.networkError);
      }
      setIsSubmitting(false);
    }
  };

  return (
    <div className="bg-swiss-grid relative flex min-h-screen flex-col">
      <header className="flex h-16 w-full items-center justify-between gap-3 px-4 sm:px-8">
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-hairline bg-surface px-2.5 py-1.5 text-xs">
          <Shield
            className="h-3.5 w-3.5 shrink-0 text-accent"
            aria-hidden="true"
          />
          <span className="truncate font-semibold tracking-wider text-ink tabular-mono uppercase">
            {ADMIN_BRAND.code}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <LanguageToggle />
          <ThemeToggle />
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-12 pt-4">
        <div className="w-full max-w-[430px]">
          <div className="rounded-lg border border-hairline bg-surface p-6 sm:p-8">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <AdminBrandMark size={36} />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold tracking-tight text-ink">
                    {brandName}
                  </p>
                  <p className="truncate text-[10px] font-semibold tracking-wider text-accent-text tabular-mono uppercase">
                    {ADMIN_BRAND.code}
                  </p>
                </div>
              </div>
              <Badge variant="emerald" dot className="shrink-0">
                {t.auth.loginBadge}
              </Badge>
            </div>

            <div className="mt-6">
              <h1 className="text-xl font-semibold tracking-tight text-ink">
                {t.auth.loginTitle}
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                {t.auth.loginSubtitle}
              </p>
            </div>

            {formError ? (
              <div
                role="alert"
                className="mt-5 flex items-start gap-2.5 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger-text"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span>{formError}</span>
              </div>
            ) : null}

            <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="admin-login-email" required>
                  {t.auth.emailLabel}
                </FieldLabel>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                    aria-hidden="true"
                  />
                  <Input
                    id="admin-login-email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder={t.auth.emailPlaceholder}
                    value={email}
                    onChange={(event) => {
                      const next = event.target.value;
                      setEmail(next);
                      setFormError(null);
                      if (hasSubmitted || fieldErrors.email) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          email: extractErrors(next, password).email,
                        }));
                      }
                    }}
                    onBlur={() =>
                      setFieldErrors((prev) => ({
                        ...prev,
                        email: extractErrors(email, password).email,
                      }))
                    }
                    hasError={Boolean(fieldErrors.email)}
                    aria-describedby={
                      fieldErrors.email ? "admin-login-email-error" : undefined
                    }
                    disabled={isSubmitting}
                    className="pl-9"
                  />
                </div>
                {fieldErrors.email ? (
                  <p
                    id="admin-login-email-error"
                    className="text-xs text-danger-text"
                  >
                    {fieldErrors.email}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="admin-login-password" required>
                  {t.auth.passwordLabel}
                </FieldLabel>
                <PasswordInput
                  id="admin-login-password"
                  name="password"
                  autoComplete="current-password"
                  placeholder={t.auth.passwordPlaceholder}
                  value={password}
                  onChange={(event) => {
                    const next = event.target.value;
                    setPassword(next);
                    setFormError(null);
                    if (hasSubmitted || fieldErrors.password) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        password: extractErrors(email, next).password,
                      }));
                    }
                  }}
                  onBlur={() =>
                    setFieldErrors((prev) => ({
                      ...prev,
                      password: extractErrors(email, password).password,
                    }))
                  }
                  hasError={Boolean(fieldErrors.password)}
                  aria-describedby={
                    fieldErrors.password
                      ? "admin-login-password-error"
                      : undefined
                  }
                  disabled={isSubmitting}
                />
                {fieldErrors.password ? (
                  <p
                    id="admin-login-password-error"
                    className="text-xs text-danger-text"
                  >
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

            <p className="mt-5 text-center text-xs text-ink-secondary">
              {t.auth.restrictedNotice}
            </p>

            {showDemoQuickFill ? (
              <div className="mt-5 border-t border-hairline pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-canvas px-3.5 py-2.5">
                  <div className="min-w-0 space-y-0.5">
                    <p className="flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary">
                      <KeyRound
                        className="h-3.5 w-3.5 text-accent"
                        aria-hidden="true"
                      />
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
                    onClick={handleFillDemo}
                    disabled={isSubmitting}
                    className="shrink-0"
                  >
                    {demoFilled ? (
                      <>
                        <Check
                          className="h-3.5 w-3.5 text-accent"
                          aria-hidden="true"
                        />
                        <span>{t.auth.demoFilledButton}</span>
                      </>
                    ) : (
                      <span>{t.auth.demoFillButton}</span>
                    )}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-ink-secondary">
            <ShieldCheck
              className="h-3.5 w-3.5 shrink-0 text-accent"
              aria-hidden="true"
            />
            <span className="text-center">{t.auth.securityFooter}</span>
          </p>
        </div>
      </main>
    </div>
  );
}

function LoginSkeleton() {
  return (
    <div className="bg-swiss-grid flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-[430px] rounded-lg border border-hairline bg-surface p-8">
        <div className="space-y-4" aria-hidden="true">
          <div className="h-9 w-36 animate-pulse rounded bg-surface-subtle" />
          <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-11 w-full animate-pulse rounded-md bg-surface-subtle" />
        </div>
      </div>
    </div>
  );
}

/** 管理后台独立认证登录页 */
export default function AdminLoginPage() {
  return (
    <React.Suspense fallback={<LoginSkeleton />}>
      <AdminLoginContent />
    </React.Suspense>
  );
}
