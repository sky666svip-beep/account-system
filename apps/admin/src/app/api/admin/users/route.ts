import type {
  AdminUserListItem,
  AdminUserListResult,
} from "@account-system/shared/types";
import {
  adminCreateUserSchema,
  adminUserListQuerySchema,
} from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseQueryParams,
} from "@/server/http/admin-api-handler";
import {
  createPortalUserByAdmin,
  listPortalUsers,
} from "@/server/services/user-management.service";

export const dynamic = "force-dynamic";

/** 分页检索门户用户列表（auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/users",
  async ({ request, requestId }) => {
    const query = parseQueryParams(
      request,
      adminUserListQuerySchema,
      "用户列表查询参数无效"
    );
    const result = await listPortalUsers(query);
    return apiSuccess<AdminUserListResult>(result, { status: 200, requestId });
  },
  {
    permission: "users:read",
    fallbackMessage: "查询用户列表失败，请稍后重试",
  }
);

/** 后台代建 C 端门户用户（admin+，支持企业/自定义邮箱） */
export const POST = createAdminAuthApiHandler(
  "api/admin/users",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      adminCreateUserSchema,
      "请检查新建用户的输入信息"
    );
    const user = await createPortalUserByAdmin({
      operator: admin,
      input,
      context: { ip, userAgent },
    });
    return apiSuccess<{ user: AdminUserListItem }>(
      { user },
      { status: 201, requestId }
    );
  },
  {
    permission: "users:write",
    fallbackMessage: "创建门户用户失败，请稍后重试",
  }
);
