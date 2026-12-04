import { logger } from "@account-system/shared/http";
import {
  dispatchAccountEvent,
  type WebhookEventType,
} from "@account-system/shared/webhooks";

/**
 * 门户容错非阻断 Webhook 账户事件发射器：
 * - 入队持久化 webhook_deliveries 并异步发起首次投递
 * - 任意异常仅记结构化警告日志，绝不阻断或拖慢核心认证/账户业务
 */
export async function emitAccountWebhookEvent(
  eventType: WebhookEventType,
  data: Record<string, unknown>
): Promise<void> {
  try {
    await dispatchAccountEvent(eventType, data);
  } catch (error) {
    logger.warn("portal/webhooks", "分发账户 Webhook 事件失败（已容错忽略）", {
      eventType,
      error,
    });
  }
}
