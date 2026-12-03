"use client";

import * as React from "react";
import { AlertCircle } from "lucide-react";
import { Button, FieldLabel, Input } from "@account-system/shared/ui";
import { adminResetUserPasswordSchema } from "@account-system/shared/validations";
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

interface ResetUserPasswordModalProps {
  open: boolean;
  userId: string;
  userEmail: string;
  onClose: () => void;
  onResetSuccess: () => void;
}

/** 管理员重置门户用户密码弹窗（集成随机强密码生成、复制与审计备注） */
export function ResetUserPasswordModal({
  open,
  userId,
  userEmail,
  onClose,
  onResetSuccess,
}: ResetUserPasswordModalProps) {
  const { locale, t } = useLocale();
  const toast = useToast();

  const [newPassword, setNewPassword] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [passwordError, setPasswordError] = React.useState<string | undefined>();
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!open) {
      setNewPassword("");
      setReason("");
      setPasswordError(undefined);
      setFormError(null);
      setIsSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setFormError(null);
    const parsed = adminResetUserPasswordSchema.safeParse({
      newPassword,
      reason: reason.trim() || undefined,
    });

    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "newPassword") {
        setPasswordError(localizeValidationMessage(issue.message, locale, t));
      } else {
        setFormError(
          localizeValidationMessage(issue?.message ?? "", locale, t)
        );
      }
      return;
    }

    setPasswordError(undefined);
    setIsSubmitting(true);

    try {
      await adminFetch<{
        reset: true;
        revokedSessionsCount: number;
        message: string;
      }>(`/api/admin/users/${userId}/reset-password`, {
        method: "POST",
        body: parsed.data,
      });
      toast.success(t.userDetail.resetPasswordSuccess);
      onResetSuccess();
      onClose();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        const localizedFields = localizeFieldErrors<"newPassword">(
          err.fieldErrors,
          locale,
          t
        );
        if (localizedFields.newPassword) {
          setPasswordError(localizedFields.newPassword);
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
      title={t.userDetail.resetPasswordTitle}
      description={formatMessage(t.userDetail.resetPasswordDesc, {
        email: userEmail,
      })}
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
          id="reset-user-password"
          label={t.userDetail.newPasswordLabel}
          value={newPassword}
          onChange={(next) => {
            setNewPassword(next);
            setPasswordError(undefined);
          }}
          error={passwordError}
          disabled={isSubmitting}
        />

        <div className="space-y-1.5">
          <FieldLabel htmlFor="reset-user-reason">
            {t.common.reasonLabel} ({t.common.optional})
          </FieldLabel>
          <Input
            id="reset-user-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t.common.reasonPlaceholder}
            maxLength={200}
            disabled={isSubmitting}
          />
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
            variant="danger"
            size="sm"
            isLoading={isSubmitting}
          >
            {t.userDetail.resetPasswordSubmit}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
