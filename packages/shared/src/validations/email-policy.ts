/** 允许新用户注册的主流邮箱服务商白名单（严防临时/一次性邮箱滥用） */
export const ALLOWED_EMAIL_DOMAINS = [
  "qq.com",
  "vip.qq.com",
  "foxmail.com",
  "163.com",
  "126.com",
  "yeah.net",
  "sina.com",
  "sina.cn",
  "sohu.com",
  "aliyun.com",
  "139.com",
  "189.cn",
  "wo.cn",
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "yahoo.com",
  "proton.me",
  "protonmail.com",
  "zoho.com",
] as const;

const BUILTIN_DOMAIN_SET = new Set<string>(ALLOWED_EMAIL_DOMAINS);

function parseDomainList(
  source: readonly string[] | string | undefined
): string[] {
  if (!source) return [];
  const items = typeof source === "string" ? source.split(",") : source;
  return items
    .map((item) => item.trim().toLowerCase().replace(/^@+/, ""))
    .filter(Boolean);
}

function extractEmailDomain(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  const parts = normalized.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  const domain = parts[1];
  if (
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".")
  ) {
    return null;
  }
  return domain;
}

/**
 * 校验注册邮箱是否符合域名白名单策略：
 * - 支持传入 extraDomains 或通过 EXTRA_ALLOWED_EMAIL_DOMAINS="*" 一键放行任意合规域名（B2B / 内部项目友好）
 * - 浏览器端未显式传入 extraDomains 且未配置 NEXT_PUBLIC_EXTRA_ALLOWED_EMAIL_DOMAINS 时，
 *   跳过前端拦截并交由服务端以运行时 EXTRA_ALLOWED_EMAIL_DOMAINS 统一裁决，避免误拦企业域名
 */
export function isAllowedRegistrationEmail(
  email: string,
  extraDomains?: readonly string[] | string
): boolean {
  const domain = extractEmailDomain(email);
  if (!domain) return false;

  const isBrowser = typeof window !== "undefined";
  const publicExtra =
    typeof process !== "undefined"
      ? process.env.NEXT_PUBLIC_EXTRA_ALLOWED_EMAIL_DOMAINS?.trim()
      : undefined;

  if (isBrowser && extraDomains === undefined && !publicExtra) {
    return true;
  }

  if (BUILTIN_DOMAIN_SET.has(domain)) return true;

  const source =
    extraDomains !== undefined
      ? extraDomains
      : isBrowser
        ? publicExtra
        : typeof process !== "undefined"
          ? (process.env.EXTRA_ALLOWED_EMAIL_DOMAINS ?? publicExtra)
          : undefined;

  const extra = parseDomainList(source);
  if (extra.includes("*")) {
    return true;
  }

  return extra.includes(domain);
}

/** 返回面向用户的注册邮箱白名单提示文案 */
export function getAllowedEmailDomainsHint(): string {
  return "仅支持主流邮箱服务商注册（如 QQ、Foxmail、163/126、阿里云、Gmail、Outlook、iCloud、Proton 等），暂不支持临时邮箱";
}
