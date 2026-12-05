import { cpSync, existsSync } from "node:fs";
import path from "node:path";
import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";
import { config as loadEnv } from "dotenv";

// 在加载本地 .env.local / .env 前记录外部是否显式传入了非对称私钥与对称密钥
const hasExternalJwtPrivateKey = Boolean(process.env.JWT_PRIVATE_KEY?.trim());
const hasExternalJwtSecret = Boolean(process.env.JWT_SECRET?.trim());

// 优先保留外部显式注入的环境变量，仅回退补齐本地 .env.local / .env（不覆盖已有键值）
const workspaceRoot = process.cwd();
const envLocalPath = path.join(workspaceRoot, ".env.local");
const envDefaultPath = path.join(workspaceRoot, ".env");
if (existsSync(envLocalPath)) {
  loadEnv({ path: envLocalPath, override: false });
}
if (existsSync(envDefaultPath)) {
  loadEnv({ path: envDefaultPath, override: false });
}

// 外部启用纯非对称模式（已传 JWT_PRIVATE_KEY 且未显式传 JWT_SECRET）时，阻断 .env.local/.env 回退注入 JWT_SECRET
const isPureExternalAsymmetricPortalMode =
  hasExternalJwtPrivateKey && !hasExternalJwtSecret;
if (isPureExternalAsymmetricPortalMode) {
  process.env.JWT_SECRET = "";
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  const value = raw?.trim();
  return (value || fallback).replace(/\/+$/, "");
}

function resolvePortFromUrl(rawUrl: string, fallbackPort: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.port) {
      return parsed.port;
    }
    return parsed.protocol === "https:" ? "443" : "80";
  } catch {
    return fallbackPort;
  }
}

function isTruthyFlag(raw: string | undefined): boolean {
  const normalized = raw?.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

const portalUrl = normalizeBaseUrl(
  process.env.E2E_PORTAL_URL,
  "http://127.0.0.1:3000"
);
const adminUrl = normalizeBaseUrl(
  process.env.E2E_ADMIN_URL,
  "http://127.0.0.1:3001"
);
const portalPort = resolvePortFromUrl(portalUrl, "3000");
const adminPort = resolvePortFromUrl(adminUrl, "3001");

const skipWebServer = isTruthyFlag(process.env.E2E_SKIP_WEBSERVER);
const useStandalone = isTruthyFlag(process.env.E2E_USE_STANDALONE);
const serverMode = process.env.E2E_SERVER_MODE?.trim().toLowerCase() || "";

function buildServerEnv(
  appName: "portal" | "admin",
  port: string,
  isProductionServer: boolean
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  // 完整透传外部注入的非对称/轮换可选变量（严禁用硬编码默认值覆盖）；纯非对称模式不给 portal 注入回退 JWT_SECRET
  if (appName === "portal" && isPureExternalAsymmetricPortalMode) {
    env.JWT_SECRET = "";
  }
  env.PORT = port;
  // 必须使用 0.0.0.0（与生产 Dockerfile 一致），避免 Next.js 15 Standalone 将 127.0.0.1 归一化为 localhost 导致跨 Host 302 触发严格 CSP 拦截
  env.HOSTNAME = "0.0.0.0";
  if (isProductionServer) {
    env.NODE_ENV = "production";
  }
  return env;
}

function syncStandaloneStaticAssets(appName: "portal" | "admin"): void {
  const appRoot = path.join(workspaceRoot, "apps", appName);
  const standaloneAppRoot = path.join(
    appRoot,
    ".next",
    "standalone",
    "apps",
    appName
  );
  const srcStatic = path.join(appRoot, ".next", "static");
  const destStatic = path.join(standaloneAppRoot, ".next", "static");
  if (existsSync(srcStatic)) {
    cpSync(srcStatic, destStatic, { recursive: true, force: true });
  }

  const srcPublic = path.join(appRoot, "public");
  const destPublic = path.join(standaloneAppRoot, "public");
  if (existsSync(srcPublic)) {
    cpSync(srcPublic, destPublic, { recursive: true, force: true });
  }
}

function buildWebServers(): PlaywrightTestConfig["webServer"] {
  if (skipWebServer) {
    return undefined;
  }

  const portalStandaloneEntry = path.join(
    workspaceRoot,
    "apps",
    "portal",
    ".next",
    "standalone",
    "apps",
    "portal",
    "server.js"
  );
  const adminStandaloneEntry = path.join(
    workspaceRoot,
    "apps",
    "admin",
    ".next",
    "standalone",
    "apps",
    "admin",
    "server.js"
  );

  const canUseStandalone =
    useStandalone &&
    existsSync(portalStandaloneEntry) &&
    existsSync(adminStandaloneEntry);

  if (canUseStandalone) {
    // 自动将 .next/static 与可选 public 同步至 standalone 运行目录，确保本地 E2E_USE_STANDALONE=1 开箱即用
    syncStandaloneStaticAssets("portal");
    syncStandaloneStaticAssets("admin");
  }

  const portalCommand = canUseStandalone
    ? `node "${portalStandaloneEntry}"`
    : serverMode === "start"
      ? "pnpm --filter @account-system/portal start"
      : "pnpm dev:portal";

  const adminCommand = canUseStandalone
    ? `node "${adminStandaloneEntry}"`
    : serverMode === "start"
      ? "pnpm --filter @account-system/admin start"
      : "pnpm dev:admin";

  const reuseExistingServer = !process.env.CI;

  const isProductionServer = canUseStandalone || serverMode === "start";

  return [
    {
      command: portalCommand,
      url: `${portalUrl}/api/ready`,
      reuseExistingServer,
      timeout: 120_000,
      stdout: "pipe",
      stderr: "pipe",
      env: buildServerEnv("portal", portalPort, isProductionServer),
    },
    {
      command: adminCommand,
      url: `${adminUrl}/api/ready`,
      reuseExistingServer,
      timeout: 120_000,
      stdout: "pipe",
      stderr: "pipe",
      env: buildServerEnv("admin", adminPort, isProductionServer),
    },
  ];
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  outputDir: "test-results",
  reporter: [
    ["list"],
    ["html", { outputFolder: "playwright-report", open: "never" }],
  ],
  use: {
    baseURL: portalUrl,
    viewport: { width: 1280, height: 800 },
    locale: "zh-CN",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  webServer: buildWebServers(),
});
