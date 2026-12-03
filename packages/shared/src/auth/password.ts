import { hash, verify, type Options } from "@node-rs/argon2";
import { getServerEnv } from "../config/env";

/** 默认单实例密码哈希最大并发数，运行时可通过 ARGON2_MAX_CONCURRENCY 覆盖 */
export const MAX_CONCURRENT_PASSWORD_OPS = 16;

/** 密码信号量最大排队上限，超载时快速失败防止高并发洪峰导致内存雪崩 */
export const MAX_PASSWORD_QUEUE_LENGTH = 256;

/** OWASP 推荐的 Argon2id 抗 GPU 破解参数（algorithm=2 对应 Algorithm.Argon2id） */
const ARGON2_OPTIONS: Options = {
  algorithm: 2,
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
};

/** 轻量级有界 FIFO 异步信号量，限制高并发密码计算同时执行数与最大排队深度 */
class AsyncSemaphore {
  private activeCount = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(
    private readonly maxConcurrency: number,
    private readonly maxQueueLength = MAX_PASSWORD_QUEUE_LENGTH
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  getStats(): {
    active: number;
    queued: number;
    maxConcurrency: number;
    maxQueueLength: number;
  } {
    return {
      active: this.activeCount,
      queued: this.waitQueue.length,
      maxConcurrency: this.maxConcurrency,
      maxQueueLength: this.maxQueueLength,
    };
  }

  private acquire(): Promise<void> {
    if (this.activeCount < this.maxConcurrency) {
      this.activeCount += 1;
      return Promise.resolve();
    }
    if (this.waitQueue.length >= this.maxQueueLength) {
      return Promise.reject(
        new Error("密码计算排队已达上限，服务过载保护已触发，请稍后重试")
      );
    }
    return new Promise<void>((resolve) => {
      this.waitQueue.push(() => {
        this.activeCount += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    const next = this.waitQueue.shift();
    if (next) {
      next();
    }
  }
}

interface PasswordGlobalState {
  __portalPasswordSemaphore?: AsyncSemaphore;
  __portalDummyHashPromise?: Promise<string>;
}

const globalState = globalThis as unknown as PasswordGlobalState;

function getSemaphore(): AsyncSemaphore {
  const maxConcurrency = getServerEnv().ARGON2_MAX_CONCURRENCY;
  const existing = globalState.__portalPasswordSemaphore;
  if (
    !existing ||
    (existing.getStats().maxConcurrency !== maxConcurrency &&
      existing.getStats().active === 0)
  ) {
    const created = new AsyncSemaphore(maxConcurrency);
    globalState.__portalPasswordSemaphore = created;
    return created;
  }
  return existing;
}

/** 懒初始化与当前参数完全一致的虚拟哈希，失败时清零缓存防永久锁定 rejected Promise */
function getDummyHash(): Promise<string> {
  if (!globalState.__portalDummyHashPromise) {
    globalState.__portalDummyHashPromise = hash(
      "dummy-anti-enumeration-password-placeholder-2026",
      ARGON2_OPTIONS
    ).catch((error) => {
      globalState.__portalDummyHashPromise = undefined;
      throw error;
    });
  }
  return globalState.__portalDummyHashPromise;
}

/** 使用 Argon2id 异步生成密码哈希（受并发信号量保护） */
export async function hashPassword(plainPassword: string): Promise<string> {
  return getSemaphore().run(() => hash(plainPassword, ARGON2_OPTIONS));
}

/** 校验明文密码与 Argon2id 哈希是否匹配（受并发信号量保护） */
export async function verifyPassword(
  passwordHash: string,
  plainPassword: string
): Promise<boolean> {
  if (!passwordHash || !plainPassword) {
    return false;
  }
  return getSemaphore().run(async () => {
    try {
      return await verify(passwordHash, plainPassword, ARGON2_OPTIONS);
    } catch {
      return false;
    }
  });
}

/** 账号不存在时执行虚拟哈希校验，消除“账号不存在”与“密码错误”的耗时差异 */
export async function verifyDummyPassword(
  plainPassword: string
): Promise<false> {
  const dummyHash = await getDummyHash();
  await verifyPassword(dummyHash, plainPassword || "fallback-password");
  return false;
}

/** 获取密码并发信号量状态（主要用于观测与单元测试） */
export function getPasswordSemaphoreStats(): {
  active: number;
  queued: number;
  maxConcurrency: number;
  maxQueueLength: number;
} {
  return getSemaphore().getStats();
}
