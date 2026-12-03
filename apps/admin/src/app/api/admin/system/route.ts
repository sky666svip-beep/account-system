import type { AdminSystemStatus } from "@account-system/shared/types";
import {
  apiSuccess,
  createAdminAuthApiHandler,
} from "@/server/http/admin-api-handler";
import { getAdminSystemStatus } from "@/server/services/overview-system.service";

export const dynamic = "force-dynamic";

/** 获取后台系统监控总览（探针状态、核心表体量、生产基线预检与脱敏运行参数，auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/system",
  async ({ requestId }) => {
    const status = await getAdminSystemStatus();
    return apiSuccess<AdminSystemStatus>(status, { status: 200, requestId });
  },
  {
    permission: "system:read",
    fallbackMessage: "获取系统监控状态失败，请稍后重试",
  }
);
