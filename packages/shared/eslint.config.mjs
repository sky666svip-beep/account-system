import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

/** 共享包轻量化 ESLint 平面配置（复用工作区 next/core-web-vitals 与 next/typescript 规则基线） */
const eslintConfig = [
  {
    ignores: ["node_modules/**", "dist/**", "build/**"],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // 共享库本身不含 Next.js pages/ 目录，关闭页面路由检查避免无意义告警
      "@next/next/no-html-link-for-pages": "off",
      // 禁止共享层反向依赖门户或管理后台应用
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@account-system/portal",
                "@account-system/portal/*",
                "@account-system/admin",
                "@account-system/admin/*",
                "**/apps/**",
              ],
              message:
                "禁止 @account-system/shared 反向依赖 apps/* 上层应用代码",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["**/*.cjs"],
    rules: {
      // Next.js 15 SWC CJS 配置工厂必须使用原生 CommonJS require
      "@typescript-eslint/no-require-imports": "off",
    },
  },
];

export default eslintConfig;
