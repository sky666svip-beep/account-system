import type {
  WebhookDeliveryItem,
  WebhookDeliveryListResult,
  WebhookEndpointCreatedResult,
  WebhookEndpointItem,
  WebhookEndpointListResult,
  WebhookTestPingResult,
} from "@account-system/shared/types";
import type {
  AdminCreateWebhookInput,
  AdminUpdateWebhookInput,
  AdminWebhookDeliveryListQueryInput,
} from "@account-system/shared/validations";
import {
  assertSafeWebhookUrl,
  deliverWebhookById,
  encryptWebhookSecret,
  generateWebhookSecret,
  sendWebhookTestPing,
} from "@account-system/shared/webhooks";
import { adminAuditRepository } from "@/server/repositories/admin-audit.repository";
import { webhookRepository } from "@/server/repositories/webhook.repository";
import type {
  AdminClientContext,
  AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";
import { AdminServiceError } from "@/server/services/admin-error";
import { invalidateAdminStatsCache } from "@/server/services/overview-system.service";

/** 列出全部 Webhook 订阅端点（脱敏，绝不返回密文或明文密钥） */
export async function listWebhookEndpoints(): Promise<WebhookEndpointListResult> {
  return webhookRepository.listEndpoints();
}

/** 创建 Webhook 端点（强制 SSRF 防护 + AES-256-GCM 密文落库 + 一次性返回明文密钥 + 写审计） */
export async function createWebhookEndpoint(params: {
  operator: AuthenticatedAdmin;
  input: AdminCreateWebhookInput;
  context?: AdminClientContext;
}): Promise<WebhookEndpointCreatedResult> {
  await assertSafeWebhookUrl(params.input.url);

  const { secret, secretPrefix } = generateWebhookSecret();
  const secretEncrypted = encryptWebhookSecret(secret);

  const endpoint = await webhookRepository.createEndpoint({
    name: params.input.name,
    url: params.input.url,
    secretEncrypted,
    secretPrefix,
    events: params.input.events,
    status: params.input.status,
    description: params.input.description,
    timeoutMs: params.input.timeoutMs,
    maxRetries: params.input.maxRetries,
    createdBy: params.operator.id,
  });

  await invalidateAdminStatsCache();

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "webhook_created",
    targetType: "webhook",
    targetId: endpoint.id,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `创建 Webhook 端点 ${endpoint.name}（目标：${endpoint.url}，订阅 ${endpoint.events.length} 项事件，前缀：${endpoint.secretPrefix}）`,
  });

  return { endpoint, secret };
}

/** 更新 Webhook 端点配置（修改目标 URL 时强制 SSRF 防护 + 写审计） */
export async function updateWebhookEndpoint(params: {
  operator: AuthenticatedAdmin;
  webhookId: string;
  input: AdminUpdateWebhookInput;
  context?: AdminClientContext;
}): Promise<{ endpoint: WebhookEndpointItem; secret?: string }> {
  const existing = await webhookRepository.findEndpointById(params.webhookId);
  if (!existing) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  if (params.input.url !== undefined) {
    await assertSafeWebhookUrl(params.input.url);
  }

  let rotatedSecret: string | undefined;
  let secretEncrypted: string | undefined;
  let secretPrefix: string | undefined;
  if (params.input.rotateSecret) {
    const generated = generateWebhookSecret();
    rotatedSecret = generated.secret;
    secretPrefix = generated.secretPrefix;
    secretEncrypted = encryptWebhookSecret(generated.secret);
  }

  const updated = await webhookRepository.updateEndpoint(params.webhookId, {
    name: params.input.name,
    url: params.input.url,
    events: params.input.events,
    description: params.input.description,
    status: params.input.status,
    timeoutMs: params.input.timeoutMs,
    maxRetries: params.input.maxRetries,
    secretEncrypted,
    secretPrefix,
  });
  if (!updated) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  await invalidateAdminStatsCache();

  const changes: string[] = [];
  if (params.input.name !== undefined) changes.push(`名称→${updated.name}`);
  if (params.input.url !== undefined) changes.push(`地址→${updated.url}`);
  if (params.input.status !== undefined) changes.push(`状态→${updated.status}`);
  if (params.input.events !== undefined) {
    changes.push(`事件(${updated.events.length}项)`);
  }
  if (params.input.timeoutMs !== undefined) {
    changes.push(`超时→${updated.timeoutMs}ms`);
  }
  if (params.input.maxRetries !== undefined) {
    changes.push(`重试→${updated.maxRetries}次`);
  }
  if (rotatedSecret) {
    changes.push(`同步轮换密钥(前缀:${updated.secretPrefix})`);
  }

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "webhook_updated",
    targetType: "webhook",
    targetId: updated.id,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `更新 Webhook 端点 ${updated.name}：${changes.join("，") || "更新端点说明"}`,
  });

  return rotatedSecret
    ? { endpoint: updated, secret: rotatedSecret }
    : { endpoint: updated };
}

/** 删除 Webhook 端点（级联删除投递历史 + 写审计） */
export async function deleteWebhookEndpoint(params: {
  operator: AuthenticatedAdmin;
  webhookId: string;
  context?: AdminClientContext;
}): Promise<{ deletedId: string; message: string }> {
  const deleted = await webhookRepository.deleteEndpoint(params.webhookId);
  if (!deleted) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  await invalidateAdminStatsCache();

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "webhook_deleted",
    targetType: "webhook",
    targetId: deleted.id,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `删除 Webhook 端点 ${deleted.name}（${deleted.url}）并级联清理历史投递记录`,
  });

  return {
    deletedId: deleted.id,
    message: "已删除 Webhook 端点及其关联投递记录",
  };
}

/** 轮换 Webhook 端点签名密钥（AES-256-GCM 密文覆写，仅本次一次性返回新明文密钥） */
export async function rotateWebhookEndpointSecret(params: {
  operator: AuthenticatedAdmin;
  webhookId: string;
  context?: AdminClientContext;
}): Promise<WebhookEndpointCreatedResult> {
  const existing = await webhookRepository.findEndpointById(params.webhookId);
  if (!existing) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  const { secret, secretPrefix } = generateWebhookSecret();
  const secretEncrypted = encryptWebhookSecret(secret);

  const updated = await webhookRepository.rotateEndpointSecret(
    params.webhookId,
    secretEncrypted,
    secretPrefix
  );
  if (!updated) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "webhook_updated",
    targetType: "webhook",
    targetId: updated.id,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `轮换 Webhook 端点 ${updated.name} 签名密钥（新前缀：${updated.secretPrefix}）`,
  });

  return { endpoint: updated, secret };
}

/** 向指定 Webhook 端点发送同步 webhook.ping 连通性探测并写审计 */
export async function testWebhookEndpoint(params: {
  operator: AuthenticatedAdmin;
  webhookId: string;
  context?: AdminClientContext;
}): Promise<WebhookTestPingResult> {
  const existing = await webhookRepository.findEndpointById(params.webhookId);
  if (!existing) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  const result = await sendWebhookTestPing(params.webhookId);
  await invalidateAdminStatsCache();

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "webhook_tested",
    targetType: "webhook",
    targetId: existing.id,
    status: result.status === "delivered" ? "success" : "failure",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `向 Webhook 端点 ${existing.name} 发送测试 Ping（结果：${result.status}，HTTP：${result.httpStatus ?? "N/A"}，耗时：${result.durationMs}ms）`,
  });

  return result;
}

/** 分页查询指定 Webhook 端点的历史投递记录（支持 status/eventType 筛选与 Keyset 游标分页） */
export async function listWebhookDeliveries(params: {
  webhookId: string;
  query: AdminWebhookDeliveryListQueryInput;
}): Promise<WebhookDeliveryListResult> {
  const endpoint = await webhookRepository.findEndpointById(params.webhookId);
  if (!endpoint) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_NOT_FOUND",
      "指定的 Webhook 端点不存在"
    );
  }

  return webhookRepository.listDeliveriesByEndpoint(
    endpoint.id,
    endpoint.name,
    params.query
  );
}

/** 立即手动重投单条 Webhook 投递记录（含死信重试）并写审计 */
export async function retryWebhookDelivery(params: {
  operator: AuthenticatedAdmin;
  deliveryId: string;
  context?: AdminClientContext;
}): Promise<{ delivery: WebhookDeliveryItem }> {
  const existing = await webhookRepository.findDeliveryById(params.deliveryId);
  if (!existing) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_DELIVERY_NOT_FOUND",
      "指定的 Webhook 投递记录不存在"
    );
  }

  const attempt = await deliverWebhookById(params.deliveryId);
  if (!attempt) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_DELIVERY_NOT_FOUND",
      "指定的 Webhook 投递记录不存在"
    );
  }

  const updated = await webhookRepository.findDeliveryById(params.deliveryId);
  if (!updated) {
    throw new AdminServiceError(
      404,
      "WEBHOOK_DELIVERY_NOT_FOUND",
      "指定的 Webhook 投递记录不存在"
    );
  }

  await invalidateAdminStatsCache();

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "webhook_tested",
    targetType: "webhook",
    targetId: updated.endpointId,
    status: attempt.status === "delivered" ? "success" : "failure",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `手动重投 Webhook 投递记录 ${updated.id}（事件：${updated.eventType}，结果：${attempt.status}，HTTP：${attempt.httpStatus ?? "N/A"}，耗时：${attempt.durationMs}ms）`,
  });

  return { delivery: updated };
}
