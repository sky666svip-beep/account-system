"use strict";

const { existsSync } = require("node:fs");
const path = require("node:path");
const { config: loadEnv } = require("dotenv");

const DEFAULT_SERVER_EXTERNAL_PACKAGES = [
  "@node-rs/argon2",
  "@electric-sql/pglite",
  "prom-client",
];

/**
 * 向上查找含 pnpm-workspace.yaml 的 Monorepo 根目录
 * @param {string} startDir
 * @returns {string}
 */
function findWorkspaceRootSync(startDir) {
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

function isFalsyEnv(rawValue) {
  if (typeof rawValue !== "string") {
    return false;
  }
  const normalized = rawValue.trim().toLowerCase();
  return normalized === "false" || normalized === "0" || normalized === "no";
}

function loadCascadingEnvFiles(appDir, workspaceRoot) {
  const candidates = [
    path.join(appDir, ".env.local"),
    path.join(workspaceRoot, ".env.local"),
    path.join(appDir, ".env"),
    path.join(workspaceRoot, ".env"),
  ];
  const visited = new Set();

  for (const envPath of candidates) {
    const resolved = path.resolve(envPath);
    if (visited.has(resolved)) {
      continue;
    }
    visited.add(resolved);
    if (existsSync(resolved)) {
      loadEnv({ path: resolved });
    }
  }
}

/**
 * 构建双端零漂移 Next.js 安全与 Monorepo 配置（纯 CommonJS，100% 兼容 Next.js 15 SWC CJS transpiler）
 * @param {{ appDir: string; extraServerExternalPackages?: readonly string[]; enableHsts?: boolean }} options
 */
function createAppNextConfig(options) {
  if (!options || typeof options.appDir !== "string" || !options.appDir.trim()) {
    throw new Error("createAppNextConfig 必须提供有效的 appDir 路径");
  }

  const resolvedAppDir = path.resolve(options.appDir);
  const workspaceRoot = findWorkspaceRootSync(resolvedAppDir);

  loadCascadingEnvFiles(resolvedAppDir, workspaceRoot);

  const isProd = process.env.NODE_ENV === "production";
  // 生产环境默认下发 HSTS（RFC 6797 下纯 HTTP 本地/CI 自动忽略），允许显式设置 ENABLE_HSTS="false" 关闭
  const shouldEnableHsts =
    typeof options.enableHsts === "boolean"
      ? isProd && options.enableHsts
      : isProd && !isFalsyEnv(process.env.ENABLE_HSTS);

  const contentSecurityPolicy = [
    "default-src 'self'",
    isProd
      ? "script-src 'self' 'unsafe-inline'"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

  const securityHeaders = [
    { key: "Content-Security-Policy", value: contentSecurityPolicy },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=()",
    },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
  ];

  if (shouldEnableHsts) {
    securityHeaders.push({
      key: "Strict-Transport-Security",
      value: "max-age=31536000; includeSubDomains",
    });
  }

  const serverExternalPackages = Array.from(
    new Set([
      ...DEFAULT_SERVER_EXTERNAL_PACKAGES,
      ...(Array.isArray(options.extraServerExternalPackages)
        ? options.extraServerExternalPackages
        : []),
    ])
  );

  return {
    output: "standalone",
    outputFileTracingRoot: workspaceRoot,
    transpilePackages: ["@account-system/shared"],
    serverExternalPackages,
    poweredByHeader: false,
    async headers() {
      return [
        {
          source: "/:path*",
          headers: securityHeaders,
        },
      ];
    },
  };
}

module.exports = {
  createAppNextConfig,
  findWorkspaceRootSync,
};
