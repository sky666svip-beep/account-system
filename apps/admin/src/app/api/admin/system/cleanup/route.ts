import type { CleanupResult } from "@account-system/shared/db/cleanup";
import { adminCleanupTriggerSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
} from "@/server/http/admin-api-handler";
import { triggerAdminSystemCleanup } from "@/server/services/overview-system.service";

export const dynamic = "force-dynamic";

/** 手动触发过期会话与超期审计日志分批无锁清理（仅 super_admin，复用共享流式防 DoS 解析器） */
export const POST = createAdminAuthApiHandler(
  "api/admin/system/cleanup",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(request, adminCleanupTriggerSchema, {
      allowEmpty: true,
      invalidFallbackMessage: "清理参数格式无效",
    });

    const data = await triggerAdminSystemCleanup({
      operator: admin,
      input,
      context: { ip, userAgent },
    });

    return apiSuccess<{ result: CleanupResult; message: string }>(data, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "system:write",
    fallbackMessage: "执行历史数据分批清理失败，请稍后重试",
  }
);
