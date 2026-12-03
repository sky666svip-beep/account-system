"use client";

import * as React from "react";
import { AlertCircle } from "lucide-react";
import type { AdminAccountListItem } from "@account-system/shared/types";
import { Button } from "@account-system/shared/ui";
import { adminResetAdminPasswordSchema } from "@account-system/shared/validations";
import { AdminApiError, adminFetch } from "@/lib/api-client";
import { formatMessage, getLocalizedApiError } from "@/lib/i18n";
import {
  localizeFieldErrors,
  localizeValidationMessage,
} from "@/components/i18n/localizeValidation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Modal } from "@/components/ui/Modal";
import { StrongPasswordField } from "@/components/ui/PasswordStrengthMeter";
import { useToast } from "@/components/ui/Toast";

interface ResetAdminPasswordModalProps {
  target: AdminAccountListItem | null;
  onClose: () => void;
  onResetSuccess: () => void;
}

/** 超级管理员重置目标管理员密码弹窗 */
export function ResetAdminPasswordModal({
  target,
  onClose,
  onResetSuccess,
}: ResetAdminPasswordModalProps) {
  const { locale, t } = useLocale();
  const toast = useToast();

  const [newPassword, setNewPassword] = React.useState("");
  const [passwordError, setPasswordError] = React.useState<string | undefined>();
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!target) {
      setNewPassword("");
      setPasswordError(undefined);
      setFormError(null);
      setIsSubmitting(false);
    }
  }, [target]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!target || isSubmitting) return;

    setFormError(null);
    const parsed = adminResetAdminPasswordSchema.safeParse({ newPassword });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setPasswordError(
        localizeValidationMessage(issue?.message ?? "", locale, t)
      );
      return;
    }

    setPasswordError(undefined);
    setIsSubmitting(true);
    try {
      await adminFetch<{
        reset: true;
        revokedSessionsCount: number;
        message: string;
      }>(`/api/admin/admins/${target.id}/reset-password`, {
        method: "POST",
        body: parsed.data,
      });
      toast.success(t.admins.resetPasswordSuccess);
      onResetSuccess();
      onClose();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        const fields = localizeFieldErrors<"newPassword">(
          err.fieldErrors,
          locale,
          t
        );
        if (fields.newPassword) setPasswordError(fields.newPassword);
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
      title={t.admins.resetPasswordTitle}
      description={
        target
          ? formatMessage(t.admins.resetPasswordDesc, { email: target.email })
          : undefined
      }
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

        <StrongPasswordField
          id="reset-admin-password"
          label={t.admins.passwordLabel}
          value={newPassword}
          onChange={(next) => {
            setNewPassword(next);
            setPasswordError(undefined);
          }}
          error={passwordError}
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
            variant="danger"
            size="sm"
            isLoading={isSubmitting}
          >
            {t.admins.resetPasswordSubmit}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
