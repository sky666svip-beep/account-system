import { existsSync } from "node:fs";
import path from "node:path";

/**
 * 向上查找含 pnpm-workspace.yaml 的 Monorepo 根目录
 * 若未找到则安全回退为起始目录，保证在子应用目录执行脚本时路径始终唯一
 */
export function findWorkspaceRoot(startDir = process.cwd()): string {
  let current = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(startDir);
    }
    current = parent;
  }
}
