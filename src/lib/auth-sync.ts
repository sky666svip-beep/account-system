import { PORTAL_BRAND } from "./config/portal";

export type AuthSyncEventType = "logout";

export interface AuthSyncMessage {
  type: AuthSyncEventType;
  timestamp: number;
}

function getAuthSyncChannelName(): string {
  const slug = PORTAL_BRAND.code
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "portal"}:auth-sync`;
}

function isAuthSyncMessage(value: unknown): value is AuthSyncMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AuthSyncMessage>;
  return (
    candidate.type === "logout" && typeof candidate.timestamp === "number"
  );
}

/**
 * 跨标签页广播认证状态事件（优先使用按 PORTAL_BRAND.code 隔离的 BroadcastChannel，降级兼容 localStorage 事件）
 * SSR 安全：服务端调用自动静默跳过
 */
export function broadcastAuthEvent(type: AuthSyncEventType): void {
  if (typeof window === "undefined") return;

  const channelName = getAuthSyncChannelName();
  const payload: AuthSyncMessage = { type, timestamp: Date.now() };

  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(channelName);
      channel.postMessage(payload);
      channel.close();
      return;
    } catch {
      // 浏览器受限上下文降级至 storage 事件
    }
  }

  try {
    window.localStorage.setItem(channelName, JSON.stringify(payload));
    window.localStorage.removeItem(channelName);
  } catch {
    // 隐私模式或禁存储环境静默忽略
  }
}

/**
 * 订阅同源其他标签页发出的认证状态事件，返回取消订阅清理函数
 * SSR 安全：服务端返回空清理函数
 */
export function subscribeAuthEvents(
  listener: (event: AuthSyncMessage) => void
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const channelName = getAuthSyncChannelName();

  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(channelName);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (isAuthSyncMessage(event.data)) {
          listener(event.data);
        }
      };
      return () => {
        channel.close();
      };
    } catch {
      // 降级至 storage 监听
    }
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== channelName || !event.newValue) return;
    try {
      const parsed: unknown = JSON.parse(event.newValue);
      if (isAuthSyncMessage(parsed)) {
        listener(parsed);
      }
    } catch {
      // 忽略损坏的存储内容
    }
  };

  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener("storage", handleStorage);
  };
}
