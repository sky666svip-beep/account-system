import type { AdminSessionsResult } from "@account-system/shared/types";
import {
  apiSuccess,
  createAdminAuthApiHandler,
} from "@/server/http/admin-api-handler";
import { getOwnAdminSessions } from "@/server/services/admin-auth.service";

export const dynamic = "force-dynamic";

/** 获取当前管理员自身的多端活跃后台会话列表 */
export const GET = createAdminAuthApiHandler(
  "api/admin/me/sessions",
  async ({ admin, requestId }) => {
    const result = await getOwnAdminSessions(admin);
    return apiSuccess<AdminSessionsResult>(result, { status: 200, requestId });
  },
  { fallbackMessage: "获取活跃后台会话列表失败" }
);
