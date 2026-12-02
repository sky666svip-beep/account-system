"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Check,
  Copy,
  Fingerprint,
  Lock,
  Mail,
  RotateCcw,
  Save,
} from "lucide-react";
import {
  formatMessage,
  getLocalizedApiError,
  getLocalizedTimezoneLabel,
} from "@/lib/i18n";
import type { AccountProfile, ApiResponse } from "@/lib/types";
import {
  TIMEZONE_OPTIONS,
  updateProfileSchema,
} from "@/lib/validations/account";
import { cn, formatDateTime } from "@/lib/utils";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardFooter } from "@/components/ui/Card";
import { FieldLabel, Input, Select, Textarea } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";

interface ProfileEditFormProps {
  account: AccountProfile;
  onProfileUpdated: (updated: AccountProfile) => void;
}

interface EditableFields {
  displayName: string;
  jobTitle: string;
  department: string;
  timezone: string;
  bio: string;
}

type FieldErrorMap = Partial<Record<keyof EditableFields, string>>;

const BIO_MAX_LENGTH = 280;

function buildInitialValues(account: AccountProfile): EditableFields {
  return {
    displayName: account.displayName,
    jobTitle: account.jobTitle,
    department: account.department,
    timezone: account.timezone,
    bio: account.bio,
  };
}

/** 稳健的剪贴板复制工具（优先 Clipboard API，降级 execCommand） */
async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 降级到 DOM 复制
    }
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/** 基本资料查看与编辑面板（分区双栏 + 双语支持） */
export function ProfileEditForm({
  account,
  onProfileUpdated,
}: ProfileEditFormProps) {
  const router = useRouter();
  const toast = useToast();
  const { locale, t } = useLocale();

  const [values, setValues] = React.useState<EditableFields>(() =>
    buildInitialValues(account)
  );
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrorMap>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [copiedUuid, setCopiedUuid] = React.useState(false);

  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    setValues(buildInitialValues(account));
    setFieldErrors({});
    setFormError(null);
  }, [account]);

  React.useEffect(() => {
    setFieldErrors({});
    setFormError(null);
  }, [locale]);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const validateFields = React.useCallback(
    (nextValues: EditableFields): FieldErrorMap => {
      const parsed = updateProfileSchema.safeParse({
        ...nextValues,
        avatarUrl: account.avatarUrl,
      });
      if (parsed.success) return {};

      const errors: FieldErrorMap = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof EditableFields | undefined;
        if (key && !(key in errors)) {
          errors[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      return errors;
    },
    [account.avatarUrl, locale, t]
  );

  const isDirty = React.useMemo(() => {
    return (
      values.displayName !== account.displayName ||
      values.jobTitle !== account.jobTitle ||
      values.department !== account.department ||
      values.timezone !== account.timezone ||
      values.bio !== account.bio
    );
  }, [values, account]);

  const timezoneOptions = React.useMemo(() => {
    const base = TIMEZONE_OPTIONS.map((item) => ({
      value: item.value,
      label: getLocalizedTimezoneLabel(item.value, locale),
    }));
    const exists = base.some((item) => item.value === values.timezone);
    if (exists || !values.timezone) return base;
    return [
      { value: values.timezone, label: values.timezone },
      ...base,
    ];
  }, [values.timezone, locale]);

  const handleFieldChange = <K extends keyof EditableFields>(
    key: K,
    nextValue: EditableFields[K]
  ) => {
    const nextValues = { ...values, [key]: nextValue };
    setValues(nextValues);
    setFormError(null);

    if (fieldErrors[key]) {
      const nextErrors = validateFields(nextValues);
      setFieldErrors((prev) => ({ ...prev, [key]: nextErrors[key] }));
    }
  };

  const handleCopyUuid = async () => {
    const ok = await copyTextToClipboard(account.id);
    if (!ok) {
      toast.error(t.common.copyFailed);
      return;
    }

    setCopiedUuid(true);
    toast.success(t.dashboard.uidCopiedToast, account.id);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => setCopiedUuid(false), 2000);
  };

  const handleReset = () => {
    setValues(buildInitialValues(account));
    setFieldErrors({});
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isDirty || isSaving) return;

    setFormError(null);
    const parsed = updateProfileSchema.safeParse({
      ...values,
      avatarUrl: account.avatarUrl,
    });

    if (!parsed.success) {
      setFieldErrors(validateFields(values));
      return;
    }

    setFieldErrors({});
    setIsSaving(true);

    try {
      const response = await fetch("/api/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(parsed.data),
      });

      if (response.status === 401) {
        router.replace("/login");
        router.refresh();
        return;
      }

      const payload = (await response.json()) as ApiResponse<AccountProfile>;
      if (!response.ok || !payload.ok) {
        if (!payload.ok) {
          if (payload.error.fieldErrors) {
            setFieldErrors(
              localizeFieldErrors<keyof EditableFields>(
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
        } else {
          const message = getLocalizedApiError("INTERNAL_ERROR", "", locale);
          setFormError(message);
          toast.error(message);
        }
        return;
      }

      onProfileUpdated(payload.data);
      toast.success(t.dashboard.saveSuccessToast);
    } catch {
      setFormError(t.common.networkError);
      toast.error(t.common.networkError);
    } finally {
      setIsSaving(false);
    }
  };

  const bioLength = values.bio.length;
  const isBioExceeded = bioLength > BIO_MAX_LENGTH;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* 左侧栏：分区标题与说明 */}
      <div className="space-y-3 lg:col-span-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {t.dashboard.profileSectionTitle}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
            {t.dashboard.profileSectionDesc}
          </p>
        </div>

        <div className="rounded-lg border border-hairline bg-surface p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.dashboard.statLastLoginPrefix}
            </span>
            <span className="font-medium text-ink tabular-mono">
              {formatDateTime(account.updatedAt, account.timezone, locale)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-secondary">
              {t.dashboard.statTimezonePrefix}
            </span>
            <span className="font-medium text-accent-text tabular-mono">
              {account.timezone}
            </span>
          </div>
        </div>
      </div>

      {/* 右侧栏：只读系统属性 + 可编辑资料表单卡片 */}
      <div className="lg:col-span-8">
        <Card className="overflow-hidden">
          <div className="border-b border-hairline bg-canvas/50 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold tracking-wider text-ink-secondary uppercase">
                {t.dashboard.readonlySectionTitle}
              </h3>
              <Badge variant="neutral" className="text-[11px]">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>{t.dashboard.emailBoundBadge}</span>
              </Badge>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4">
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between rounded-md border border-hairline bg-surface px-3.5 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Mail
                    className="h-4 w-4 shrink-0 text-ink-secondary"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-ink-secondary">
                      {t.dashboard.readonlyEmailLabel}
                    </p>
                    <p className="truncate text-sm font-medium text-ink tabular-mono">
                      {account.email}
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 self-start sm:self-center text-xs text-ink-secondary shrink-0">
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.dashboard.emailBoundBadge}</span>
                </span>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-md border border-hairline bg-surface px-3.5 py-2.5">
                <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                  <Fingerprint
                    className="mt-0.5 sm:mt-0 h-4 w-4 shrink-0 text-ink-secondary"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-ink-secondary">
                      {t.dashboard.readonlyUidLabel}
                    </p>
                    <p className="break-all text-xs sm:text-sm font-medium text-ink tabular-mono">
                      {account.id}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleCopyUuid}
                  aria-label={t.dashboard.copyUidAria}
                  className="self-start sm:self-center shrink-0"
                >
                  {copiedUuid ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>{t.common.copied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.common.copy}</span>
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>

          <form onSubmit={handleSubmit} noValidate>
            <div className="p-5 sm:p-6 space-y-5">
              <div>
                <h3 className="text-xs font-semibold tracking-wider text-ink-secondary uppercase">
                  {t.dashboard.editableSectionTitle}
                </h3>
              </div>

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
                <FieldLabel htmlFor="profile-display-name" required>
                  {t.dashboard.displayNameLabel}
                </FieldLabel>
                <Input
                  id="profile-display-name"
                  name="displayName"
                  value={values.displayName}
                  onChange={(event) =>
                    handleFieldChange("displayName", event.target.value)
                  }
                  placeholder={t.dashboard.displayNamePlaceholder}
                  maxLength={64}
                  hasError={Boolean(fieldErrors.displayName)}
                  aria-describedby={
                    fieldErrors.displayName ? "profile-display-name-error" : undefined
                  }
                  disabled={isSaving}
                />
                {fieldErrors.displayName ? (
                  <p id="profile-display-name-error" className="text-xs text-danger-text">
                    {fieldErrors.displayName}
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="profile-job-title">
                    {t.dashboard.jobTitleLabel}
                  </FieldLabel>
                  <Input
                    id="profile-job-title"
                    name="jobTitle"
                    value={values.jobTitle}
                    onChange={(event) =>
                      handleFieldChange("jobTitle", event.target.value)
                    }
                    placeholder={t.dashboard.jobTitlePlaceholder}
                    maxLength={64}
                    hasError={Boolean(fieldErrors.jobTitle)}
                    aria-describedby={
                      fieldErrors.jobTitle ? "profile-job-title-error" : undefined
                    }
                    disabled={isSaving}
                  />
                  {fieldErrors.jobTitle ? (
                    <p id="profile-job-title-error" className="text-xs text-danger-text">
                      {fieldErrors.jobTitle}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <FieldLabel htmlFor="profile-department">
                    {t.dashboard.departmentLabel}
                  </FieldLabel>
                  <Input
                    id="profile-department"
                    name="department"
                    value={values.department}
                    onChange={(event) =>
                      handleFieldChange("department", event.target.value)
                    }
                    placeholder={t.dashboard.departmentPlaceholder}
                    maxLength={64}
                    hasError={Boolean(fieldErrors.department)}
                    aria-describedby={
                      fieldErrors.department ? "profile-department-error" : undefined
                    }
                    disabled={isSaving}
                  />
                  {fieldErrors.department ? (
                    <p id="profile-department-error" className="text-xs text-danger-text">
                      {fieldErrors.department}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="profile-timezone" required>
                  {t.dashboard.timezoneLabel}
                </FieldLabel>
                <Select
                  id="profile-timezone"
                  name="timezone"
                  value={values.timezone}
                  onChange={(event) =>
                    handleFieldChange("timezone", event.target.value)
                  }
                  hasError={Boolean(fieldErrors.timezone)}
                  aria-describedby={
                    fieldErrors.timezone ? "profile-timezone-error" : undefined
                  }
                  disabled={isSaving}
                >
                  {timezoneOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
                {fieldErrors.timezone ? (
                  <p id="profile-timezone-error" className="text-xs text-danger-text">
                    {fieldErrors.timezone}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="profile-bio">
                    {t.dashboard.bioLabel}
                  </FieldLabel>
                  <span
                    className={cn(
                      "text-xs tabular-mono",
                      isBioExceeded ? "font-medium text-danger-text" : "text-ink-secondary"
                    )}
                    aria-live="polite"
                  >
                    {formatMessage(t.dashboard.bioCounter, { count: bioLength })}
                  </span>
                </div>
                <Textarea
                  id="profile-bio"
                  name="bio"
                  rows={4}
                  value={values.bio}
                  onChange={(event) => handleFieldChange("bio", event.target.value)}
                  placeholder={t.dashboard.bioPlaceholder}
                  hasError={Boolean(fieldErrors.bio) || isBioExceeded}
                  aria-describedby={fieldErrors.bio ? "profile-bio-error" : undefined}
                  disabled={isSaving}
                />
                {fieldErrors.bio ? (
                  <p id="profile-bio-error" className="text-xs text-danger-text">
                    {fieldErrors.bio}
                  </p>
                ) : null}
              </div>
            </div>

            <CardFooter className="flex-wrap">
              <div className="flex items-center gap-2 text-xs text-ink-secondary">
                {isDirty ? (
                  <>
                    <span
                      className="h-2 w-2 rounded-full bg-accent shrink-0"
                      aria-hidden="true"
                    />
                    <span className="font-medium text-ink">
                      {t.dashboard.unsavedChangesHint}
                    </span>
                  </>
                ) : (
                  <span>{t.dashboard.noChangesHint}</span>
                )}
              </div>

              <div className="flex items-center gap-2.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleReset}
                  disabled={!isDirty || isSaving}
                  className="h-9 px-3.5"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.common.reset}</span>
                </Button>

                <Button
                  type="submit"
                  variant="accent"
                  size="sm"
                  disabled={!isDirty || isSaving}
                  isLoading={isSaving}
                  loadingText={t.common.saving}
                  className="h-9 px-4"
                >
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.common.saveChanges}</span>
                </Button>
              </div>
            </CardFooter>
          </form>
        </Card>
      </div>
    </div>
  );
}

/** 基本资料面板骨架屏 */
export function ProfileEditSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12" aria-hidden="true">
      <div className="space-y-3 lg:col-span-4">
        <div className="h-5 w-24 animate-pulse rounded bg-surface-subtle" />
        <div className="h-4 w-full animate-pulse rounded bg-surface-subtle" />
        <div className="h-4 w-3/4 animate-pulse rounded bg-surface-subtle" />
      </div>
      <div className="lg:col-span-8">
        <Card className="p-6 space-y-5">
          <div className="h-14 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-14 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="h-10 w-full animate-pulse rounded-md bg-surface-subtle" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="h-10 animate-pulse rounded-md bg-surface-subtle" />
            <div className="h-10 animate-pulse rounded-md bg-surface-subtle" />
          </div>
          <div className="h-24 w-full animate-pulse rounded-md bg-surface-subtle" />
        </Card>
      </div>
    </div>
  );
}
