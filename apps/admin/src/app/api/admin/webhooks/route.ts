import type {
  WebhookEndpointCreatedResult,
  WebhookEndpointListResult,
} from "@account-system/shared/types";
import { adminCreateWebhookSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
} from "@/server/http/admin-api-handler";
import {
  createWebhookEndpoint,
  listWebhookEndpoints,
} from "@/server/services/webhook.service";

export const dynamic = "force-dynamic";

/** 查询全部 Webhook 订阅端点列表（webhooks:read） */
export const GET = createAdminAuthApiHandler(
  "api/admin/webhooks",
  async ({ requestId }) => {
    const result = await listWebhookEndpoints();
    return apiSuccess<WebhookEndpointListResult>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "webhooks:read",
    fallbackMessage: "获取 Webhook 端点列表失败，请稍后重试",
  }
);

/** 创建新的 Webhook 订阅端点并一次性返回明文签名密钥（webhooks:write） */
export const POST = createAdminAuthApiHandler(
  "api/admin/webhooks",
  async ({ admin, request, requestId, ip, userAgent }) => {
    const input = await parseJsonBody(
      request,
      adminCreateWebhookSchema,
      "请检查 Webhook 端点配置信息"
    );
    const created = await createWebhookEndpoint({
      operator: admin,
      input,
      context: { ip, userAgent },
    });
    return apiSuccess<WebhookEndpointCreatedResult>(created, {
      status: 201,
      requestId,
    });
  },
  {
    permission: "webhooks:write",
    fallbackMessage: "创建 Webhook 端点失败，请稍后重试",
  }
);
