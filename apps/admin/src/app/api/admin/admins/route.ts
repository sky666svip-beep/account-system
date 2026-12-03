import type {
  AdminAccountListItem,
  AdminAccountListResult,
} from "@account-system/shared/types";
import {
  adminAccountListQuerySchema,
  adminCreateAccountSchema,
} from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseQueryParams,
} from "@/server/http/admin-api-handler";
import {
  createAdminAccount,
  listAdminAccounts,
} from "@/server/services/admin-management.service";

export const dynamic = "force-dynamic";

/** 分页查询管理员账号列表（auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/admins",
  async ({ request, requestId }) => {
    const query = parseQueryParams(
      request,
      adminAccountListQuerySchema,
      "管理员列表查询参数无效"
    );
    const result = await listAdminAccounts(query);
    return apiSuccess<AdminAccountListResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "admins:read",
    fallbackMessage: "查询管理员列表失败，请稍后重试",
  }
);

/** 新增管理员账号（仅 super_admin） */
export const POST = createAdminAuthApiHandler(
  "api/admin/admins",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      adminCreateAccountSchema,
      "请检查新建管理员的输入信息"
    );
    const created = await createAdminAccount({
      operator: admin,
      input,
      context: { ip, userAgent },
    });
    return apiSuccess<{ admin: AdminAccountListItem }>(
      { admin: created },
      { status: 201, requestId }
    );
  },
  {
    permission: "admins:write",
    fallbackMessage: "创建管理员账号失败，请稍后重试",
  }
);
