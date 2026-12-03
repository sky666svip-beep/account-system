"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRight, LogOut, Menu } from "lucide-react";
import { broadcastAuthEvent } from "@/lib/auth-sync";
import { Button } from "@account-system/shared/ui";
import { LanguageToggle } from "@/components/layout/LanguageToggle";
import { useLocale } from "@/components/layout/LocaleProvider";
import { ThemeToggle } from "@/components/layout/ThemeToggle";

interface TopbarProps {
  pageTitle?: string;
  mobileOpen?: boolean;
  onOpenMobileMenu: () => void;
  onLogout: () => Promise<void> | void;
  isLoggingOut: boolean;
}

/** 仪表盘顶部状态栏（高度 56px + 1px 底边框 + 动态双语面包屑 + 语言/主题切换 + 跨标签页登出广播） */
export function Topbar({
  pageTitle,
  mobileOpen = false,
  onOpenMobileMenu,
  onLogout,
  isLoggingOut,
}: TopbarProps) {
  const { t } = useLocale();
  const resolvedTitle = pageTitle ?? t.dashboard.breadcrumbAccount;

  const handleLogout = async () => {
    if (isLoggingOut) return;
    await onLogout();
    broadcastAuthEvent("logout");
  };

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-surface px-3 sm:gap-3 sm:px-6">
      {/* 左侧：移动端菜单按钮 + 动态面包屑路径 */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label={t.dashboard.openNav}
          aria-expanded={mobileOpen}
          aria-controls={mobileOpen ? "portal-mobile-nav" : undefined}
          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md border border-hairline bg-surface text-ink-secondary transition-colors duration-150 hover:border-hairline-strong hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:hidden"
        >
          <Menu className="h-4 w-4" aria-hidden="true" />
        </button>

        <nav
          aria-label={t.dashboard.breadcrumbAria}
          className="flex items-center gap-1.5 text-sm min-w-0"
        >
          <Link
            href="/dashboard"
            className="hidden cursor-pointer rounded-sm text-ink-secondary transition-colors duration-150 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:inline"
          >
            {t.dashboard.breadcrumbHome}
          </Link>
          <ChevronRight
            className="hidden h-3.5 w-3.5 shrink-0 text-ink-secondary/70 sm:inline"
            aria-hidden="true"
          />
          <span className="truncate font-medium tracking-tight text-ink">
            {resolvedTitle}
          </span>
        </nav>
      </div>

      {/* 右侧：翡翠绿在线状态点 + 语言切换 + 主题切换 + 退出登录 */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <div
          className="inline-flex h-9 items-center gap-2 rounded-md border border-hairline bg-canvas px-2 sm:px-2.5 text-xs text-ink-secondary"
          title={t.dashboard.serviceOnline}
        >
          <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-45" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
          </span>
          <span className="hidden md:inline font-medium text-ink">
            {t.common.statusOnline}
          </span>
        </div>

        <LanguageToggle />
        <ThemeToggle />

        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleLogout()}
          isLoading={isLoggingOut}
          loadingText={t.dashboard.loggingOut}
          className="h-9 px-2.5 sm:px-3"
          aria-label={t.dashboard.logout}
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{t.dashboard.logout}</span>
        </Button>
      </div>
    </header>
  );
}
