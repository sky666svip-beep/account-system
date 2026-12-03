import type { AdminPermission, AdminProfile, AdminRole } from "@account-system/shared/types";
import {
  CORE_ADMIN_PERMISSIONS,
  getRolePermissions,
  hasAdminPermission,
} from "@account-system/shared/validations";
import { AdminServiceError } from "@/server/services/admin-error";

export { CORE_ADMIN_PERMISSIONS, getRolePermissions, hasAdminPermission };
export type { AdminPermission };

/** 判断指定管理员角色是否满足接口要求的允许角色集合 */
export function hasAllowedAdminRole(
  role: AdminRole,
  allowedRoles?: readonly AdminRole[]
): boolean {
  if (!allowedRoles || allowedRoles.length === 0) {
    return true;
  }
  return allowedRoles.includes(role);
}

/** 校验当前管理员是否满足指定角色集合或核心权限能力，不足时抛出 403 AdminServiceError */
export function requireAdminRole(
  admin: Pick<AdminProfile, "role">,
  allowedOrPermission: readonly AdminRole[] | AdminPermission
): void {
  const isAllowed =
    typeof allowedOrPermission === "string"
      ? hasAdminPermission(admin.role, allowedOrPermission)
      : hasAllowedAdminRole(admin.role, allowedOrPermission);

  if (!isAllowed) {
    throw new AdminServiceError(
      403,
      "FORBIDDEN",
      "当前管理员角色无权执行该操作"
    );
  }
}
