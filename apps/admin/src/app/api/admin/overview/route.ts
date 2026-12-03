import type { AdminDashboardOverview } from "@account-system/shared/types";
import {
  apiSuccess,
  createAdminAuthApiHandler,
} from "@/server/http/admin-api-handler";
import { getAdminDashboardOverview } from "@/server/services/overview-system.service";

export const dynamic = "force-dynamic";

/** 后台运营总览指标、近 14 日注册趋势、近期告警与近期管理员操作（auditor+） */
export const GET = createAdminAuthApiHandler(
  "api/admin/overview",
  async ({ requestId }) => {
    const overview = await getAdminDashboardOverview();
    return apiSuccess<AdminDashboardOverview>(overview, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "overview:read",
    fallbackMessage: "加载运营概览数据失败，请稍后重试",
  }
);
