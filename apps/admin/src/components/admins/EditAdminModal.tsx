"use client";

import * as React from "react";
import { AlertCircle, ShieldAlert } from "lucide-react";
import type {
  AdminAccountListItem,
  AdminRole,
  AdminStatus,
} from "@account-system/shared/types";
import { Button, FieldLabel, Input, Select } from "@account-system/shared/ui";
import {
  ADMIN_ROLES,
  adminUpdateAccountSchema,
} from "@account-system/shared/validations";
import { AdminApiError, adminFetch } from "@/lib/api-client";
import { getLocalizedApiError, getLocalizedRoleLabel } from "@/lib/i18n";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

interface EditAdminModalProps {
  target: AdminAccountListItem | null;
  isSelf: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

type FieldKey = "displayName" | "role" | "status";

/** 编辑管理员信息、角色与状态弹窗（对自身账号实施防自锁锁定） */
export function EditAdminModal({
  target,
  isSelf,
  onClose,
  onUpdated,
}: EditAdminModalProps) {
  const { locale, t } = useLocale();
  const toast = useToast();

  const [displayName, setDisplayName] = React.useState("");
  const [role, setRole] = React.useState<AdminRole>("admin");
  const [status, setStatus] = React.useState<AdminStatus>("active");
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<FieldKey, string>>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (target) {
      setDisplayName(target.displayName);
      setRole(target.role);
      setStatus(target.status);
      setFieldErrors({});
      setFormError(null);
      setIsSubmitting(false);
    }
  }, [target]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!target || isSubmitting) return;

    setFormError(null);
    // 自身行仅允许更新显示姓名，绝不传递 role/status 触发防自锁错误
    const payload = isSelf
      ? { displayName }
      : { displayName, role, status };

    const parsed = adminUpdateAccountSchema.safeParse(payload);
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
      await adminFetch<{ admin: AdminAccountListItem }>(
        `/api/admin/admins/${target.id}`,
        {
          method: "PATCH",
          body: parsed.data,
        }
      );
      toast.success(t.admins.editSuccessToast);
      onUpdated();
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
      open={Boolean(target)}
      onClose={onClose}
      title={t.admins.editModalTitle}
      description={t.admins.editModalDesc}
      preventClose={isSubmitting}
    >
      {target ? (
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="rounded-md border border-hairline bg-canvas px-3.5 py-2.5 text-xs">
            <span className="text-ink-secondary">{t.admins.emailLabel}: </span>
            <span className="font-medium text-ink tabular-mono">
              {target.email}
            </span>
          </div>

          {isSelf ? (
            <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-3.5 py-2.5 text-xs text-warning-text">
              <ShieldAlert
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>{t.admins.selfEditNotice}</span>
            </div>
          ) : null}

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

          <div className="space-y-1.5">
            <FieldLabel htmlFor="edit-admin-name" required>
              {t.admins.nameLabel}
            </FieldLabel>
            <Input
              id="edit-admin-name"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
              }}
              hasError={Boolean(fieldErrors.displayName)}
              aria-describedby={
                fieldErrors.displayName ? "edit-admin-name-error" : undefined
              }
              disabled={isSubmitting}
            />
            {fieldErrors.displayName ? (
              <p
                id="edit-admin-name-error"
                className="text-xs text-danger-text"
              >
                {fieldErrors.displayName}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="edit-admin-role">
                {t.admins.roleLabel}
              </FieldLabel>
              <Select
                id="edit-admin-role"
                value={role}
                onChange={(event) => setRole(event.target.value as AdminRole)}
                disabled={isSubmitting || isSelf}
              >
                {ADMIN_ROLES.map((item) => (
                  <option key={item} value={item}>
                    {getLocalizedRoleLabel(item, locale)}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="edit-admin-status">
                {t.admins.statusLabel}
              </FieldLabel>
              <Select
                id="edit-admin-status"
                value={status}
                onChange={(event) =>
                  setStatus(event.target.value as AdminStatus)
                }
                disabled={isSubmitting || isSelf}
              >
                <option value="active">{t.common.statusActive}</option>
                <option value="disabled">{t.common.statusDisabled}</option>
              </Select>
            </div>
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
              loadingText={t.common.saving}
            >
              {t.common.save}
            </Button>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}
