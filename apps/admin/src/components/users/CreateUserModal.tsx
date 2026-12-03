"use client";

import * as React from "react";
import { AlertCircle } from "lucide-react";
import type { AccountStatus, AdminUserListItem } from "@account-system/shared/types";
import {
  Button,
  FieldLabel,
  Input,
  Select,
  Textarea,
} from "@account-system/shared/ui";
import {
  TIMEZONE_OPTIONS,
  adminCreateUserSchema,
} from "@account-system/shared/validations";
import { getDefaultTimeZone } from "@account-system/shared/utils";
import { AdminApiError, adminFetch } from "@/lib/api-client";
import { getLocalizedApiError, getLocalizedTimezoneLabel } from "@/lib/i18n";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Modal } from "@/components/ui/Modal";
import { StrongPasswordField } from "@/components/ui/PasswordStrengthMeter";
import { useToast } from "@/components/ui/Toast";

interface CreateUserModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (user: AdminUserListItem) => void;
}

type FieldKey =
  | "email"
  | "displayName"
  | "password"
  | "timezone"
  | "bio"
  | "status";

function resolveDefaultTimezone(): string {
  const detected = getDefaultTimeZone();
  return TIMEZONE_OPTIONS.some((item) => item.value === detected)
    ? detected
    : "UTC";
}

/** 后台代建门户用户弹窗（内置一键生成强密码、复制与完整表单校验） */
export function CreateUserModal({
  open,
  onClose,
  onCreated,
}: CreateUserModalProps) {
  const { locale, t } = useLocale();
  const toast = useToast();

  const [email, setEmail] = React.useState("");
  const [displayName, setDisplayName] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [timezone, setTimezone] = React.useState("UTC");
  const [bio, setBio] = React.useState("");
  const [status, setStatus] = React.useState<AccountStatus>("active");
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<FieldKey, string>>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setTimezone(resolveDefaultTimezone());
      return;
    }
    setEmail("");
    setDisplayName("");
    setPassword("");
    setTimezone("UTC");
    setBio("");
    setStatus("active");
    setFieldErrors({});
    setFormError(null);
    setIsSubmitting(false);
  }, [open]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setFormError(null);
    const parsed = adminCreateUserSchema.safeParse({
      email,
      displayName,
      password,
      timezone,
      bio,
      status,
    });

    if (!parsed.success) {
      const nextErrors: Partial<Record<FieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as FieldKey | undefined;
        if (key && !nextErrors[key]) {
          nextErrors[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const data = await adminFetch<{ user: AdminUserListItem }>(
        "/api/admin/users",
        {
          method: "POST",
          body: parsed.data,
        }
      );
      toast.success(t.users.createSuccessToast);
      onCreated(data.user);
      onClose();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        if (err.fieldErrors) {
          setFieldErrors(
            localizeFieldErrors<FieldKey>(err.fieldErrors, locale, t)
          );
        }
        setFormError(getLocalizedApiError(err.code, err.message, locale));
      } else {
        setFormError(t.common.networkError);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t.users.createModalTitle}
      description={t.users.createModalDesc}
      maxWidthClass="max-w-xl"
      preventClose={isSubmitting}
    >
      <form
        id="create-user-form"
        onSubmit={handleSubmit}
        noValidate
        className="space-y-4"
      >
        {formError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger-text"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0"
              aria-hidden="true"
            />
            <span>{formError}</span>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="create-user-email" required>
              {t.users.emailLabel}
            </FieldLabel>
            <Input
              id="create-user-email"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setFieldErrors((prev) => ({ ...prev, email: undefined }));
              }}
              placeholder={t.users.emailPlaceholder}
              hasError={Boolean(fieldErrors.email)}
              aria-describedby={
                fieldErrors.email ? "create-user-email-error" : undefined
              }
              disabled={isSubmitting}
            />
            {fieldErrors.email ? (
              <p
                id="create-user-email-error"
                className="text-xs text-danger-text"
              >
                {fieldErrors.email}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <FieldLabel htmlFor="create-user-name" required>
              {t.users.displayNameLabel}
            </FieldLabel>
            <Input
              id="create-user-name"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
              }}
              placeholder={t.users.displayNamePlaceholder}
              hasError={Boolean(fieldErrors.displayName)}
              aria-describedby={
                fieldErrors.displayName ? "create-user-name-error" : undefined
              }
              disabled={isSubmitting}
            />
            {fieldErrors.displayName ? (
              <p
                id="create-user-name-error"
                className="text-xs text-danger-text"
              >
                {fieldErrors.displayName}
              </p>
            ) : null}
          </div>
        </div>

        <StrongPasswordField
          id="create-user-password"
          label={t.users.initialPasswordLabel}
          value={password}
          onChange={(next) => {
            setPassword(next);
            setFieldErrors((prev) => ({ ...prev, password: undefined }));
          }}
          error={fieldErrors.password}
          hint={t.users.initialPasswordHint}
          disabled={isSubmitting}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="create-user-timezone">
              {t.users.timezoneLabel}
            </FieldLabel>
            <Select
              id="create-user-timezone"
              value={timezone}
              onChange={(event) => {
                setTimezone(event.target.value);
                setFieldErrors((prev) => ({ ...prev, timezone: undefined }));
              }}
              hasError={Boolean(fieldErrors.timezone)}
              aria-describedby={
                fieldErrors.timezone ? "create-user-timezone-error" : undefined
              }
              disabled={isSubmitting}
            >
              {TIMEZONE_OPTIONS.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {getLocalizedTimezoneLabel(tz.value, locale)}
                </option>
              ))}
            </Select>
            {fieldErrors.timezone ? (
              <p
                id="create-user-timezone-error"
                className="text-xs text-danger-text"
              >
                {fieldErrors.timezone}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <FieldLabel htmlFor="create-user-status">
              {t.users.initialStatusLabel}
            </FieldLabel>
            <Select
              id="create-user-status"
              value={status}
              onChange={(event) =>
                setStatus(event.target.value as AccountStatus)
              }
              disabled={isSubmitting}
            >
              <option value="active">{t.common.statusActive}</option>
              <option value="disabled">{t.common.statusDisabled}</option>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="create-user-bio">
            {t.users.bioLabel} ({t.common.optional})
          </FieldLabel>
          <Textarea
            id="create-user-bio"
            value={bio}
            onChange={(event) => {
              setBio(event.target.value);
              setFieldErrors((prev) => ({ ...prev, bio: undefined }));
            }}
            placeholder={t.users.bioPlaceholder}
            maxLength={280}
            hasError={Boolean(fieldErrors.bio)}
            aria-describedby={
              fieldErrors.bio ? "create-user-bio-error" : undefined
            }
            disabled={isSubmitting}
            className="min-h-[76px]"
          />
          {fieldErrors.bio ? (
            <p id="create-user-bio-error" className="text-xs text-danger-text">
              {fieldErrors.bio}
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-hairline pt-4">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={isSubmitting}
          >
            {t.common.cancel}
          </Button>
          <Button
            type="submit"
            variant="accent"
            size="sm"
            isLoading={isSubmitting}
            loadingText={t.common.creating}
          >
            {t.common.create}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
