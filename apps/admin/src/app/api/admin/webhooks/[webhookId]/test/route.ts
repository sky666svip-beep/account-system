import type { WebhookTestPingResult } from "@account-system/shared/types";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import { testWebhookEndpoint } from "@/server/services/webhook.service";

export const dynamic = "force-dynamic";

/** 向指定 Webhook 端点发送即时 webhook.ping 测试事件（webhooks:write） */
export const POST = createAdminAuthApiHandler<{
  params: Promise<{ webhookId: string }>;
}>(
  "api/admin/webhooks/[webhookId]/test",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { webhookId: rawWebhookId } = await routeContext.params;
    const webhookId = parseUuidPathParam(
      rawWebhookId,
      "无效的 Webhook 端点 ID 格式"
    );

    const result = await testWebhookEndpoint({
      operator: admin,
      webhookId,
      context: { ip, userAgent },
    });

    return apiSuccess<WebhookTestPingResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "webhooks:write",
    fallbackMessage: "发送 Webhook 测试事件失败，请稍后重试",
  }
);
