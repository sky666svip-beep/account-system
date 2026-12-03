"use client";

import * as React from "react";
import { Eye } from "lucide-react";
import { isReadOnlyAuditor } from "@/lib/rbac";
import { useLocale } from "@/components/layout/LocaleProvider";
import {
  AdminSessionProvider,
  useAdminSession,
} from "@/components/layout/AdminSessionContext";
import { AdminSidebar } from "@/components/layout/AdminSidebar";
import { AdminTopbar } from "@/components/layout/AdminTopbar";
import { ErrorBanner } from "@/components/ui/EmptyState";

function ConsoleFrame({ children }: { children: React.ReactNode }) {
  const { t } = useLocale();
  const { admin, isLoading, error, refreshAdmin, logout, isLoggingOut } =
    useAdminSession();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const readOnly = isReadOnlyAuditor(admin?.role);

  return (
    <div className="flex min-h-screen w-full bg-canvas text-ink">
      <AdminSidebar
        admin={admin}
        isLoading={isLoading}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <AdminTopbar
          admin={admin}
          mobileOpen={mobileMenuOpen}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onLogout={logout}
          isLoggingOut={isLoggingOut}
        />

        {readOnly ? (
          <div className="border-b border-hairline bg-surface-subtle/70 px-4 py-2 sm:px-6 lg:px-8">
            <div className="mx-auto flex w-full max-w-6xl items-center gap-2 text-xs text-ink-secondary">
              <Eye className="h-3.5 w-3.5 shrink-0 text-ink" aria-hidden="true" />
              <span className="font-medium text-ink">
                {t.common.readOnlyBadge}:
              </span>
              <span>{t.common.readOnlyHint}</span>
            </div>
          </div>
        ) : null}

        <main className="flex-1 px-4 py-6 sm:px-6 sm:py-7 lg:px-8">
          <div className="mx-auto w-full max-w-6xl">
            {error && !admin && !isLoading ? (
              <ErrorBanner
                message={error}
                onRetry={() => void refreshAdmin()}
              />
            ) : (
              children
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

/** 后台管理控制台共享壳层（封装会话状态、侧边栏、顶栏、异常重试与只读审计提示） */
export function ConsoleShell({ children }: { children: React.ReactNode }) {
  return (
    <AdminSessionProvider>
      <ConsoleFrame>{children}</ConsoleFrame>
    </AdminSessionProvider>
  );
}
