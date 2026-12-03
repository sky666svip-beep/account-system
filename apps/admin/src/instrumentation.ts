/**
 * Next.js 15 官方生命周期钩子入口（管理后台）
 * 严格使用 NEXT_RUNTIME === "nodejs" 块级条件包裹，确保 Edge 打包阶段自动剔除 Node 专属驱动
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerAdminNodeInstrumentation } = await import(
      "./server/instrumentation-node"
    );
    await registerAdminNodeInstrumentation();
  }
}
