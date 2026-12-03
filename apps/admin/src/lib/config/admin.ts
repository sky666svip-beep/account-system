/** 管理后台多项目白标品牌配置接口（支持中英文双语与独立语言 Cookie 隔离） */
export interface AdminBrandConfig {
  /** 后台中文品牌名称 */
  readonly name: string;
  /** 后台英文品牌名称 */
  readonly nameEn: string;
  /** 后台等宽工作区微标（用于与 C 端门户窗口做显著区分） */
  readonly code: string;
  /** 中文副标题与页面描述 */
  readonly tagline: string;
  /** 英文副标题与页面描述 */
  readonly taglineEn: string;
  /** 后台独立的语言偏好 Cookie 名称（与门户隔离） */
  readonly localeCookieName: string;
  /** 是否在登录页展示开发演示账号一键填入栏（仅读 NEXT_PUBLIC_ 防 SSR/CSR 水合失配） */
  readonly demoMode: boolean;
  /** 可选演示管理员邮箱（通过 NEXT_PUBLIC_ADMIN_DEMO_EMAIL 注入；仅非生产态开启演示时回退本地默认） */
  readonly demoEmail?: string;
  /** 可选演示管理员密码（通过 NEXT_PUBLIC_ADMIN_DEMO_PASSWORD 注入；仅非生产态开启演示时回退本地默认） */
  readonly demoPassword?: string;
}

const isAdminDemoMode =
  (process.env.NEXT_PUBLIC_ADMIN_DEMO_MODE ?? "false")
    .trim()
    .toLowerCase() === "true";

const isLocalDev = process.env.NODE_ENV !== "production";

const configuredDemoEmail =
  process.env.NEXT_PUBLIC_ADMIN_DEMO_EMAIL?.trim() || undefined;
const configuredDemoPassword =
  process.env.NEXT_PUBLIC_ADMIN_DEMO_PASSWORD?.trim() || undefined;

/**
 * 后台白标配置（同时兼容服务端组件与客户端组件）
 * 下游项目复用时仅需设置 NEXT_PUBLIC_ADMIN_* 环境变量即可零改代码换牌
 */
export const ADMIN_BRAND: AdminBrandConfig = {
  name: process.env.NEXT_PUBLIC_ADMIN_NAME?.trim() || "账户管理后台",
  nameEn: process.env.NEXT_PUBLIC_ADMIN_NAME_EN?.trim() || "Account Admin",
  code: process.env.NEXT_PUBLIC_ADMIN_CODE?.trim() || "ADMIN CONSOLE",
  tagline:
    process.env.NEXT_PUBLIC_ADMIN_TAGLINE?.trim() ||
    "企业级账户基础设施运营监控与安全治理控制台",
  taglineEn:
    process.env.NEXT_PUBLIC_ADMIN_TAGLINE_EN?.trim() ||
    "Enterprise account operations, RBAC governance & security audit console",
  localeCookieName:
    process.env.NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME?.trim() || "admin_locale",
  demoMode: isAdminDemoMode,
  demoEmail:
    configuredDemoEmail ??
    (isAdminDemoMode && isLocalDev ? "admin@example.com" : undefined),
  demoPassword:
    configuredDemoPassword ??
    (isAdminDemoMode && isLocalDev ? "AdminPass123!" : undefined),
} as const;

/** 后台允许回跳的禁止前缀，防范开放重定向与登录页死循环 */
export const ADMIN_DISALLOWED_REDIRECT_PREFIXES = ["/login", "/api"] as const;
