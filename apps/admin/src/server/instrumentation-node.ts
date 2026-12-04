import { registerNodeInstrumentation } from "@account-system/shared/http";

/**
 * 管理后台 Node.js 服务端生命周期注册逻辑（复用共享底座通用注册器）
 */
export async function registerAdminNodeInstrumentation(): Promise<void> {
  await registerNodeInstrumentation({
    scope: "admin/instrumentation",
    readyMessage: "管理后台服务端运行底座已就绪",
    preflight: {
      requireUserSecret: false,
      requireAdminSecret: true,
    },
  });
}
