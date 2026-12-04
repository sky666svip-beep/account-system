"use client";

import * as React from "react";
import type {
  AccountStatus,
  AdminStatus,
  AuditEventStatus,
  ServiceHealth,
  WebhookDeliveryStatus,
} from "@account-system/shared/types";
import { Badge, type BadgeVariant } from "@account-system/shared/ui";
import { getLocalizedWebhookDeliveryStatus } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";

/** 账户启用/禁用状态徽章（同时适配门户用户与管理员状态） */
export function AccountStatusBadge({
  status,
  className,
}: {
  status: AccountStatus | AdminStatus;
  className?: string;
}) {
  const { t } = useLocale();
  const isActive = status === "active";
  return (
    <Badge
      variant={isActive ? "emerald" : "danger"}
      dot
      className={className}
    >
      {isActive ? t.common.statusActive : t.common.statusDisabled}
    </Badge>
  );
}

/** 审计日志成功/失败结果徽章 */
export function OutcomeBadge({
  status,
  className,
}: {
  status: AuditEventStatus;
  className?: string;
}) {
  const { t } = useLocale();
  const isSuccess = status === "success";
  return (
    <Badge
      variant={isSuccess ? "emerald" : "danger"}
      dot
      className={className}
    >
      {isSuccess ? t.common.statusSuccess : t.common.statusFailure}
    </Badge>
  );
}

/** 基础设施探针健康状态徽章 */
export function ServiceHealthBadge({
  health,
  className,
}: {
  health: ServiceHealth;
  className?: string;
}) {
  const { t } = useLocale();
  const isUp = health === "up";
  return (
    <Badge variant={isUp ? "emerald" : "danger"} dot className={className}>
      {isUp ? t.common.statusUp : t.common.statusDown}
    </Badge>
  );
}

const DELIVERY_STATUS_VARIANTS: Record<WebhookDeliveryStatus, BadgeVariant> = {
  delivered: "emerald",
  retrying: "warning",
  pending: "neutral",
  dead_letter: "danger",
};

/** Webhook 投递记录状态机徽章 */
export function WebhookDeliveryStatusBadge({
  status,
  className,
}: {
  status: WebhookDeliveryStatus;
  className?: string;
}) {
  const { locale } = useLocale();
  return (
    <Badge
      variant={DELIVERY_STATUS_VARIANTS[status] ?? "neutral"}
      dot
      className={className}
    >
      {getLocalizedWebhookDeliveryStatus(status, locale)}
    </Badge>
  );
}
