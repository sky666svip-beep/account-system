import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getServerEnv } from "../config/env";
import { DomainServiceError } from "../http/api-boundary";

const MAX_WEBHOOK_URL_LENGTH = 512;
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
]);
const BLOCKED_HOSTNAME_SUFFIXES = [".localhost", ".local", ".internal"];

export interface ResolvedAddressEntry {
  address: string;
  family: number;
}

export interface AssertSafeWebhookUrlOptions {
  /** 是否显式放行 HTTP 与内网私有地址（默认取 WEBHOOK_ALLOW_PRIVATE_URLS，默认 false） */
  allowPrivate?: boolean;
  /** 可选自定义 DNS 解析函数（主要用于确定性单元测试，默认使用 dns.lookup(..., { all: true })） */
  lookup?: (hostname: string) => Promise<ResolvedAddressEntry[]>;
}

export interface SafeWebhookUrlResult {
  url: URL;
  resolvedAddresses: string[];
}

/** Webhook URL 未通过 SSRF 安全校验时抛出的领域异常（自动映射为 400 WEBHOOK_URL_FORBIDDEN） */
export class WebhookSsrfError extends DomainServiceError {
  constructor(message: string) {
    super(400, "WEBHOOK_URL_FORBIDDEN", message);
    this.name = "WebhookSsrfError";
  }
}

function parseIpv4Bytes(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const num = Number.parseInt(part, 10);
    if (num < 0 || num > 255) {
      return null;
    }
    octets.push(num);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function isPrivateOrReservedIpv4Bytes(
  octets: readonly [number, number, number, number]
): boolean {
  const [a, b, c] = octets;

  // 0.0.0.0/8 本网段与未指定地址
  if (a === 0) return true;
  // 10.0.0.0/8 RFC 1918 内网
  if (a === 10) return true;
  // 100.64.0.0/10 运营商级 NAT（RFC 6598）
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 本机回环
  if (a === 127) return true;
  // 169.254.0.0/16 链路本地与云厂商实例元数据（169.254.169.254）
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 RFC 1918 内网
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 IETF 协议保留
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.168.0.0/16 RFC 1918 内网
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 基准测试保留网段
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 TEST-NET-2
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 TEST-NET-3
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 组播与 240.0.0.0/4 保留/广播地址
  if (a >= 224) return true;

  return false;
}

function parseIpv6Bytes(rawIp: string): Uint8Array | null {
  let normalized = rawIp.toLowerCase();

  // 将末尾混合 IPv4 点分格式（如 ::ffff:127.0.0.1）转换为 2 组 16-bit 十六进制段
  if (normalized.includes(".")) {
    const lastColon = normalized.lastIndexOf(":");
    if (lastColon < 0) {
      return null;
    }
    const ipv4Tail = parseIpv4Bytes(normalized.slice(lastColon + 1));
    if (!ipv4Tail) {
      return null;
    }
    const hi = ((ipv4Tail[0] << 8) | ipv4Tail[1]).toString(16);
    const lo = ((ipv4Tail[2] << 8) | ipv4Tail[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const leftGroups =
    doubleColonParts[0] === "" ? [] : doubleColonParts[0].split(":");
  const rightGroups =
    doubleColonParts.length === 2 && doubleColonParts[1] !== ""
      ? doubleColonParts[1].split(":")
      : [];

  let groups: string[];
  if (doubleColonParts.length === 1) {
    if (leftGroups.length !== 8) {
      return null;
    }
    groups = leftGroups;
  } else {
    const missing = 8 - (leftGroups.length + rightGroups.length);
    if (missing < 1) {
      return null;
    }
    groups = [...leftGroups, ...Array<string>(missing).fill("0"), ...rightGroups];
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    const group = groups[i];
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return null;
    }
    const value = Number.parseInt(group, 16);
    bytes[i * 2] = (value >> 8) & 0xff;
    bytes[i * 2 + 1] = value & 0xff;
  }
  return bytes;
}

function isZeroSlice(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (bytes[i] !== 0) {
      return false;
    }
  }
  return true;
}

function isPrivateOrReservedIpv6Bytes(bytes: Uint8Array): boolean {
  // ::/128 未指定地址
  if (isZeroSlice(bytes, 0, 16)) {
    return true;
  }
  // ::1/128 IPv6 本机回环
  if (isZeroSlice(bytes, 0, 15) && bytes[15] === 1) {
    return true;
  }
  // ::ffff:0:0/96 IPv4 映射 IPv6 地址（含 ::ffff:127.0.0.1 与规范化十六进制 ::ffff:7f00:1）
  if (isZeroSlice(bytes, 0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isPrivateOrReservedIpv4Bytes([
      bytes[12],
      bytes[13],
      bytes[14],
      bytes[15],
    ]);
  }
  // ::/96 已废弃的 IPv4 兼容地址
  if (isZeroSlice(bytes, 0, 12)) {
    return true;
  }
  // 64:ff9b::/96 与 64:ff9b:1::/48 NAT64 映射前缀
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    if (isZeroSlice(bytes, 4, 12)) {
      return isPrivateOrReservedIpv4Bytes([
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15],
      ]);
    }
    if (bytes[4] === 0x00 && bytes[5] === 0x01) {
      return true;
    }
  }
  // 100::/64 丢弃前缀
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && isZeroSlice(bytes, 2, 8)) {
    return true;
  }
  // 2001:db8::/32 文档示例网段与 2001::/32 Teredo 隧道
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    if (bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
    if (bytes[2] === 0x00 && bytes[3] === 0x00) return true;
  }
  // 2002::/16 6to4 嵌套 IPv4 检查
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return isPrivateOrReservedIpv4Bytes([
      bytes[2],
      bytes[3],
      bytes[4],
      bytes[5],
    ]);
  }
  // fc00::/7 唯一本地地址（ULA）
  if ((bytes[0] & 0xfe) === 0xfc) {
    return true;
  }
  // fe80::/10 链路本地地址与 fec0::/10 站点本地地址
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) {
    return true;
  }
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) {
    return true;
  }
  // ff00::/8 组播地址
  if (bytes[0] === 0xff) {
    return true;
  }

  return false;
}

/**
 * 判断给定 IP（IPv4 或 IPv6，含 ::ffff: 映射地址）是否属于私有、回环、链路本地、元数据或保留地址
 * 非法 IP 一律 fail-closed 返回 true
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const stripped = rawIp
    .trim()
    .replace(/^\[|\]$/g, "")
    .split("%")[0]
    .trim();

  if (!stripped) {
    return true;
  }

  const ipVersion = isIP(stripped);
  if (ipVersion === 4) {
    const octets = parseIpv4Bytes(stripped);
    return octets ? isPrivateOrReservedIpv4Bytes(octets) : true;
  }
  if (ipVersion === 6) {
    const bytes = parseIpv6Bytes(stripped);
    return bytes ? isPrivateOrReservedIpv6Bytes(bytes) : true;
  }
  return true;
}

function isBlockedLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (!normalized || BLOCKED_HOSTNAMES.has(normalized)) {
    return true;
  }
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) =>
    normalized.endsWith(suffix)
  );
}

/**
 * Webhook 目标 URL SSRF 安全断言：
 * - 默认强制 https: 协议；仅显式 allowPrivate 或 WEBHOOK_ALLOW_PRIVATE_URLS=true 放行 http: 与私有地址
 * - 禁止携带内嵌认证凭据（username/password）
 * - 通过 dns.lookup(hostname, { all: true }) 校验全部解析 IP，拦截回环/私网/链路本地/云元数据/::ffff: 映射地址
 */
export async function assertSafeWebhookUrl(
  rawUrl: string,
  options?: AssertSafeWebhookUrlOptions
): Promise<SafeWebhookUrlResult> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_WEBHOOK_URL_LENGTH) {
    throw new WebhookSsrfError("Webhook 目标地址为空或超过 512 字符限制");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WebhookSsrfError("Webhook 目标地址格式无效");
  }

  if (parsed.username || parsed.password) {
    throw new WebhookSsrfError("Webhook 目标地址不允许包含内嵌认证凭据");
  }

  const allowPrivate =
    options?.allowPrivate ?? getServerEnv().WEBHOOK_ALLOW_PRIVATE_URLS;

  if (allowPrivate) {
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new WebhookSsrfError("Webhook 目标地址仅支持 https:// 或 http:// 协议");
    }
    return { url: parsed, resolvedAddresses: [] };
  }

  if (parsed.protocol !== "https:") {
    throw new WebhookSsrfError("生产策略强制 Webhook 目标地址使用 https:// 协议");
  }

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, "").trim();
  if (!bareHost) {
    throw new WebhookSsrfError("Webhook 目标主机名无效");
  }

  if (isBlockedLocalHostname(bareHost)) {
    throw new WebhookSsrfError("禁止将 Webhook 指向本机或内网保留域名");
  }

  if (isIP(bareHost) !== 0) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new WebhookSsrfError("禁止将 Webhook 指向私有、回环或保留 IP 地址");
    }
    return { url: parsed, resolvedAddresses: [bareHost] };
  }

  const lookupImpl =
    options?.lookup ??
    (async (hostname: string) =>
      dnsLookup(hostname, { all: true, verbatim: true }));

  let records: ResolvedAddressEntry[];
  try {
    records = await lookupImpl(bareHost);
  } catch {
    throw new WebhookSsrfError("Webhook 目标域名 DNS 解析失败");
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new WebhookSsrfError("Webhook 目标域名未解析出有效 IP 地址");
  }

  const resolvedAddresses: string[] = [];
  for (const record of records) {
    const addr = record.address?.trim();
    if (!addr || isPrivateOrReservedIp(addr)) {
      throw new WebhookSsrfError(
        "Webhook 目标域名解析到私有、回环或云元数据保留 IP，已触发 SSRF 防护拦截"
      );
    }
    resolvedAddresses.push(addr);
  }

  return { url: parsed, resolvedAddresses };
}
