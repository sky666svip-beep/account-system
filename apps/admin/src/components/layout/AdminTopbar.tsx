"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, LogOut, Menu, Shield } from "lucide-react";
import type { AdminProfile } from "@account-system/shared/types";
import { Button } from "@account-system/shared/ui";
import { ADMIN_BRAND } from "@/lib/config/admin";
import { resolveAdminBreadcrumbs } from "@/lib/config/navigation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { LanguageToggle } from "@/components/layout/LanguageToggle";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { RoleBadge } from "@/components/ui/RoleBadge";

interface AdminTopbarProps {
  admin: AdminProfile | null;
  mobileOpen?: boolean;
  onOpenMobileMenu: () => void;
  onLogout: () => Promise<void> | void;
  isLoggingOut: boolean;
}

/** 控制台顶部状态栏（基于声明式注册表的动态面包屑 + 身份微标 + 语言/主题切换 + 退出登录） */
export function AdminTopbar({
  admin,
  mobileOpen = false,
  onOpenMobileMenu,
  onLogout,
  isLoggingOut,
}: AdminTopbarProps) {
  const pathname = usePathname();
  const { t } = useLocale();

  const breadcrumbs = React.useMemo(
    () => resolveAdminBreadcrumbs(pathname, t),
    [pathname, t]
  );

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-surface px-3 sm:gap-3 sm:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label={t.nav.openNav}
          aria-expanded={mobileOpen}
          aria-controls={mobileOpen ? "admin-mobile-nav" : undefined}
          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md border border-hairline bg-surface text-ink-secondary transition-colors duration-150 hover:border-hairline-strong hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:hidden"
        >
          <Menu className="h-4 w-4" aria-hidden="true" />
        </button>

        <nav
          aria-label={t.nav.breadcrumbAria}
          className="flex min-w-0 items-center gap-1.5 text-sm"
        >
          <Link
            href="/overview"
            className="hidden cursor-pointer rounded-sm text-ink-secondary transition-colors duration-150 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:inline"
          >
            {t.nav.breadcrumbRoot}
          </Link>
          {breadcrumbs.map((segment, index) => {
            const isLast = index === breadcrumbs.length - 1;
            return (
              <React.Fragment key={segment.label}>
                <ChevronRight
                  className={
                    index === 0
                      ? "hidden h-3.5 w-3.5 shrink-0 text-ink-secondary/70 sm:inline"
                      : "h-3.5 w-3.5 shrink-0 text-ink-secondary/70"
                  }
                  aria-hidden="true"
                />
                {segment.href && !isLast ? (
                  <Link
                    href={segment.href}
                    className="truncate rounded-sm text-ink-secondary transition-colors duration-150 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {segment.label}
                  </Link>
                ) : (
                  <span className="truncate font-medium tracking-tight text-ink">
                    {segment.label}
                  </span>
                )}
              </React.Fragment>
            );
          })}
        </nav>
      </div>

      {/* 右侧：ADMIN CONSOLE 微标 + 角色徽章 + 语言/主题切换 + 退出 */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        <div className="hidden items-center gap-2 rounded-md border border-hairline bg-canvas px-2.5 py-1 md:inline-flex">
          <Shield
            className="h-3.5 w-3.5 shrink-0 text-accent"
            aria-hidden="true"
          />
          <span className="text-[11px] font-semibold tracking-wider text-ink tabular-mono uppercase">
            {ADMIN_BRAND.code}
          </span>
          {admin ? (
            <>
              <span className="h-3 w-px bg-hairline" aria-hidden="true" />
              <RoleBadge role={admin.role} showReadOnlyIcon />
            </>
          ) : null}
        </div>

        <LanguageToggle />
        <ThemeToggle />

        <Button
          variant="secondary"
          size="sm"
          onClick={() => void onLogout()}
          isLoading={isLoggingOut}
          loadingText={t.nav.loggingOut}
          className="h-9 px-2.5 sm:px-3"
          aria-label={t.nav.logout}
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{t.nav.logout}</span>
        </Button>
      </div>
    </header>
  );
}
