import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  isWeakOrPlaceholderSecret,
  parseSecretList,
} from "../auth/jwt";

/** Webhook 密钥固定前缀 */
export const WEBHOOK_SECRET_PREFIX = "whsec_";
/** Webhook 签名防重放默认时间窗（秒） */
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300;

const AES_GCM_VERSION = "v1";
const AES_GCM_IV_BYTES = 12;
const AES_GCM_AUTH_TAG_BYTES = 16;
const WEBHOOK_KEY_DERIVATION_CONTEXT = "account-system:webhook-aes-gcm:v1";
const DEV_FALLBACK_WEBHOOK_KEY =
  "dev-fallback-webhook-aes-gcm-secret-key-32-bytes";
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;

export interface GeneratedWebhookSecret {
  secret: string;
  secretPrefix: string;
}

/** Webhook 密文解密结果元数据（用于判断是否命中历史旧密钥并驱动离线重加密） */
export interface DecryptWebhookSecretResult {
  plaintext: string;
  usedPreviousKey: boolean;
  keyIndex: number;
}

export interface VerifyWebhookSignatureParams {
  rawBody: string;
  signatureHeader: string;
  secret: string;
  /** 允许的最大时间戳偏差（秒，默认 300） */
  toleranceSeconds?: number;
  /** 可选当前 Unix 秒级时间戳（主要用于确定性单元测试） */
  nowSeconds?: number;
}

export type VerifyWebhookSignatureResult =
  | { valid: true; timestamp: number }
  | { valid: false; reason: string };

/** 下游消费端 Webhook X-Webhook-Id 防重放去重存储抽象 */
export interface WebhookReplayStore {
  /** 原子占位指定投递 ID；首次占位成功返回 true，窗口内重复投递返回 false */
  claim(deliveryId: string, ttlSeconds: number): Promise<boolean>;
}

export interface VerifyWebhookDeliveryParams
  extends VerifyWebhookSignatureParams {
  /** 请求头 X-Webhook-Id（传入 replayStore 时必填） */
  webhookId?: string | null;
  /** 可选防重放去重存储（推荐传入 createCacheWebhookReplayStore()） */
  replayStore?: WebhookReplayStore;
  /** 防重放去重键保留时长（秒，默认至少 600 秒或 2 × toleranceSeconds） */
  replayTtlSeconds?: number;
}

export type VerifyWebhookDeliveryResult =
  | { valid: true; timestamp: number; webhookId?: string }
  | { valid: false; reason: string };

/**
 * 生成高熵 Webhook 签名密钥（whsec_ + 32 字节 Base64url）与前 14 位脱敏前缀
 */
export function generateWebhookSecret(): GeneratedWebhookSecret {
  const secret = `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    secret,
    secretPrefix: secret.slice(0, 14),
  };
}

/**
 * 派生 32 字节 AES-256-GCM 加密密钥：
 * - 优先读取 WEBHOOK_ENCRYPTION_KEY，否则按 ADMIN_JWT_SECRET || JWT_SECRET 经 HMAC-SHA256 域隔离派生
 * - 生产态严格拒绝缺失、过短或占位弱密钥
 */
export function deriveWebhookEncryptionKey(
  env: NodeJS.ProcessEnv = process.env
): Buffer {
  const isProduction = env.NODE_ENV === "production";
  const explicitKey = env.WEBHOOK_ENCRYPTION_KEY?.trim();

  if (explicitKey) {
    if (isProduction && isWeakOrPlaceholderSecret(explicitKey)) {
      throw new Error(
        "生产环境严禁使用弱密钥或模板占位 WEBHOOK_ENCRYPTION_KEY，请替换为至少 32 字节的随机高熵密钥"
      );
    }
    return createHmac("sha256", explicitKey)
      .update(WEBHOOK_KEY_DERIVATION_CONTEXT, "utf8")
      .digest();
  }

  const fallbackSource =
    env.ADMIN_JWT_SECRET?.trim() || env.JWT_SECRET?.trim() || "";

  if (isProduction) {
    if (!fallbackSource || isWeakOrPlaceholderSecret(fallbackSource)) {
      throw new Error(
        "生产环境必须配置高熵 WEBHOOK_ENCRYPTION_KEY（或独立的 ADMIN_JWT_SECRET / JWT_SECRET）"
      );
    }
  }

  const keyMaterial = fallbackSource || DEV_FALLBACK_WEBHOOK_KEY;
  return createHmac("sha256", keyMaterial)
    .update(WEBHOOK_KEY_DERIVATION_CONTEXT, "utf8")
    .digest();
}

/**
 * 使用 AES-256-GCM（随机 12B IV + 16B AuthTag）加密 Webhook 明文密钥
 * 返回版本化密文格式：v1:<iv_b64u>.<tag_b64u>.<cipher_b64u>
 */
export function encryptWebhookSecret(
  plaintext: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (!plaintext) {
    throw new Error("Webhook 明文密钥不能为空");
  }

  const key = deriveWebhookEncryptionKey(env);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: AES_GCM_AUTH_TAG_BYTES,
  });

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return `${AES_GCM_VERSION}:${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

/**
 * 派生 Webhook 解密密钥环（32 字节 AES-256-GCM 密钥列表，主密钥在前）：
 * - 索引 0 为当前主密钥（deriveWebhookEncryptionKey）
 * - 后续依次解析逗号分隔的 WEBHOOK_ENCRYPTION_KEY_PREVIOUS 派生并按密钥指纹去重
 */
export function deriveWebhookDecryptionKeys(
  env: NodeJS.ProcessEnv = process.env
): Buffer[] {
  const primaryKey = deriveWebhookEncryptionKey(env);
  const seen = new Set<string>([primaryKey.toString("hex")]);
  const keys: Buffer[] = [primaryKey];

  const previousMaterials = parseSecretList(env.WEBHOOK_ENCRYPTION_KEY_PREVIOUS);
  for (const material of previousMaterials) {
    const derived = createHmac("sha256", material)
      .update(WEBHOOK_KEY_DERIVATION_CONTEXT, "utf8")
      .digest();
    const hex = derived.toString("hex");
    if (seen.has(hex)) {
      continue;
    }
    seen.add(hex);
    keys.push(derived);
  }

  return keys;
}

/**
 * 解密 AES-256-GCM Webhook 密文并返回命中密钥索引元数据：
 * - 优先使用当前主密钥解密，认证失败后再依次回退历史旧密钥
 * - 密文结构非法或全部密钥均认证失败时立即抛错拒绝
 */
export function decryptWebhookSecretWithMetadata(
  encrypted: string,
  env: NodeJS.ProcessEnv = process.env
): DecryptWebhookSecretResult {
  const trimmed = encrypted.trim();
  const prefix = `${AES_GCM_VERSION}:`;
  if (!trimmed.startsWith(prefix)) {
    throw new Error("Webhook 密文版本不受支持或格式无效");
  }

  const parts = trimmed.slice(prefix.length).split(".");
  if (parts.length !== 3) {
    throw new Error("Webhook 密文结构损坏");
  }

  const [ivRaw, tagRaw, cipherRaw] = parts;
  const iv = Buffer.from(ivRaw, "base64url");
  const authTag = Buffer.from(tagRaw, "base64url");
  const ciphertext = Buffer.from(cipherRaw, "base64url");

  if (
    iv.length !== AES_GCM_IV_BYTES ||
    authTag.length !== AES_GCM_AUTH_TAG_BYTES ||
    ciphertext.length === 0
  ) {
    throw new Error("Webhook 密文参数长度无效");
  }

  const keys = deriveWebhookDecryptionKeys(env);
  for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", keys[keyIndex], iv, {
        authTagLength: AES_GCM_AUTH_TAG_BYTES,
      });
      decipher.setAuthTag(authTag);

      const decrypted = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]);
      return {
        plaintext: decrypted.toString("utf8"),
        usedPreviousKey: keyIndex > 0,
        keyIndex,
      };
    } catch {
      // 认证标签不匹配时继续尝试密钥环中的下一把旧密钥
    }
  }

  throw new Error(
    "Webhook 密文解密失败：当前主密钥及全部历史密钥均无法通过 AES-256-GCM 认证校验"
  );
}

/**
 * 解密 AES-256-GCM Webhook 密文（向后兼容签名，自动支持 WEBHOOK_ENCRYPTION_KEY_PREVIOUS 零停机轮换回退）
 */
export function decryptWebhookSecret(
  encrypted: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return decryptWebhookSecretWithMetadata(encrypted, env).plaintext;
}

/**
 * 计算 Webhook 请求体 HMAC-SHA256 签名头（格式：t=<unix>,v1=<hex>）
 */
export function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSec?: number
): string {
  const timestamp =
    timestampSec !== undefined
      ? Math.floor(timestampSec)
      : Math.floor(Date.now() / 1_000);
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/**
 * 校验 Webhook 签名头（常量时间 timingSafeEqual 比对 + 防重放时间窗校验）
 */
export function verifyWebhookSignature(
  params: VerifyWebhookSignatureParams
): VerifyWebhookSignatureResult {
  const header = params.signatureHeader?.trim();
  if (!header) {
    return { valid: false, reason: "缺少 Webhook 签名头" };
  }

  let timestamp: number | null = null;
  const v1Signatures: string[] = [];

  for (const segment of header.split(",")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();

    if (key === "t" && /^\d+$/.test(value)) {
      const parsedTs = Number.parseInt(value, 10);
      if (Number.isSafeInteger(parsedTs) && parsedTs > 0) {
        timestamp = parsedTs;
      }
    } else if (key === "v1" && HEX_SHA256_PATTERN.test(value)) {
      v1Signatures.push(value.toLowerCase());
    }
  }

  if (timestamp === null || v1Signatures.length === 0) {
    return { valid: false, reason: "Webhook 签名头格式无效" };
  }

  const tolerance = Math.max(
    0,
    Math.floor(params.toleranceSeconds ?? WEBHOOK_SIGNATURE_TOLERANCE_SECONDS)
  );
  const nowSeconds =
    params.nowSeconds !== undefined
      ? Math.floor(params.nowSeconds)
      : Math.floor(Date.now() / 1_000);

  if (Math.abs(nowSeconds - timestamp) > tolerance) {
    return { valid: false, reason: "Webhook 签名时间戳超出防重放允许窗口" };
  }

  const expectedHex = createHmac("sha256", params.secret)
    .update(`${timestamp}.${params.rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  for (const candidateHex of v1Signatures) {
    const candidateBuf = Buffer.from(candidateHex, "hex");
    if (
      candidateBuf.length === expectedBuf.length &&
      timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      return { valid: true, timestamp };
    }
  }

  return { valid: false, reason: "Webhook 签名校验未通过" };
}

/**
 * 组合校验 Webhook HMAC 签名与可选 X-Webhook-Id 幂等防重放去重（供下游消费端使用）
 */
export async function verifyWebhookDelivery(
  params: VerifyWebhookDeliveryParams
): Promise<VerifyWebhookDeliveryResult> {
  const signatureResult = verifyWebhookSignature(params);
  if (!signatureResult.valid) {
    return signatureResult;
  }

  const normalizedWebhookId = params.webhookId?.trim() || undefined;
  if (params.replayStore) {
    if (!normalizedWebhookId) {
      return {
        valid: false,
        reason: "缺少 X-Webhook-Id 投递标识，无法执行防重放去重校验",
      };
    }
    const tolerance = Math.max(
      0,
      Math.floor(params.toleranceSeconds ?? WEBHOOK_SIGNATURE_TOLERANCE_SECONDS)
    );
    const replayTtlSeconds = Math.max(
      60,
      Math.floor(params.replayTtlSeconds ?? Math.max(600, tolerance * 2))
    );
    const claimed = await params.replayStore.claim(
      normalizedWebhookId,
      replayTtlSeconds
    );
    if (!claimed) {
      return {
        valid: false,
        reason: "检测到重复的 X-Webhook-Id 投递，已按防重放策略拒绝",
      };
    }
  }

  return {
    valid: true,
    timestamp: signatureResult.timestamp,
    ...(normalizedWebhookId ? { webhookId: normalizedWebhookId } : {}),
  };
}
