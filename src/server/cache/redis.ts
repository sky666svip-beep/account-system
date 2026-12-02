import Redis from "ioredis";

export type CacheMode = "redis" | "memory";

/** 统一缓存客户端抽象，屏蔽真实 Redis 与本地内存 TTL 缓存差异 */
export interface CacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** 返回 Key 剩余过期秒数（不存在或已过期返回 -2） */
  ttl(key: string): Promise<number>;
  ping(): Promise<boolean>;
}

interface MemoryCacheEntry {
  value: string;
  expiresAt: number;
}

interface CacheGlobalState {
  __portalMemoryStore?: Map<string, MemoryCacheEntry>;
  __portalMemoryMaxKeysOverride?: number | null;
  __portalRedisUrl?: string;
  __portalRedisClient?: Redis;
}

/** 内存模式硬上限，防止高频限流/攻击流量导致无界增长触发 OOM */
export const MAX_MEMORY_CACHE_KEYS = 20_000;
const globalState = globalThis as unknown as CacheGlobalState;

function getMemoryStore(): Map<string, MemoryCacheEntry> {
  if (!globalState.__portalMemoryStore) {
    globalState.__portalMemoryStore = new Map<string, MemoryCacheEntry>();
  }
  return globalState.__portalMemoryStore;
}

function getEffectiveMemoryMaxKeys(): number {
  const override = globalState.__portalMemoryMaxKeysOverride;
  return override && override > 0 ? override : MAX_MEMORY_CACHE_KEYS;
}

function sweepExpiredMemoryKeys(store: Map<string, MemoryCacheEntry>): void {
  const now = Date.now();
  for (const [key, entry] of store.entries()) {
    if (now >= entry.expiresAt) {
      store.delete(key);
    }
  }
}

/** 有界容量守卫：写入前先清过期键，仍超上限则按 Map 插入顺序淘汰最老条目 */
function ensureMemoryCapacityForInsert(
  store: Map<string, MemoryCacheEntry>,
  incomingKey: string
): void {
  if (store.has(incomingKey)) {
    return;
  }
  const maxKeys = getEffectiveMemoryMaxKeys();
  if (store.size < maxKeys) {
    return;
  }

  sweepExpiredMemoryKeys(store);
  if (store.size < maxKeys) {
    return;
  }

  for (const oldestKey of store.keys()) {
    store.delete(oldestKey);
    if (store.size < maxKeys) {
      break;
    }
  }
}

function readValidMemoryEntry(key: string): MemoryCacheEntry | null {
  const store = getMemoryStore();
  const entry = store.get(key);
  if (!entry) {
    return null;
  }
  if (Date.now() >= entry.expiresAt) {
    store.delete(key);
    return null;
  }
  return entry;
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
      // 线性退避重连，上限 3 秒，避免 Redis 抖动导致雪崩日志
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

/** 内存模式下的原子固定窗口计数（供限流器与 Redis Lua 保持等价语义） */
export function incrementMemoryWindow(
  key: string,
  windowSeconds: number
): { count: number; ttlSeconds: number } {
  const store = getMemoryStore();
  const now = Date.now();
  const existing = store.get(key);

  if (!existing || now >= existing.expiresAt) {
    ensureMemoryCapacityForInsert(store, key);
    const expiresAt = now + windowSeconds * 1_000;
    store.set(key, { value: "1", expiresAt });
    return { count: 1, ttlSeconds: windowSeconds };
  }

  const nextCount = Number.parseInt(existing.value, 10) + 1;
  existing.value = String(nextCount);
  const remainingSeconds = Math.max(
    1,
    Math.ceil((existing.expiresAt - now) / 1_000)
  );
  return { count: nextCount, ttlSeconds: remainingSeconds };
}

/** 清空内存缓存（仅用于单元测试环境隔离） */
export function clearMemoryCache(): void {
  getMemoryStore().clear();
}

/** 获取当前内存缓存键数量（供观测与单元测试校验有界驱逐） */
export function getMemoryCacheSize(): number {
  return getMemoryStore().size;
}

/** 覆盖内存缓存上限（仅限单元测试验证驱逐策略，传 null 恢复默认 20,000） */
export function setMemoryCacheMaxKeysForTest(limit: number | null): void {
  globalState.__portalMemoryMaxKeysOverride = limit;
}

/** 优雅关闭缓存连接与内存存储（供进程优雅停机或测试收尾调用） */
export async function closeCache(): Promise<void> {
  getMemoryStore().clear();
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

/** 统一缓存客户端单例，按当前 REDIS_URL 自动路由至 Redis 或内存实现 */
export const cacheClient: CacheClient = {
  async get(key: string): Promise<string | null> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      return redis.get(key);
    }
    return readValidMemoryEntry(key)?.value ?? null;
  },

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const safeTtl = Math.max(1, Math.floor(ttlSeconds));
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      await redis.set(key, value, "EX", safeTtl);
      return;
    }

    const store = getMemoryStore();
    ensureMemoryCapacityForInsert(store, key);
    store.set(key, {
      value,
      expiresAt: Date.now() + safeTtl * 1_000,
    });
  },

  async del(key: string): Promise<void> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      await redis.del(key);
      return;
    }
    getMemoryStore().delete(key);
  },

  async exists(key: string): Promise<boolean> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      return (await redis.exists(key)) === 1;
    }
    return readValidMemoryEntry(key) !== null;
  },

  async ttl(key: string): Promise<number> {
    const redis = getRedisInstance();
    if (redis) {
      await ensureRedisConnected(redis);
      return redis.ttl(key);
    }
    const entry = readValidMemoryEntry(key);
    if (!entry) {
      return -2;
    }
    return Math.max(1, Math.ceil((entry.expiresAt - Date.now()) / 1_000));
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

/** 检测缓存层连通性，供 /api/health 探针调用 */
export async function checkCacheHealth(): Promise<boolean> {
  try {
    return await cacheClient.ping();
  } catch {
    return false;
  }
}
