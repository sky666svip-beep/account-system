import type { WebhookDeliveryListResult } from "@account-system/shared/types";
import { adminWebhookDeliveryListQuerySchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseQueryParams,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { listWebhookDeliveries } from "@/server/services/webhook.service";

export const dynamic = "force-dynamic";

/** 分页查询指定 Webhook 端点的历史投递记录（支持 status/eventType 与 Keyset 游标分页，webhooks:read） */
export const GET = createAdminAuthApiHandler<{
  params: Promise<{ webhookId: string }>;
}>(
  "api/admin/webhooks/[webhookId]/deliveries",
  async ({ request, requestId }, routeContext) => {
    const { webhookId: rawWebhookId } = await routeContext.params;
    const webhookId = parseUuidPathParam(
      rawWebhookId,
      "无效的 Webhook 端点 ID 格式"
    );
    const query = parseQueryParams(
      request,
      adminWebhookDeliveryListQuerySchema,
      "Webhook 投递记录查询参数无效"
    );

    const result = await listWebhookDeliveries({ webhookId, query });
    return apiSuccess<WebhookDeliveryListResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "webhooks:read",
    fallbackMessage: "查询 Webhook 投递记录失败，请稍后重试",
  }
);
