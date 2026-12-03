"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Sidebar } from "@/components/layout/Sidebar";
import { Topbar } from "@/components/layout/Topbar";
import {
  DashboardAccountProvider,
  useDashboardAccount,
} from "@/components/dashboard/DashboardAccountContext";

function DashboardFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { t } = useLocale();
  const {
    account,
    isLoading,
    activeSection,
    selectSection,
    logout,
    isLoggingOut,
  } = useDashboardAccount();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  const pageTitle = pathname.startsWith("/dashboard/security")
    ? t.dashboard.breadcrumbSecurity
    : t.dashboard.breadcrumbAccount;

  return (
    <div className="flex min-h-screen w-full bg-canvas text-ink">
      <Sidebar
        account={account}
        isLoading={isLoading}
        activeSection={activeSection}
        onSelectSection={selectSection}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          pageTitle={pageTitle}
          mobileOpen={mobileMenuOpen}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onLogout={logout}
          isLoggingOut={isLoggingOut}
        />

        <main className="flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          <div className="mx-auto w-full max-w-5xl">{children}</div>
        </main>
      </div>
    </div>
  );
}

/** SaaS 仪表盘壳层（封装全局账户状态、响应式侧边栏与顶部状态栏） */
export function DashboardShell({ children }: { children: React.ReactNode }) {
  return (
    <DashboardAccountProvider>
      <DashboardFrame>{children}</DashboardFrame>
    </DashboardAccountProvider>
  );
}
