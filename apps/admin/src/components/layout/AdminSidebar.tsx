"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, X } from "lucide-react";
import type { AdminProfile } from "@account-system/shared/types";
import { cn, getInitials } from "@account-system/shared/utils";
import { ADMIN_BRAND } from "@/lib/config/admin";
import { getVisibleAdminNavGroups } from "@/lib/config/navigation";
import { useLocale } from "@/components/layout/LocaleProvider";
import { AdminBrandMark } from "@/components/ui/AdminBrandMark";
import { RoleBadge } from "@/components/ui/RoleBadge";

interface AdminSidebarProps {
  admin: AdminProfile | null;
  isLoading: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

function SidebarBody({
  admin,
  isLoading,
  onCloseMobile,
  showCloseButton = false,
}: Omit<AdminSidebarProps, "mobileOpen"> & { showCloseButton?: boolean }) {
  const pathname = usePathname();
  const { t, brandName } = useLocale();
  const initials = admin ? getInitials(admin.displayName, admin.email) : "";
  const isProfileActive = pathname.startsWith("/profile");

  const navGroups = React.useMemo(
    () => getVisibleAdminNavGroups(admin?.role),
    [admin?.role]
  );

  const isRouteActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  return (
    <div className="flex h-full flex-col bg-surface text-ink">
      {/* 顶部后台专属品牌头（高度 56px 与 Topbar 严格对齐，醒目呈现 ADMIN CONSOLE 微标） */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-hairline px-4">
        <Link
          href="/overview"
          onClick={onCloseMobile}
          className="flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <AdminBrandMark size={28} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-ink">
              {brandName}
            </p>
            <p className="flex items-center gap-1.5 truncate text-[10px] font-semibold tracking-wider text-accent-text tabular-mono uppercase">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                aria-hidden="true"
              />
              <span className="truncate">{ADMIN_BRAND.code}</span>
            </p>
          </div>
        </Link>

        {showCloseButton ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={t.nav.closeNav}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors duration-150 hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {/* 声明式主导航列表（按角色能力自动过滤） */}
      <nav aria-label={t.common.menu} className="flex-1 overflow-y-auto px-3 py-4">
        <div className="space-y-5">
          {navGroups.map((group, groupIndex) => (
            <div
              key={group.id}
              className={groupIndex > 0 ? "border-t border-hairline pt-4" : undefined}
            >
              <p className="px-2.5 text-[11px] font-medium tracking-wider text-ink-secondary uppercase">
                {t.nav[group.sectionKey]}
              </p>
              <ul className="mt-2 space-y-1">
                {group.items.map(({ id, href, labelKey, icon: Icon }) => {
                  const active = isRouteActive(href);
                  const label = t.nav[labelKey];
                  return (
                    <li key={id}>
                      <Link
                        href={href}
                        onClick={onCloseMobile}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "group relative flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150 ease-out",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                          active
                            ? "bg-surface-subtle font-medium text-ink"
                            : "text-ink-secondary hover:bg-surface-subtle/70 hover:text-ink"
                        )}
                      >
                        {active ? (
                          <span
                            className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-accent"
                            aria-hidden="true"
                          />
                        ) : null}
                        <Icon
                          className={cn(
                            "h-4 w-4 shrink-0 transition-colors duration-150",
                            active
                              ? "text-accent"
                              : "text-ink-secondary group-hover:text-ink"
                          )}
                          aria-hidden="true"
                        />
                        <span className="truncate">{label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </nav>

      {/* 底部当前管理员身份卡，点击直达 /profile */}
      <div className="shrink-0 border-t border-hairline p-3">
        {isLoading ? (
          <div className="flex items-center gap-2.5 rounded-md border border-hairline bg-canvas p-2.5">
            <div className="h-8 w-8 shrink-0 animate-pulse rounded-md bg-surface-subtle" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="h-3.5 w-20 animate-pulse rounded bg-surface-subtle" />
              <div className="h-3 w-28 animate-pulse rounded bg-surface-subtle" />
            </div>
          </div>
        ) : admin ? (
          <Link
            href="/profile"
            onClick={onCloseMobile}
            aria-current={isProfileActive ? "page" : undefined}
            className={cn(
              "group flex flex-col gap-2 rounded-md border px-2.5 py-2.5 transition-colors duration-150",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              isProfileActive
                ? "border-accent-border bg-accent-soft/40"
                : "border-hairline bg-canvas hover:border-hairline-strong hover:bg-surface-subtle/60"
            )}
          >
            <div className="flex items-center gap-2.5">
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-accent-border bg-accent-soft text-xs font-semibold text-accent-text tabular-mono"
                aria-hidden="true"
              >
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-ink">
                  {admin.displayName}
                </p>
                <p className="truncate text-[11px] text-ink-secondary">
                  {admin.email}
                </p>
              </div>
              <ChevronRight
                className="h-3.5 w-3.5 shrink-0 text-ink-secondary transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink"
                aria-hidden="true"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <RoleBadge role={admin.role} showReadOnlyIcon />
              <span className="text-[11px] text-ink-secondary group-hover:text-ink">
                {t.nav.profile}
              </span>
            </div>
          </Link>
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

/** 后台响应式侧边栏（桌面端 240px 固定 + 移动端抽屉菜单、键盘焦点陷阱与背景滚动锁定） */
export function AdminSidebar({
  admin,
  isLoading,
  mobileOpen,
  onCloseMobile,
}: AdminSidebarProps) {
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
        <SidebarBody
          admin={admin}
          isLoading={isLoading}
          onCloseMobile={onCloseMobile}
        />
      </aside>

      {mobileOpen ? (
        <div
          id="admin-mobile-nav"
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
            className="relative z-10 flex h-full w-64 max-w-[84vw] flex-col border-r border-hairline bg-surface focus:outline-none"
          >
            <SidebarBody
              admin={admin}
              isLoading={isLoading}
              onCloseMobile={onCloseMobile}
              showCloseButton
            />
          </aside>
        </div>
      ) : null}
    </>
  );
}
