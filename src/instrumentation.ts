/**
 * Next.js 15 官方生命周期钩子入口
 * 严格使用 if (process.env.NEXT_RUNTIME === "nodejs") 块级包裹以触发 Webpack Edge 死代码消除，
 * 避免 Edge Instrumentation 编译产物误打入 Node 专属驱动（postgres / ioredis）
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerNodeInstrumentation } = await import(
      "./server/instrumentation-node"
    );
    await registerNodeInstrumentation();
  }
}
