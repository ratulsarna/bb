import { createAsyncTtlMemo } from "@bb/async-cache";
import type { AgentRuntimeOptions } from "@bb/agent-runtime";

export type RuntimeShellEnv = NonNullable<AgentRuntimeOptions["shellEnv"]>;

export interface RuntimeShellEnvCacheOptions {
  applyShellEnv: (shellEnv: RuntimeShellEnv) => Promise<void>;
  now: () => number;
  onRefreshError: (error: unknown) => void;
  readShellEnv: () => RuntimeShellEnv;
  resolveShellEnv?: () => Promise<RuntimeShellEnv>;
  resolvedAtMs?: number;
  ttlMs: number;
}

export interface RuntimeShellEnvRefreshArgs {
  allowStale: boolean;
  force?: boolean;
}

export interface RuntimeShellEnvCache {
  invalidate(): void;
  refresh(args: RuntimeShellEnvRefreshArgs): Promise<RuntimeShellEnv>;
}

export function createRuntimeShellEnvCache(
  options: RuntimeShellEnvCacheOptions,
): RuntimeShellEnvCache {
  const resolveShellEnv = options.resolveShellEnv;
  let hasResolvedEnv = options.resolvedAtMs !== undefined;
  let startupFreshUntil =
    options.resolvedAtMs === undefined
      ? -Infinity
      : options.resolvedAtMs + options.ttlMs;
  const cache = createAsyncTtlMemo<string, RuntimeShellEnv>({
    ttlMs: options.ttlMs,
    now: options.now,
    maxEntries: 1,
  });

  return {
    invalidate() {
      startupFreshUntil = -Infinity;
      cache.clear();
    },

    async refresh({ allowStale, force }) {
      const forceRefresh = force === true;
      if (!resolveShellEnv) {
        return options.readShellEnv();
      }
      if (!forceRefresh && options.now() < startupFreshUntil) {
        return options.readShellEnv();
      }
      if (forceRefresh) {
        startupFreshUntil = -Infinity;
      }
      const resolved = cache.run(
        "shell",
        async () => {
          try {
            await options.applyShellEnv(await resolveShellEnv());
            hasResolvedEnv = true;
            return options.readShellEnv();
          } catch (error) {
            if (allowStale && !forceRefresh && hasResolvedEnv) {
              options.onRefreshError(error);
            }
            throw error;
          }
        },
        forceRefresh ? { refresh: true } : undefined,
      );
      if (allowStale && !forceRefresh && hasResolvedEnv) {
        resolved.catch(() => undefined);
        return options.readShellEnv();
      }
      return resolved;
    },
  };
}
