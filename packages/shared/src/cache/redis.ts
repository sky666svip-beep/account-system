import { randomUUID } from "node:crypto";
import Redis from "ioredis";
import { LRUCache } from "lru-cache";

export type CacheMode = "redis" | "memory";
export type MemoryCacheBucket = "general" | "security";

/** 统一缓存客户端抽象，屏蔽真实 Redis 与本地双桶 LRU TTL 缓存差异 */
export interface CacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** 仅在键不存在或已过期时原子写入并设置 TTL（秒），成功返回 true */
  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  /** 仅在当前值与 expectedValue 精确相等时原子删除（CAS-DEL），删除成功返回 true */
  delIfEquals(key: string, expectedValue: string): Promise<boolean>;
  del(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** 返回 Key 剩余过期秒数（不存在或已过期返回 -2） */
  ttl(key: string): Promise<number>;
  ping(): Promise<boolean>;
}

export interface SlidingWindowConsumeResult {
  allowed: boolean;
  retryAfterSeconds: number;
  estimatedCount: number;
}

export type SecurityCacheMutationAction =
  | { op: "noop" }
  | { op: "delete" }
  | { op: "set"; value: string; ttlMs: number };

interface CacheGlobalState {
  __portalMemorySecurityStore?: LRUCache<string, string>;
  __portalMemoryGeneralStore?: LRUCache<string, string>;
  __portalMemorySecurityMaxKeys?: number;
  __portalMemoryGeneralMaxKeys?: number;
  __portalRedisUrl?: string;
  __portalRedisClient?: Redis;
}

/** Tier 1 安全关键桶默认容量上限（黑名单、OTP 验证码/冷却、互斥锁，绝不被常规/限流键挤出） */
export const MAX_MEMORY_SECURITY_CACHE_KEYS = 50_000;

/** Tier 2 常规与限流桶默认容量上限（防止高频限流/攻击流量导致无界增长触发 OOM） */
export const MAX_MEMORY_CACHE_KEYS = 20_000;

const SECURITY_KEY_PREFIXES = [
  "revoked:",
  "admin:revoked:",
  "otp:code:",
  "otp:cd:",
  "lock:",
  "admin:lock:",
] as const;

/** Redis Lua 原子 Compare-And-Delete 脚本：仅当键值完全匹配期望令牌时删除 */
const ATOMIC_DEL_IF_EQUALS_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

const globalState = globalThis as unknown as CacheGlobalState;

function createLruBucket(max: number): LRUCache<string, string> {
  return new LRUCache<string, string>({
    max: Math.max(1, Math.floor(max)),
    ttlAutopurge: false,
    updateAgeOnGet: false,
    updateAgeOnHas: false,
  });
}

function rebuildLruBucket(
  existing: LRUCache<string, string> | undefined,
  nextMax: number
): LRUCache<string, string> {
  const nextStore = createLruBucket(nextMax);
  if (!existing) {
    return nextStore;
  }

  for (const key of existing.rkeys()) {
    const value = existing.peek(key);
    const remainingTtl = existing.getRemainingTTL(key);
    if (value !== undefined && remainingTtl > 0) {
      nextStore.set(key, value, { ttl: remainingTtl });
    }
  }
  return nextStore;
}

/** 判定缓存键是否归属 Tier 1 安全关键桶（兼容带项目命名空间前缀与无前缀键） */
export function isSecurityCriticalCacheKey(key: string): boolean {
  if (SECURITY_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return true;
  }
  const firstColon = key.indexOf(":");
  if (firstColon > 0) {
    const withoutNamespace = key.slice(firstColon + 1);
    return SECURITY_KEY_PREFIXES.some((prefix) =>
      withoutNamespace.startsWith(prefix)
    );
  }
  return false;
}

function getMemorySecurityStore(): LRUCache<string, string> {
  if (!globalState.__portalMemorySecurityStore) {
    const max =
      globalState.__portalMemorySecurityMaxKeys ??
      MAX_MEMORY_SECURITY_CACHE_KEYS;
    globalState.__portalMemorySecurityStore = createLruBucket(max);
  }
  return globalState.__portalMemorySecurityStore;
}

function getMemoryGeneralStore(): LRUCache<string, string> {
  if (!globalState.__portalMemoryGeneralStore) {
    const max =
      globalState.__portalMemoryGeneralMaxKeys ?? MAX_MEMORY_CACHE_KEYS;
    globalState.__portalMemoryGeneralStore = createLruBucket(max);
  }
  return globalState.__portalMemoryGeneralStore;
}

function getMemoryBucketForKey(key: string): LRUCache<string, string> {
  return isSecurityCriticalCacheKey(key)
    ? getMemorySecurityStore()
    : getMemoryGeneralStore();
}

/** 获取当前缓存运行模式（redis 或 memory） */
export function getCacheMode(): CacheMode {
  const url = process.env.REDIS_URL?.trim();
  if (!url || url === "memory") {
    return "memory";
  }
  if (url.startsWith("redis://") || url.startsWith("rediss://")) {
    return "redis";
  }
  return "memory";
}

/** 惰性获取全局 ioredis 单例（内存模式下返回 null） */
export function getRedisInstance(): Redis | null {
  if (getCacheMode() !== "redis") {
    return null;
  }

  const url = process.env.REDIS_URL!.trim();
  if (globalState.__portalRedisClient && globalState.__portalRedisUrl === url) {
    return globalState.__portalRedisClient;
  }

  const client = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    retryStrategy(attempt) {
      return Math.min(attempt * 200, 3_000);
    },
  });

  // 监听错误事件防止未捕获异常中断 Node 进程
  client.on("error", () => {});

  globalState.__portalRedisUrl = url;
  globalState.__portalRedisClient = client;
  return client;
}

async function ensureRedisConnected(client: Redis): Promise<void> {
  if (client.status === "wait") {
    await client.connect();
  }
}

/** 内存模式下的原子固定窗口计数（保持向后兼容，统一落入对应 LRU 桶并严格保留原 TTL） */
export function incrementMemoryWindow(
  key: string,
  windowSeconds: number
): { count: number; ttlSeconds: number } {
  const safeWindow = Math.max(1, Math.floor(windowSeconds));
  const store = getMemoryBucketForKey(key);
  const existing = store.get(key);
  const remainingMs = existing !== undefined ? store.getRemainingTTL(key) : 0;

  if (existing === undefined || remainingMs <= 0) {
    store.set(key, "1", { ttl: safeWindow * 1_000 });
    return { count: 1, ttlSeconds: safeWindow };
  }

  const nextCount = (Number.parseInt(existing, 10) || 0) + 1;
  store.set(key, String(nextCount), { ttl: remainingMs });
  return {
    count: nextCount,
    ttlSeconds: Math.max(1, Math.ceil(remainingMs / 1_000)),
  };
}

/**
 * 内存模式（Tier 2 常规/限流桶）同步原子双窗口加权滑动窗口限流：
 * - 仅在加权估算值严格小于 limit 时递增当前槽计数，超限不虚增计数
 * - 数学语义与 Redis Lua 滑动窗口脚本严格一致
 */
export function consumeMemorySlidingWindow(
  baseKey: string,
  maxAttempts: number,
  windowSeconds: number,
  nowMs = Date.now()
): SlidingWindowConsumeResult {
  const safeLimit = Math.max(1, Math.floor(maxAttempts));
  const safeWindowSeconds = Math.max(1, Math.floor(windowSeconds));
  const windowMs = safeWindowSeconds * 1_000;
  const bucket = Math.floor(nowMs / windowMs);
  const elapsed = nowMs - bucket * windowMs;

  const currKey = `${baseKey}:w:${bucket}`;
  const prevKey = `${baseKey}:w:${bucket - 1}`;

  const store = getMemoryGeneralStore();
  const currRaw = store.get(currKey);
  const prevRaw = store.get(prevKey);
  const curr = currRaw ? Number.parseInt(currRaw, 10) || 0 : 0;
  const prev = prevRaw ? Number.parseInt(prevRaw, 10) || 0 : 0;

  const weightedSum = curr * windowMs + prev * (windowMs - elapsed);
  const limitScaled = safeLimit * windowMs;

  if (weightedSum < limitScaled) {
    const nextCurr = curr + 1;
    store.set(currKey, String(nextCurr), {
      ttl: (2 * safeWindowSeconds + 1) * 1_000,
    });
    return {
      allowed: true,
      retryAfterSeconds: 0,
      estimatedCount: (weightedSum + windowMs) / windowMs,
    };
  }

  const waitMs =
    curr >= safeLimit
      ? windowMs - elapsed
      : Math.ceil((weightedSum - limitScaled) / prev);
  const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1_000));

  return {
    allowed: false,
    retryAfterSeconds,
    estimatedCount: weightedSum / windowMs,
  };
}

/**
 * 在内存桶上执行全同步、零 await 的原子读写变更（供内存态 OTP 校验消费等 CAS 场景使用）
 * 依赖 Node 单线程事件循环保证“读-校验-更新/删除”不可被打断；安全前缀键自动路由至 Tier 1 安全桶。
 */
export function mutateSecurityCacheSync<TResult>(
  key: string,
  mutator: (
    current: { value: string; remainingTtlMs: number } | null
  ) => { action: SecurityCacheMutationAction; result: TResult }
): TResult {
  const store = getMemoryBucketForKey(key);
  const existingValue = store.get(key);
  const remainingTtlMs =
    existingValue !== undefined ? store.getRemainingTTL(key) : 0;

  const current =
    existingValue !== undefined && remainingTtlMs > 0
      ? { value: existingValue, remainingTtlMs }
      : null;

  const { action, result } = mutator(current);
  if (action.op === "delete") {
    store.delete(key);
  } else if (action.op === "set") {
    const safeTtlMs = Math.max(1, Math.floor(action.ttlMs));
    store.set(key, action.value, { ttl: safeTtlMs });
  }
  return result;
}

/** 清空双桶内存缓存（主要用于单元测试环境隔离） */
export function clearMemoryCache(): void {
  getMemorySecurityStore().clear();
  getMemoryGeneralStore().clear();
}

/** 获取 Tier 2 常规/限流内存桶当前存活键数量 */
export function getMemoryCacheSize(): number {
  const store = getMemoryGeneralStore();
  store.purgeStale();
  return store.size;
}

/** 获取 Tier 1 安全关键内存桶当前存活键数量 */
export function getMemorySecurityCacheSize(): number {
  const store = getMemorySecurityStore();
  store.purgeStale();
  return store.size;
}

/**
 * 覆盖内存缓存桶上限（仅限单元测试验证 LRU 驱逐与双桶隔离）
 * - 传正整数且省略 bucket 时仅覆盖 Tier 2 常规/限流桶，保护 Tier 1 安全桶不受常规洪泛影响
 * - 传 null 且省略 bucket 时同时恢复双桶默认容量上限
 */
export function setMemoryCacheMaxKeysForTest(
  limit: number | null,
  bucket?: MemoryCacheBucket
): void {
  if (bucket === "security") {
    const nextMax =
      limit && limit > 0 ? Math.floor(limit) : MAX_MEMORY_SECURITY_CACHE_KEYS;
    globalState.__portalMemorySecurityMaxKeys = nextMax;
    globalState.__portalMemorySecurityStore = rebuildLruBucket(
      globalState.__portalMemorySecurityStore,
      nextMax
    );
    return;
  }

  if (bucket === "general" || (limit !== null && limit > 0)) {
    const nextMax =
      limit && limit > 0 ? Math.floor(limit) : MAX_MEMORY_CACHE_KEYS;
    globalState.__portalMemoryGeneralMaxKeys = nextMax;
    globalState.__portalMemoryGeneralStore = rebuildLruBucket(
      globalState.__portalMemoryGeneralStore,
      nextMax
    );
    return;
  }

  // limit === null 且未指定桶：同时恢复双桶默认容量
  globalState.__portalMemoryGeneralMaxKeys = MAX_MEMORY_CACHE_KEYS;
  globalState.__portalMemorySecurityMaxKeys = MAX_MEMORY_SECURITY_CACHE_KEYS;
  globalState.__portalMemoryGeneralStore = rebuildLruBucket(
    globalState.__portalMemoryGeneralStore,
    MAX_MEMORY_CACHE_KEYS
  );
  globalState.__portalMemorySecurityStore = rebuildLruBucket(
    globalState.__portalMemorySecurityStore,
    MAX_MEMORY_SECURITY_CACHE_KEYS
  );
}

/** 优雅关闭缓存连接与内存存储（供进程优雅停机或测试收尾调用） */
export async function closeCache(): Promise<void> {
  clearMemoryCache();
  const client = globalState.__portalRedisClient;
  if (!client) {
    return;
  }

  globalState.__portalRedisClient = undefined;
  globalState.__portalRedisUrl = undefined;

  try {
    if (client.status !== "end") {
      await client.quit();
    }
  } catch {
    client.disconnect();
  }
}

/** 统一缓存客户端单例，按当前 REDIS_URL 自动路由至 Redis 或双桶 LRU 内存实现 */
export const cacheClient: CacheClient = {
  async get(key: string): Promise<string | null> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      return redis.get(key);
    }
    return getMemoryBucketForKey(key).get(key) ?? null;
  },

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const safeTtl = Math.max(1, Math.floor(ttlSeconds));
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      await redis.set(key, value, "EX", safeTtl);
      return;
    }

    getMemoryBucketForKey(key).set(key, value, { ttl: safeTtl * 1_000 });
  },

  async setNx(
    key: string,
    value: string,
    ttlSeconds: number
  ): Promise<boolean> {
    const safeTtl = Math.max(1, Math.floor(ttlSeconds));
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      const reply = await redis.set(key, value, "EX", safeTtl, "NX");
      return reply === "OK";
    }

    const store = getMemoryBucketForKey(key);
    if (store.has(key)) {
      return false;
    }
    store.set(key, value, { ttl: safeTtl * 1_000 });
    return true;
  },

  async delIfEquals(key: string, expectedValue: string): Promise<boolean> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      const deleted = Number(
        await redis.eval(ATOMIC_DEL_IF_EQUALS_LUA, 1, key, expectedValue)
      );
      return deleted === 1;
    }

    const store = getMemoryBucketForKey(key);
    const current = store.peek(key);
    if (current !== expectedValue) {
      return false;
    }
    store.delete(key);
    return true;
  },

  async del(key: string): Promise<void> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      await redis.del(key);
      return;
    }
    getMemoryBucketForKey(key).delete(key);
  },

  async exists(key: string): Promise<boolean> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      return (await redis.exists(key)) === 1;
    }
    return getMemoryBucketForKey(key).has(key);
  },

  async ttl(key: string): Promise<number> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      return redis.ttl(key);
    }
    const store = getMemoryBucketForKey(key);
    if (!store.has(key)) {
      return -2;
    }
    const remainingMs = store.getRemainingTTL(key);
    if (remainingMs <= 0) {
      return -2;
    }
    return Math.max(1, Math.ceil(remainingMs / 1_000));
  },

  async ping(): Promise<boolean> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      const reply = await redis.ping();
      return reply === "PONG";
    }
    return true;
  },
};

/** 原子获取互斥锁（Redis SET NX EX / 内存安全桶同步抢占），成功返回唯一 lockToken，已被占用返回 null */
export async function acquireLock(
  key: string,
  ttlSeconds: number
): Promise<string | null> {
  const token = randomUUID();
  const acquired = await cacheClient.setNx(key, token, ttlSeconds);
  return acquired ? token : null;
}

/** 原子校验令牌并释放互斥锁（Lua CAS-DEL / 内存同步比对删除），防止超时重入误删新锁 */
export async function releaseLock(
  key: string,
  token: string
): Promise<boolean> {
  if (!token) {
    return false;
  }
  return cacheClient.delIfEquals(key, token);
}

/** 检测缓存层连通性，供 /api/health 探针调用 */
export async function checkCacheHealth(): Promise<boolean> {
  try {
    return await cacheClient.ping();
  } catch {
    return false;
  }
}
