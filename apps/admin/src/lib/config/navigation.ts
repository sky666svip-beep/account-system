import type { LucideIcon } from "lucide-react";
import {
  Activity,
  ClipboardList,
  LayoutDashboard,
  ShieldAlert,
  UserCog,
  Users,
  Webhook,
} from "lucide-react";
import type { AdminRole } from "@account-system/shared/types";
import {
  ADMIN_ROLES,
  CORE_ADMIN_PERMISSIONS,
  hasAdminPermission,
  type AdminPermission,
} from "@account-system/shared/validations";
import type { AdminDictionary } from "@/lib/i18n";

export type AdminNavSectionKey =
  | "sectionWorkspace"
  | "sectionGovernance"
  | "sectionSystem";

export type AdminNavLabelKey =
  | "overview"
  | "users"
  | "userDetail"
  | "auditLogs"
  | "admins"
  | "adminLogs"
  | "webhooks"
  | "system"
  | "profile";

export interface AdminNavChildRoute {
  readonly pathPrefix: string;
  readonly labelKey: AdminNavLabelKey;
}

export interface AdminNavItem {
  readonly id: string;
  readonly href: string;
  readonly labelKey: AdminNavLabelKey;
  readonly icon: LucideIcon;
  /** 可选能力权限声明（未声明则全员可见；声明后按共享 CORE_ADMIN_PERMISSIONS 过滤） */
  readonly permission?: AdminPermission;
  /** 可选子路由面包屑声明（例如 /users/[userId] 动态详情页） */
  readonly children?: readonly AdminNavChildRoute[];
}

export interface AdminNavGroup {
  readonly id: string;
  readonly sectionKey: AdminNavSectionKey;
  readonly items: readonly AdminNavItem[];
}

export interface BreadcrumbSegment {
  readonly label: string;
  readonly href?: string;
}

/**
 * 后台单一声明式导航与面包屑注册表：
 * 下游业务项目追加新管理模块时，仅需在此注册分组与路由元数据，
 * AdminSidebar 侧栏与 AdminTopbar 面包屑即自动同步生效。
 */
export const ADMIN_NAV_GROUPS: readonly AdminNavGroup[] = [
  {
    id: "workspace",
    sectionKey: "sectionWorkspace",
    items: [
      {
        id: "overview",
        href: "/overview",
        labelKey: "overview",
        icon: LayoutDashboard,
        permission: "overview:read",
      },
      {
        id: "users",
        href: "/users",
        labelKey: "users",
        icon: Users,
        permission: "users:read",
        children: [{ pathPrefix: "/users/", labelKey: "userDetail" }],
      },
      {
        id: "audit-logs",
        href: "/audit-logs",
        labelKey: "auditLogs",
        icon: ShieldAlert,
        permission: "audit:read",
      },
    ],
  },
  {
    id: "governance",
    sectionKey: "sectionGovernance",
    items: [
      {
        id: "admins",
        href: "/admins",
        labelKey: "admins",
        icon: UserCog,
        permission: "admins:read",
      },
      {
        id: "admin-logs",
        href: "/admin-logs",
        labelKey: "adminLogs",
        icon: ClipboardList,
        permission: "audit:read",
      },
    ],
  },
  {
    id: "system",
    sectionKey: "sectionSystem",
    items: [
      {
        id: "webhooks",
        href: "/webhooks",
        labelKey: "webhooks",
        icon: Webhook,
        permission: "webhooks:read",
      },
      {
        id: "system",
        href: "/system",
        labelKey: "system",
        icon: Activity,
        permission: "system:read",
      },
    ],
  },
] as const;

function isItemVisibleForRole(
  item: AdminNavItem,
  role: AdminRole | undefined | null
): boolean {
  if (!item.permission) return true;
  if (role) {
    return hasAdminPermission(role, item.permission);
  }
  // 会话加载中仅预显全角色皆可访问的基础只读入口，防止高权限菜单在鉴权完成前闪烁
  return CORE_ADMIN_PERMISSIONS[item.permission].length === ADMIN_ROLES.length;
}

/** 按当前管理员角色筛选可见侧栏导航分组 */
export function getVisibleAdminNavGroups(
  role: AdminRole | undefined | null
): AdminNavGroup[] {
  return ADMIN_NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => isItemVisibleForRole(item, role)),
  })).filter((group) => group.items.length > 0);
}

/** 基于声明式注册表解析当前路径的动态面包屑段落 */
export function resolveAdminBreadcrumbs(
  pathname: string,
  t: AdminDictionary
): BreadcrumbSegment[] {
  if (pathname === "/profile" || pathname.startsWith("/profile/")) {
    return [{ label: t.nav.profile }];
  }

  for (const group of ADMIN_NAV_GROUPS) {
    for (const item of group.items) {
      if (item.children) {
        const matchedChild = item.children.find((child) =>
          pathname.startsWith(child.pathPrefix)
        );
        if (matchedChild) {
          return [
            { label: t.nav[item.labelKey], href: item.href },
            { label: t.nav[matchedChild.labelKey] },
          ];
        }
      }
      if (pathname === item.href || pathname.startsWith(`${item.href}/`)) {
        return [{ label: t.nav[item.labelKey] }];
      }
    }
  }

  return [{ label: t.nav.overview }];
}
