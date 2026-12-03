import type { NextConfig } from "next";

export interface CreateAppNextConfigOptions {
  /** 当前 Next.js 应用目录绝对路径（例如 path.dirname(fileURLToPath(import.meta.url))） */
  appDir: string;
  /** 在默认原生/WASM 依赖外追加的 serverExternalPackages（如门户追加 "nodemailer"） */
  extraServerExternalPackages?: readonly string[];
  /** 是否在生产环境输出 Strict-Transport-Security；未显式指定时按环境变量 ENABLE_HSTS 决定 */
  enableHsts?: boolean;
}

/** 向上探测含 pnpm-workspace.yaml 的 Monorepo 根目录 */
export function findWorkspaceRootSync(startDir: string): string;

/** 构建双端共享的 Next.js standalone、安全响应头与 Monorepo 配置 */
export function createAppNextConfig(
  options: CreateAppNextConfigOptions
): NextConfig;
