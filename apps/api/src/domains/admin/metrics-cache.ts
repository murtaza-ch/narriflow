const TTL_MS = 60_000;
/** A read that takes longer is no longer waited for. The Worker may have dropped
 * the request that started it, and its promise would then never settle. */
const FOLLOW_MS = 15_000;

/**
 * A read-through cache for one isolate: an answer lives for 60 seconds, and
 * requests that miss while it is being read wait for that one read. Keys come
 * from validated enums, so it stays small.
 */
export function createMetricsCache(options: { ttlMs?: number; followMs?: number; now?: () => number } = {}) {
  const { ttlMs = TTL_MS, followMs = FOLLOW_MS, now = Date.now } = options;
  const answers = new Map<string, { value: unknown; expiresAt: number }>();
  const reading = new Map<string, Promise<unknown>>();

  async function load<T>(key: string, read: () => Promise<T>): Promise<T> {
    const promise = read();
    reading.set(key, promise);
    try {
      const value = await promise;
      answers.set(key, { value, expiresAt: now() + ttlMs });
      return value;
    } finally {
      if (reading.get(key) === promise) reading.delete(key);
    }
  }

  return function cached<T>(key: string, read: () => Promise<T>): Promise<T> {
    const answer = answers.get(key);
    if (answer && now() < answer.expiresAt) return Promise.resolve(answer.value as T);
    const running = reading.get(key) as Promise<T> | undefined;
    if (!running) return load(key, read);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => load(key, read).then(resolve, reject), followMs);
      running.then(resolve, reject).finally(() => clearTimeout(timer));
    });
  };
}

export type MetricsCache = ReturnType<typeof createMetricsCache>;

/** One per isolate: the app is rebuilt per request, so answers must outlive it. */
export const isolateCache = createMetricsCache();
