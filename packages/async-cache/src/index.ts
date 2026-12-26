export interface AsyncTtlMemoRunOptions<TValue> {
  refresh?: boolean;
  revalidateStale?: boolean;
  onReplaced?: (previous: TValue, next: TValue) => void;
  onRevalidateError?: (error: unknown) => void;
}

export interface AsyncTtlMemo<TKey, TValue> {
  clear(): void;
  invalidateWhere(predicate: (key: TKey) => boolean): void;
  run(
    key: TKey,
    task: () => Promise<TValue>,
    options?: AsyncTtlMemoRunOptions<TValue>,
  ): Promise<TValue>;
}

interface CreateAsyncTtlMemoOptions<TValue> {
  ttlMs: number | ((value: TValue) => number);
  now?: () => number;
  maxEntries?: number;
  maxBytes?: number;
  maxEntryBytes?: number;
  measureBytes?: (value: TValue) => number;
  staleWhileRevalidate?: boolean;
}

interface MemoEntry<TValue> {
  bytes: number;
  expiresAt: number;
  value: TValue;
}

export function createAsyncTtlMemo<TKey, TValue>({
  ttlMs,
  now = () => Date.now(),
  maxEntries = Number.POSITIVE_INFINITY,
  maxBytes = Number.POSITIVE_INFINITY,
  maxEntryBytes = maxBytes,
  measureBytes,
  staleWhileRevalidate = false,
}: CreateAsyncTtlMemoOptions<TValue>): AsyncTtlMemo<TKey, TValue> {
  const settledByKey = new Map<TKey, MemoEntry<TValue>>();
  const pendingByKey = new Map<TKey, Promise<TValue>>();
  const entryLimit = Math.max(1, maxEntries);
  const maxBytesLimit = Math.max(0, maxBytes);
  const maxEntryBytesLimit = Math.min(
    maxBytesLimit,
    Math.max(0, maxEntryBytes),
  );
  let totalBytes = 0;

  function deleteSettled(key: TKey): void {
    const entry = settledByKey.get(key);
    if (entry === undefined) return;
    settledByKey.delete(key);
    totalBytes -= entry.bytes;
  }

  function pruneExpired(currentTime: number): void {
    for (const [key, entry] of settledByKey) {
      if (entry.expiresAt <= currentTime) {
        deleteSettled(key);
      }
    }
  }

  function start(
    key: TKey,
    task: () => Promise<TValue>,
    previous: MemoEntry<TValue> | undefined,
    onReplaced: AsyncTtlMemoRunOptions<TValue>["onReplaced"],
  ): Promise<TValue> {
    const started = new Promise<TValue>((resolve) => resolve(task()))
      .then((value) => {
        if (pendingByKey.get(key) !== started) return value;
        const ttl = typeof ttlMs === "function" ? ttlMs(value) : ttlMs;
        if (ttl <= 0) {
          deleteSettled(key);
          return value;
        }
        const settledAt = now();
        if (!staleWhileRevalidate) pruneExpired(settledAt);
        deleteSettled(key);
        const bytes =
          measureBytes === undefined ? 0 : Math.max(0, measureBytes(value));
        if (bytes <= maxEntryBytesLimit) {
          while (
            settledByKey.size >= entryLimit ||
            totalBytes + bytes > maxBytesLimit
          ) {
            const oldest = settledByKey.keys().next();
            if (oldest.done) break;
            deleteSettled(oldest.value);
          }
          settledByKey.set(key, { bytes, value, expiresAt: settledAt + ttl });
          totalBytes += bytes;
        }
        if (previous !== undefined) onReplaced?.(previous.value, value);
        return value;
      })
      .finally(() => {
        if (pendingByKey.get(key) === started) {
          pendingByKey.delete(key);
        }
      });
    pendingByKey.set(key, started);
    return started;
  }

  return {
    clear() {
      settledByKey.clear();
      pendingByKey.clear();
      totalBytes = 0;
    },
    invalidateWhere(predicate) {
      for (const key of settledByKey.keys()) {
        if (predicate(key)) deleteSettled(key);
      }
      for (const key of pendingByKey.keys()) {
        if (predicate(key)) pendingByKey.delete(key);
      }
    },
    run(key, task, options = {}) {
      const settled = settledByKey.get(key);
      if (options.refresh !== true && settled !== undefined) {
        if (settled.expiresAt > now()) {
          settledByKey.delete(key);
          settledByKey.set(key, settled);
          return Promise.resolve(settled.value);
        }
        if (staleWhileRevalidate) {
          if (options.revalidateStale !== false && !pendingByKey.has(key)) {
            start(key, task, settled, options.onReplaced).catch((error) =>
              options.onRevalidateError?.(error),
            );
          }
          return Promise.resolve(settled.value);
        }
      }
      const pending = pendingByKey.get(key);
      if (pending !== undefined) return pending;
      deleteSettled(key);
      return start(key, task, settled, options.onReplaced);
    },
  };
}
