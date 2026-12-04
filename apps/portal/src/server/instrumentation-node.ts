import { registerNodeInstrumentation as registerSharedNodeInstrumentation } from "@account-system/shared/http";

/**
 * 门户 Node.js 服务端生命周期注册逻辑（复用共享底座通用注册器）
 */
export async function registerNodeInstrumentation(): Promise<void> {
  await registerSharedNodeInstrumentation({
    scope: "instrumentation",
    readyMessage: "账户门户服务端运行底座已就绪",
    preflight: {
      requireUserSecret: true,
      requireAdminSecret: false,
    },
  });
}
