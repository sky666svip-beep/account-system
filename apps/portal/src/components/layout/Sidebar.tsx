"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, ShieldCheck, UserRound, X } from "lucide-react";
import { PORTAL_BRAND } from "@/lib/config/portal";
import type { AccountProfile } from "@account-system/shared/types";
import { cn, getInitials } from "@account-system/shared/utils";
import { useLocale } from "@/components/layout/LocaleProvider";
import { BrandMark } from "@account-system/shared/ui";

export type DashboardSection = "overview" | "profile";

interface SidebarProps {
  account: AccountProfile | null;
  isLoading: boolean;
  activeSection: DashboardSection;
  onSelectSection: (section: DashboardSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

function SidebarContent({
  account,
  isLoading,
  activeSection,
  onSelectSection,
  onCloseMobile,
  showCloseButton = false,
}: Omit<SidebarProps, "mobileOpen"> & { showCloseButton?: boolean }) {
  const pathname = usePathname();
  const { t, brandName } = useLocale();
  const isSecurityRoute = pathname.startsWith("/dashboard/security");
  const initials = account ? getInitials(account.displayName, account.email) : "";

  const accountNavItems: ReadonlyArray<{
    id: DashboardSection;
    label: string;
    href: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: "overview",
      label: t.dashboard.navOverview,
      href: "/dashboard#overview",
      icon: LayoutGrid,
    },
    {
      id: "profile",
      label: t.dashboard.navProfile,
      href: "/dashboard#profile",
      icon: UserRound,
    },
  ];

  const handleNavClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    section: DashboardSection
  ) => {
    event.preventDefault();
    onSelectSection(section);
    onCloseMobile();
  };

  return (
    <div className="flex h-full flex-col bg-surface text-ink">
      {/* 顶部工作区标识（高度 56px 与 Topbar 严格对齐） */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-hairline px-4">
        <Link
          href="/dashboard"
          onClick={onCloseMobile}
          className="flex items-center gap-2.5 min-w-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <BrandMark size={28} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-ink">
              {brandName}
            </p>
            <p className="truncate text-[10px] font-medium tracking-wider text-ink-secondary tabular-mono uppercase">
              {PORTAL_BRAND.code}
            </p>
          </div>
        </Link>
        {showCloseButton ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={t.dashboard.closeNav}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors duration-150 hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {/* 主导航区 */}
      <nav aria-label={t.common.menu} className="flex-1 overflow-y-auto px-3 py-4">
        <p className="px-2.5 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
          {t.dashboard.navSectionMain}
        </p>
        <ul className="mt-2 space-y-1">
          {accountNavItems.map(({ id, label, href, icon: Icon }) => {
            const isActive = !isSecurityRoute && activeSection === id;
            return (
              <li key={id}>
                <a
                  href={href}
                  onClick={(event) => handleNavClick(event, id)}
                  aria-current={isActive ? "location" : undefined}
                  className={cn(
                    "group relative flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150 ease-out",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    isActive
                      ? "bg-surface-subtle font-medium text-ink"
                      : "text-ink-secondary hover:bg-surface-subtle/70 hover:text-ink"
                  )}
                >
                  {isActive ? (
                    <span
                      className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-accent"
                      aria-hidden="true"
                    />
                  ) : null}
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0 transition-colors duration-150",
                      isActive
                        ? "text-accent"
                        : "text-ink-secondary group-hover:text-ink"
                    )}
                    aria-hidden="true"
                  />
                  <span className="truncate">{label}</span>
                </a>
              </li>
            );
          })}
        </ul>

        <div className="mt-6 border-t border-hairline pt-5">
          <p className="px-2.5 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
            {t.dashboard.navSectionSecurity}
          </p>
          <ul className="mt-2 space-y-1">
            <li>
              <Link
                href="/dashboard/security"
                onClick={onCloseMobile}
                aria-current={isSecurityRoute ? "page" : undefined}
                className={cn(
                  "group relative flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150 ease-out",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  isSecurityRoute
                    ? "bg-surface-subtle font-medium text-ink"
                    : "text-ink-secondary hover:bg-surface-subtle/70 hover:text-ink"
                )}
              >
                {isSecurityRoute ? (
                  <span
                    className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-accent"
                    aria-hidden="true"
                  />
                ) : null}
                <ShieldCheck
                  className={cn(
                    "h-4 w-4 shrink-0 transition-colors duration-150",
                    isSecurityRoute
                      ? "text-accent"
                      : "text-ink-secondary group-hover:text-ink"
                  )}
                  aria-hidden="true"
                />
                <span className="truncate">{t.dashboard.navSecurity}</span>
              </Link>
            </li>
          </ul>
        </div>
      </nav>

      {/* 底部当前用户摘要卡片 */}
      <div className="shrink-0 border-t border-hairline p-3">
        {isLoading ? (
          <div className="flex items-center gap-2.5 rounded-md border border-hairline bg-canvas p-2.5">
            <div className="h-8 w-8 shrink-0 animate-pulse rounded-md bg-surface-subtle" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="h-3.5 w-20 animate-pulse rounded bg-surface-subtle" />
              <div className="h-3 w-32 animate-pulse rounded bg-surface-subtle" />
            </div>
          </div>
        ) : account ? (
          <div className="flex items-center gap-2.5 rounded-md border border-hairline bg-canvas px-2.5 py-2">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-accent-border bg-accent-soft text-xs font-semibold text-accent-text tabular-mono"
              aria-hidden="true"
            >
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-ink">
                {account.displayName}
              </p>
              <p className="truncate text-[11px] text-ink-secondary">
                {account.email}
              </p>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  ).filter(
    (el) =>
      !el.hasAttribute("disabled") &&
      el.getAttribute("aria-hidden") !== "true" &&
      (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0)
  );
}

/** SaaS 响应式侧边导航栏（桌面端 240px 固定 + 移动端抽屉式折叠与完整键盘焦点陷阱） */
export function Sidebar({
  account,
  isLoading,
  activeSection,
  onSelectSection,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const { t } = useLocale();
  const drawerRef = React.useRef<HTMLElement>(null);
  const onCloseMobileRef = React.useRef(onCloseMobile);

  React.useEffect(() => {
    onCloseMobileRef.current = onCloseMobile;
  }, [onCloseMobile]);

  React.useEffect(() => {
    if (!mobileOpen) return;

    const previousFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const rafId = window.requestAnimationFrame(() => {
      const drawer = drawerRef.current;
      if (!drawer || drawer.contains(document.activeElement)) return;
      const focusables = getFocusableElements(drawer);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        drawer.focus();
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseMobileRef.current();
        return;
      }

      if (event.key !== "Tab") return;

      const drawer = drawerRef.current;
      if (!drawer) return;

      const focusables = getFocusableElements(drawer);
      if (focusables.length === 0) {
        event.preventDefault();
        drawer.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !drawer.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !drawer.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      if (previousFocused && previousFocused.isConnected) {
        previousFocused.focus();
      }
    };
  }, [mobileOpen]);

  return (
    <>
      <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-hairline">
        <SidebarContent
          account={account}
          isLoading={isLoading}
          activeSection={activeSection}
          onSelectSection={onSelectSection}
          onCloseMobile={onCloseMobile}
        />
      </aside>

      {mobileOpen ? (
        <div
          id="portal-mobile-nav"
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={t.common.menu}
        >
          <div
            className="fixed inset-0 bg-black/45 transition-opacity duration-150"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            ref={drawerRef}
            tabIndex={-1}
            className="relative z-10 flex h-full w-64 max-w-[82vw] flex-col border-r border-hairline bg-surface focus:outline-none"
          >
            <SidebarContent
              account={account}
              isLoading={isLoading}
              activeSection={activeSection}
              onSelectSection={onSelectSection}
              onCloseMobile={onCloseMobile}
              showCloseButton
            />
          </aside>
        </div>
      ) : null}
    </>
  );
}
