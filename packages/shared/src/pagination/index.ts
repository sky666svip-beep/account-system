import { z } from "zod";

/** 游标分页协议版本号 */
export const KEYSET_CURSOR_VERSION = 1 as const;
/** 游标最大允许字符长度（防范超长恶意输入） */
export const MAX_KEYSET_CURSOR_LENGTH = 512;

export type KeysetSortOrder = "asc" | "desc";
export type KeysetCursorValue = string | number | null;

/** 解码并校验后的 Keyset 游标载荷 */
export interface KeysetCursorPayload {
  v: typeof KEYSET_CURSOR_VERSION;
  sortBy: string;
  sortOrder: KeysetSortOrder;
  value: KeysetCursorValue;
  id: string;
}

/** 编码游标入参（支持直接传入 Date 自动序列化为 ISO-8601 字符串） */
export interface EncodeKeysetCursorInput {
  sortBy: string;
  sortOrder: KeysetSortOrder;
  value: KeysetCursorValue | Date;
  id: string;
}

/** 解码游标时的排序上下文约束 */
export interface DecodeKeysetCursorExpectation {
  sortBy: string;
  sortOrder: KeysetSortOrder;
}

/** 游标解码结果（显式返回 INVALID_CURSOR 便于 API 层统一抛 400） */
export type DecodeKeysetCursorResult =
  | { ok: true; cursor: KeysetCursorPayload }
  | { ok: false; code: "INVALID_CURSOR"; reason: string };

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

const keysetCursorPayloadSchema = z
  .object({
    v: z.literal(KEYSET_CURSOR_VERSION),
    sortBy: z.string().trim().min(1).max(64),
    sortOrder: z.enum(["asc", "desc"]),
    value: z.union([z.string().max(256), z.number().finite(), z.null()]),
    id: z.string().uuid(),
  })
  .strict();

function encodeBase64Url(input: string): string {
  const bytes = textEncoder.encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeBase64Url(encoded: string): string | null {
  if (!encoded || !BASE64URL_PATTERN.test(encoded)) {
    return null;
  }
  const remainder = encoded.length % 4;
  if (remainder === 1) {
    return null;
  }
  const padded =
    remainder === 0 ? encoded : encoded + "=".repeat(4 - remainder);
  const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");

  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return textDecoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 编码 URL-safe Base64url Keyset 游标（纯 Edge/Browser 安全，零 Node 依赖）
 * 严格校验协议版本 v=1、UUID 主键与排序字段值
 */
export function encodeKeysetCursor(input: EncodeKeysetCursorInput): string {
  const normalizedValue: KeysetCursorValue =
    input.value instanceof Date ? input.value.toISOString() : input.value;

  const validated = keysetCursorPayloadSchema.parse({
    v: KEYSET_CURSOR_VERSION,
    sortBy: input.sortBy,
    sortOrder: input.sortOrder,
    value: normalizedValue,
    id: input.id,
  });

  return encodeBase64Url(JSON.stringify(validated));
}

/**
 * 解码并严格校验 Keyset 游标（校验 Base64url、UTF-8、Zod 结构与排序上下文一致性）
 * 非法、被篡改或不匹配当前 sortBy/sortOrder 时返回 { ok: false, code: "INVALID_CURSOR" }
 */
export function decodeKeysetCursor(
  raw: string | null | undefined,
  expected: DecodeKeysetCursorExpectation
): DecodeKeysetCursorResult {
  if (typeof raw !== "string") {
    return { ok: false, code: "INVALID_CURSOR", reason: "游标参数缺失或类型无效" };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_KEYSET_CURSOR_LENGTH) {
    return { ok: false, code: "INVALID_CURSOR", reason: "游标长度不合法" };
  }

  const decodedJson = decodeBase64Url(trimmed);
  if (decodedJson === null) {
    return { ok: false, code: "INVALID_CURSOR", reason: "游标编码格式无效" };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(decodedJson);
  } catch {
    return { ok: false, code: "INVALID_CURSOR", reason: "游标载荷不是合法 JSON" };
  }

  const parsed = keysetCursorPayloadSchema.safeParse(parsedRaw);
  if (!parsed.success) {
    return { ok: false, code: "INVALID_CURSOR", reason: "游标结构校验失败" };
  }

  if (
    parsed.data.sortBy !== expected.sortBy ||
    parsed.data.sortOrder !== expected.sortOrder
  ) {
    return {
      ok: false,
      code: "INVALID_CURSOR",
      reason: "游标与当前排序条件不匹配",
    };
  }

  return { ok: true, cursor: parsed.data };
}
