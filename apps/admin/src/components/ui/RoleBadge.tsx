"use client";

import * as React from "react";
import { Eye } from "lucide-react";
import type { AdminRole } from "@account-system/shared/types";
import { Badge } from "@account-system/shared/ui";
import { cn } from "@account-system/shared/utils";
import { getLocalizedRoleLabel } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";

interface RoleBadgeProps {
  role: AdminRole;
  showReadOnlyIcon?: boolean;
  className?: string;
}

/**
 * 管理员三级 RBAC 语义徽章：
 * - super_admin：翡翠绿点缀
 * - admin：炭黑轮廓高对比
 * - auditor：灰阶只读提示
 */
export function RoleBadge({
  role,
  showReadOnlyIcon = false,
  className,
}: RoleBadgeProps) {
  const { locale } = useLocale();
  const label = getLocalizedRoleLabel(role, locale);

  if (role === "super_admin") {
    return (
      <Badge variant="emerald" dot className={className}>
        {label}
      </Badge>
    );
  }

  if (role === "admin") {
    return (
      <Badge
        variant="outline"
        className={cn(
          "border-ink/40 bg-surface-subtle/60 text-ink dark:border-ink/35",
          className
        )}
      >
        {label}
      </Badge>
    );
  }

  return (
    <Badge variant="neutral" className={className}>
      {showReadOnlyIcon ? (
        <Eye className="h-3 w-3 shrink-0" aria-hidden="true" />
      ) : null}
      <span>{label}</span>
    </Badge>
  );
}
