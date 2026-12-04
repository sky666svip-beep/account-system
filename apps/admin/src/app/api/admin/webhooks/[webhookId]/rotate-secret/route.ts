import type { WebhookEndpointCreatedResult } from "@account-system/shared/types";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { rotateWebhookEndpointSecret } from "@/server/services/webhook.service";

export const dynamic = "force-dynamic";

/** 轮换 Webhook 端点签名密钥并一次性返回新明文密钥（webhooks:write） */
export const POST = createAdminAuthApiHandler<{
  params: Promise<{ webhookId: string }>;
}>(
  "api/admin/webhooks/[webhookId]/rotate-secret",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { webhookId: rawWebhookId } = await routeContext.params;
    const webhookId = parseUuidPathParam(
      rawWebhookId,
      "无效的 Webhook 端点 ID 格式"
    );

    const result = await rotateWebhookEndpointSecret({
      operator: admin,
      webhookId,
      context: { ip, userAgent },
    });

    return apiSuccess<WebhookEndpointCreatedResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "webhooks:write",
    fallbackMessage: "轮换 Webhook 签名密钥失败，请稍后重试",
  }
);
