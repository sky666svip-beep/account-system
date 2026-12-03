import {
  createAuthSyncChannel,
  type AuthSyncEventType,
  type AuthSyncMessage,
} from "@account-system/shared/utils";
import { ADMIN_BRAND } from "./config/admin";

export type AdminAuthSyncEventType = AuthSyncEventType;
export type AdminAuthSyncMessage = AuthSyncMessage;

/**
 * 结合后台品牌标识与独立语言 Cookie 名构建跨标签页认证同步频道，
 * 确保即使使用纯中文品牌名或在同域多项目并存时也零撞名
 */
const adminAuthSyncChannel = createAuthSyncChannel(
  `${ADMIN_BRAND.code}:${ADMIN_BRAND.localeCookieName}`,
  "admin-console"
);

/** 跨标签页广播后台认证状态事件（SSR 安全） */
export function broadcastAdminAuthEvent(type: AdminAuthSyncEventType): void {
  adminAuthSyncChannel.broadcast(type);
}

/** 订阅同源其他标签页发出的后台退出登录事件，返回清理函数（SSR 安全） */
export function subscribeAdminAuthEvents(
  listener: (event: AdminAuthSyncMessage) => void
): () => void {
  return adminAuthSyncChannel.subscribe(listener);
}
