import type { AdminRole } from "@account-system/shared/types";
import {
  CORE_ADMIN_PERMISSIONS,
  getRolePermissions,
  hasAdminPermission,
  type AdminPermission,
} from "@account-system/shared/validations";

export {
  CORE_ADMIN_PERMISSIONS,
  getRolePermissions,
  hasAdminPermission,
  type AdminPermission,
};

/** 管理员角色权限层级（仅用于前端展示辅助，核心权限以共享 CORE_ADMIN_PERMISSIONS 与服务端 RBAC 为准） */
const ROLE_LEVEL: Record<AdminRole, number> = {
  auditor: 1,
  admin: 2,
  super_admin: 3,
};

/** 判断当前角色是否达到最低权限等级 */
export function hasMinRole(
  role: AdminRole | undefined | null,
  minRole: AdminRole
): boolean {
  if (!role) return false;
  return ROLE_LEVEL[role] >= ROLE_LEVEL[minRole];
}

/** 判断当前角色是否命中允许的角色白名单 */
export function hasRoleAccess(
  role: AdminRole | undefined | null,
  allowedRoles: readonly AdminRole[]
): boolean {
  if (!role) return false;
  return allowedRoles.includes(role);
}

/** 是否具备 C 端用户治理写权限（单源复用共享 RBAC 能力表） */
export function canManageUsers(role: AdminRole | undefined | null): boolean {
  return hasAdminPermission(role, "users:write");
}

/** 是否具备 Webhook 端点配置与测试/重投写权限（单源复用共享 RBAC 能力表） */
export function canManageWebhooks(role: AdminRole | undefined | null): boolean {
  return hasAdminPermission(role, "webhooks:write");
}

/** 是否具备管理员账号全生命周期治理权限（单源复用共享 RBAC 能力表） */
export function canManageAdmins(role: AdminRole | undefined | null): boolean {
  return hasAdminPermission(role, "admins:write");
}

/** 是否允许手动触发历史会话与审计日志分批清理（单源复用共享 RBAC 能力表） */
export function canTriggerSystemCleanup(
  role: AdminRole | undefined | null
): boolean {
  return hasAdminPermission(role, "system:write");
}

/** 是否为只读审计员角色 */
export function isReadOnlyAuditor(
  role: AdminRole | undefined | null
): boolean {
  return role === "auditor";
}
