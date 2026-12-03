/** 多项目可复用白标品牌配置接口（支持中英文双语与自定义语言 Cookie 名） */
export interface PortalBrandConfig {
  /** 应用中文/默认品牌名称（用于导航、标题、中文邮件发件人） */
  readonly name: string;
  /** 应用英文品牌名称（用于英文界面与英文邮件发件人） */
  readonly nameEn: string;
  /** 品牌英文/等宽工作区标识码 */
  readonly code: string;
  /** 中文品牌副标题与 SEO 描述 */
  readonly tagline: string;
  /** 英文品牌副标题与 SEO 描述 */
  readonly taglineEn: string;
  /** 客户端与服务端共享的语言偏好 Cookie 名称 */
  readonly localeCookieName: string;
  /** 是否开启演示账号一键填入模式（仅读 NEXT_PUBLIC_ 防 SSR/CSR 水合失配） */
  readonly demoMode: boolean;
  /** 可选演示账号邮箱（通过 NEXT_PUBLIC_DEMO_EMAIL 注入；仅非生产态开启演示时回退本地默认） */
  readonly demoEmail?: string;
  /** 可选演示账号密码（通过 NEXT_PUBLIC_DEMO_PASSWORD 注入；仅非生产态开启演示时回退本地默认） */
  readonly demoPassword?: string;
}

const isPortalDemoMode =
  (process.env.NEXT_PUBLIC_APP_DEMO_MODE ?? "false")
    .trim()
    .toLowerCase() === "true";

const isLocalDev = process.env.NODE_ENV !== "production";

const configuredDemoEmail =
  process.env.NEXT_PUBLIC_DEMO_EMAIL?.trim() || undefined;
const configuredDemoPassword =
  process.env.NEXT_PUBLIC_DEMO_PASSWORD?.trim() || undefined;

/**
 * 统一白标配置（同时兼容服务端与浏览器客户端组件）
 * 下游项目复用时仅需设置 NEXT_PUBLIC_APP_* 与 NEXT_PUBLIC_LOCALE_COOKIE_NAME 即可零改代码换牌与隔离
 */
export const PORTAL_BRAND: PortalBrandConfig = {
  name: process.env.NEXT_PUBLIC_APP_NAME?.trim() || "账户门户",
  nameEn: process.env.NEXT_PUBLIC_APP_NAME_EN?.trim() || "Account Portal",
  code: process.env.NEXT_PUBLIC_APP_CODE?.trim() || "ACCOUNT PORTAL",
  tagline:
    process.env.NEXT_PUBLIC_APP_TAGLINE?.trim() ||
    "高并发企业级账户基础设施与个人工作空间",
  taglineEn:
    process.env.NEXT_PUBLIC_APP_TAGLINE_EN?.trim() ||
    "High-concurrency enterprise account foundation & personal workspace",
  localeCookieName:
    process.env.NEXT_PUBLIC_LOCALE_COOKIE_NAME?.trim() || "portal_locale",
  demoMode: isPortalDemoMode,
  demoEmail:
    configuredDemoEmail ??
    (isPortalDemoMode && isLocalDev ? "demo@example.com" : undefined),
  demoPassword:
    configuredDemoPassword ??
    (isPortalDemoMode && isLocalDev ? "DemoPass123!" : undefined),
} as const;
