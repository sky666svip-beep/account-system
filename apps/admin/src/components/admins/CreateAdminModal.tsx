"use client";

import * as React from "react";
import { AlertCircle } from "lucide-react";
import type {
  AdminAccountListItem,
  AdminRole,
} from "@account-system/shared/types";
import { Button, FieldLabel, Input, Select } from "@account-system/shared/ui";
import {
  ADMIN_ROLES,
  adminCreateAccountSchema,
} from "@account-system/shared/validations";
import { AdminApiError, adminFetch } from "@/lib/api-client";
import { getLocalizedApiError, getLocalizedRoleLabel } from "@/lib/i18n";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Modal } from "@/components/ui/Modal";
import { StrongPasswordField } from "@/components/ui/PasswordStrengthMeter";
import { useToast } from "@/components/ui/Toast";

interface CreateAdminModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (admin: AdminAccountListItem) => void;
}

type FieldKey = "email" | "displayName" | "password" | "role";

/** 新增管理员账号弹窗（仅 super_admin 可见，含随机强密码生成） */
export function CreateAdminModal({
  open,
  onClose,
  onCreated,
}: CreateAdminModalProps) {
  const { locale, t } = useLocale();
  const toast = useToast();

  const [displayName, setDisplayName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<AdminRole>("admin");
  const [password, setPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<FieldKey, string>>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!open) {
      setDisplayName("");
      setEmail("");
      setRole("admin");
      setPassword("");
      setFieldErrors({});
      setFormError(null);
      setIsSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setFormError(null);
    const parsed = adminCreateAccountSchema.safeParse({
      email,
      displayName,
      password,
      role,
    });

    if (!parsed.success) {
      const next: Partial<Record<FieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as FieldKey | undefined;
        if (key && !next[key]) {
          next[key] = localizeValidationMessage(issue.message, locale, t);
        }
      }
      setFieldErrors(next);
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);
    try {
      const data = await adminFetch<{ admin: AdminAccountListItem }>(
        "/api/admin/admins",
        {
          method: "POST",
          body: parsed.data,
        }
      );
      toast.success(t.admins.createSuccessToast);
      onCreated(data.admin);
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
      title={t.admins.createModalTitle}
      description={t.admins.createModalDesc}
      preventClose={isSubmitting}
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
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
            <FieldLabel htmlFor="create-admin-name" required>
              {t.admins.nameLabel}
            </FieldLabel>
            <Input
              id="create-admin-name"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
              }}
              placeholder={t.admins.namePlaceholder}
              hasError={Boolean(fieldErrors.displayName)}
              aria-describedby={
                fieldErrors.displayName ? "create-admin-name-error" : undefined
              }
              disabled={isSubmitting}
            />
            {fieldErrors.displayName ? (
              <p
                id="create-admin-name-error"
                className="text-xs text-danger-text"
              >
                {fieldErrors.displayName}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <FieldLabel htmlFor="create-admin-email" required>
              {t.admins.emailLabel}
            </FieldLabel>
            <Input
              id="create-admin-email"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setFieldErrors((prev) => ({ ...prev, email: undefined }));
              }}
              placeholder={t.admins.emailPlaceholder}
              hasError={Boolean(fieldErrors.email)}
              aria-describedby={
                fieldErrors.email ? "create-admin-email-error" : undefined
              }
              disabled={isSubmitting}
            />
            {fieldErrors.email ? (
              <p
                id="create-admin-email-error"
                className="text-xs text-danger-text"
              >
                {fieldErrors.email}
              </p>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="create-admin-role" required>
            {t.admins.roleLabel}
          </FieldLabel>
          <Select
            id="create-admin-role"
            value={role}
            onChange={(event) => {
              setRole(event.target.value as AdminRole);
              setFieldErrors((prev) => ({ ...prev, role: undefined }));
            }}
            hasError={Boolean(fieldErrors.role)}
            aria-describedby={
              fieldErrors.role ? "create-admin-role-error" : undefined
            }
            disabled={isSubmitting}
          >
            {ADMIN_ROLES.map((item) => (
              <option key={item} value={item}>
                {getLocalizedRoleLabel(item, locale)} —{" "}
                {t.roles.descriptions[item]}
              </option>
            ))}
          </Select>
          {fieldErrors.role ? (
            <p
              id="create-admin-role-error"
              className="text-xs text-danger-text"
            >
              {fieldErrors.role}
            </p>
          ) : null}
        </div>

        <StrongPasswordField
          id="create-admin-password"
          label={t.admins.passwordLabel}
          value={password}
          onChange={(next) => {
            setPassword(next);
            setFieldErrors((prev) => ({ ...prev, password: undefined }));
          }}
          error={fieldErrors.password}
          disabled={isSubmitting}
        />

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
