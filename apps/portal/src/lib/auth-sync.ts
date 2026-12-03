import {
  createAuthSyncChannel,
  type AuthSyncEventType,
  type AuthSyncMessage,
} from "@account-system/shared/utils";
import { PORTAL_BRAND } from "./config/portal";

export type { AuthSyncEventType, AuthSyncMessage };

/**
 * 结合门户品牌标识与独立语言 Cookie 名构建跨标签页认证同步频道，
 * 确保即使使用纯中文品牌名或在同域多项目并存时也零撞名
 */
const portalAuthSyncChannel = createAuthSyncChannel(
  `${PORTAL_BRAND.code}:${PORTAL_BRAND.localeCookieName}`,
  "portal"
);

/** 跨标签页广播门户认证状态事件（SSR 安全） */
export function broadcastAuthEvent(type: AuthSyncEventType): void {
  portalAuthSyncChannel.broadcast(type);
}

/** 订阅同源其他标签页发出的门户认证状态事件，返回取消订阅清理函数（SSR 安全） */
export function subscribeAuthEvents(
  listener: (event: AuthSyncMessage) => void
): () => void {
  return portalAuthSyncChannel.subscribe(listener);
}
