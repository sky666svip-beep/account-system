import type {
  AccountProfile,
  AdminUserDetail,
} from "@account-system/shared/types";
import { adminUpdateUserProfileSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import {
  getPortalUserDetail,
  updatePortalUserProfileByAdmin,
} from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 获取单个门户用户完整详情（auditor+） */
export const GET = createAdminAuthApiHandler<{
  params: Promise<{ userId: string }>;
}>(
  "api/admin/users/[userId]",
  async ({ requestId }, routeContext) => {
    const { userId: rawUserId } = await routeContext.params;
    const userId = parseUuidPathParam(rawUserId, "无效的用户 ID 格式");
    const detail = await getPortalUserDetail(userId);
    return apiSuccess<AdminUserDetail>(detail, { status: 200, requestId });
  },
  {
    permission: "users:read",
    fallbackMessage: "获取用户详情失败，请稍后重试",
  }
);

/** 后台编辑门户用户基本资料并立即失效门户缓存（admin+） */
export const PATCH = createAdminAuthApiHandler<{
  params: Promise<{ userId: string }>;
}>(
  "api/admin/users/[userId]",
  async ({ admin, request, requestId, ip, userAgent }, routeContext) => {
    const { userId: rawUserId } = await routeContext.params;
    const userId = parseUuidPathParam(rawUserId, "无效的用户 ID 格式");
    const input = await parseJsonBody(
      request,
      adminUpdateUserProfileSchema,
      "请检查提交的用户资料格式"
    );

    const result = await updatePortalUserProfileByAdmin({
      operator: admin,
      userId,
      input,
      context: { ip, userAgent },
    });

    return apiSuccess<{ user: AccountProfile & { sessionVersion: number } }>(
      result,
      { status: 200, requestId }
    );
  },
  {
    permission: "users:write",
    fallbackMessage: "更新用户资料失败，请稍后重试",
  }
);
