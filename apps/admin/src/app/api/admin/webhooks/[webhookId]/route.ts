import type { WebhookEndpointItem } from "@account-system/shared/types";
import { adminUpdateWebhookSchema } from "@account-system/shared/validations";
import {
  apiSuccess,
  createAdminAuthApiHandler,
  parseJsonBody,
  parseUuidPathParam,
} from "@/server/http/admin-api-handler";
import {
  deleteWebhookEndpoint,
  updateWebhookEndpoint,
} from "@/server/services/webhook.service";

export const dynamic = "force-dynamic";

/** 更新 Webhook 端点配置（修改 URL 时强检 SSRF，webhooks:write） */
export const PATCH = createAdminAuthApiHandler<{
  params: Promise<{ webhookId: string }>;
}>(
  "api/admin/webhooks/[webhookId]",
  async ({ admin, request, requestId, ip, userAgent }, routeContext) => {
    const { webhookId: rawWebhookId } = await routeContext.params;
    const webhookId = parseUuidPathParam(
      rawWebhookId,
      "无效的 Webhook 端点 ID 格式"
    );
    const input = await parseJsonBody(
      request,
      adminUpdateWebhookSchema,
      "请检查 Webhook 更新字段格式"
    );

    const result = await updateWebhookEndpoint({
      operator: admin,
      webhookId,
      input,
      context: { ip, userAgent },
    });

    return apiSuccess<{ endpoint: WebhookEndpointItem; secret?: string }>(
      result,
      { status: 200, requestId }
    );
  },
  {
    permission: "webhooks:write",
    fallbackMessage: "更新 Webhook 端点失败，请稍后重试",
  }
);

/** 删除 Webhook 端点并级联清理历史投递记录（webhooks:write） */
export const DELETE = createAdminAuthApiHandler<{
  params: Promise<{ webhookId: string }>;
}>(
  "api/admin/webhooks/[webhookId]",
  async ({ admin, requestId, ip, userAgent }, routeContext) => {
    const { webhookId: rawWebhookId } = await routeContext.params;
    const webhookId = parseUuidPathParam(
      rawWebhookId,
      "无效的 Webhook 端点 ID 格式"
    );

    const result = await deleteWebhookEndpoint({
      operator: admin,
      webhookId,
      context: { ip, userAgent },
    });

    return apiSuccess<{ deletedId: string; message: string }>(result, {
      status: 200,
      requestId,
    });
  },
  {
    permission: "webhooks:write",
    fallbackMessage: "删除 Webhook 端点失败，请稍后重试",
  }
);
