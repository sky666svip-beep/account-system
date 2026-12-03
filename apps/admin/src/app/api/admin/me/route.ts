import type { AdminProfile } from "@account-system/shared/types";
import {
  apiSuccess,
  createAdminAuthApiHandler,
} from "@/server/http/admin-api-handler";

export const dynamic = "force-dynamic";

/** 获取当前已登录管理员的身份资料与角色信息 */
export const GET = createAdminAuthApiHandler(
  "api/admin/me",
  async ({ admin, requestId }) => {
    const profile: AdminProfile = {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      role: admin.role,
      status: admin.status,
      sessionVersion: admin.sessionVersion,
      loginCount: admin.loginCount,
      lastLoginAt: admin.lastLoginAt,
      createdAt: admin.createdAt,
      updatedAt: admin.updatedAt,
    };

    return apiSuccess<{ admin: AdminProfile }>(
      { admin: profile },
      { status: 200, requestId }
    );
  },
  { fallbackMessage: "获取当前管理员信息失败" }
);
