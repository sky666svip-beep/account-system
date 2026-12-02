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

function parseExtraDomains(extraDomains?: readonly string[] | string): string[] {
  const source =
    extraDomains !== undefined
      ? extraDomains
      : typeof process !== "undefined"
        ? process.env?.EXTRA_ALLOWED_EMAIL_DOMAINS
        : undefined;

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
  return parts[1];
}

/** 校验注册邮箱是否属于主流邮箱白名单（支持通过 extraDomains 或环境变量扩展） */
export function isAllowedRegistrationEmail(
  email: string,
  extraDomains?: readonly string[] | string
): boolean {
  const domain = extractEmailDomain(email);
  if (!domain) return false;
  if (BUILTIN_DOMAIN_SET.has(domain)) return true;

  const extra = parseExtraDomains(extraDomains);
  return extra.includes(domain);
}

/** 返回面向用户的注册邮箱白名单提示文案 */
export function getAllowedEmailDomainsHint(): string {
  return "仅支持主流邮箱服务商注册（如 QQ、Foxmail、163/126、阿里云、Gmail、Outlook、iCloud、Proton 等），暂不支持临时邮箱";
}
