import type { WebhookDeliveryItem } from "@account-system/shared/types";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { retryWebhookDelivery } from "@/server/services/webhook.service";

export const dynamic = "force-dynamic";

/** 手动立即重投指定 Webhook 投递记录（webhooks:write） */
export const POST = createAdminAuthApiHandler<{
  params: Promise<{ deliveryId: string }>;
}>(
  "api/admin/webhooks/deliveries/[deliveryId]/retry",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { deliveryId: rawDeliveryId } = await routeContext.params;
    const deliveryId = parseUuidPathParam(
      rawDeliveryId,
      "无效的 Webhook 投递记录 ID 格式"
    );

    const result = await retryWebhookDelivery({
      operator: admin,
      deliveryId,
      context: { ip, userAgent },
    });

    return apiSuccess<{ delivery: WebhookDeliveryItem }>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "webhooks:write",
    fallbackMessage: "重投 Webhook 记录失败，请稍后重试",
  }
);
