import { buildCacheKey } from "../cache/keys";
import { cacheClient } from "../cache/redis";
import type { WebhookReplayStore } from "./crypto";

/**
 * 基于共享缓存层（Redis SET NX EX / 内存双桶 LRU）构建 Webhook 防重放去重存储：
 * - 对同一 X-Webhook-Id 在 TTL 窗口内仅允许首次消费成功，后续重复投递返回 false
 */
export function createCacheWebhookReplayStore(
  namespace = "webhook-replay"
): WebhookReplayStore {
  const safeNamespace = namespace.trim() || "webhook-replay";
  return {
    async claim(deliveryId: string, ttlSeconds: number): Promise<boolean> {
      const normalizedId = deliveryId.trim();
      if (!normalizedId) {
        return false;
      }
      return cacheClient.setNx(
        buildCacheKey("wh", safeNamespace, normalizedId),
        "1",
        Math.max(1, Math.floor(ttlSeconds))
      );
    },
  };
}
