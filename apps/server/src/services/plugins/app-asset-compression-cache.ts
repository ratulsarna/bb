interface CachedAppAssetVariant {
  promise: Promise<Buffer>;
  byteLength: number;
}

interface CachedAppAssetEncodings {
  hash: string;
  variants: Map<string, CachedAppAssetVariant>;
  totalBytes: number;
}

export interface AppAssetCompressionCacheOptions {
  maxBytes?: number;
}

export interface AppAssetCompressionCache {
  getOrCreate(args: {
    assetKey: string;
    compress: () => Promise<Buffer>;
    encoding: string;
    hash: string;
  }): Promise<Buffer>;
}

export function createAppAssetCompressionCache(
  maxEntries: number,
  options?: AppAssetCompressionCacheOptions,
): AppAssetCompressionCache {
  const maxBytes = options?.maxBytes;
  const entries = new Map<string, CachedAppAssetEncodings>();
  let totalBytes = 0;

  function evictEntry(key: string): void {
    const existing = entries.get(key);
    if (existing === undefined) {
      return;
    }
    totalBytes -= existing.totalBytes;
    entries.delete(key);
  }

  function evictOverflow(): void {
    while (
      entries.size > maxEntries ||
      (maxBytes !== undefined && totalBytes > maxBytes && entries.size > 0)
    ) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      evictEntry(oldestKey);
    }
  }

  return {
    getOrCreate(args) {
      const existing = entries.get(args.assetKey);
      let entry: CachedAppAssetEncodings;
      if (existing === undefined || existing.hash !== args.hash) {
        if (existing !== undefined) {
          evictEntry(args.assetKey);
        }
        entry = { hash: args.hash, variants: new Map(), totalBytes: 0 };
        entries.set(args.assetKey, entry);
      } else {
        entry = existing;
        entries.delete(args.assetKey);
        entries.set(args.assetKey, entry);
      }

      const cached = entry.variants.get(args.encoding);
      if (cached !== undefined) {
        return cached.promise;
      }

      const variant: CachedAppAssetVariant = {
        promise: Promise.resolve(Buffer.alloc(0)),
        byteLength: 0,
      };
      variant.promise = args.compress().then(
        (buffer) => {
          if (
            entries.get(args.assetKey) === entry &&
            entry.variants.get(args.encoding) === variant
          ) {
            variant.byteLength = buffer.byteLength;
            entry.totalBytes += buffer.byteLength;
            totalBytes += buffer.byteLength;
            evictOverflow();
          }
          return buffer;
        },
        (error: unknown) => {
          if (entry.variants.get(args.encoding) === variant) {
            entry.variants.delete(args.encoding);
            if (
              entry.variants.size === 0 &&
              entries.get(args.assetKey) === entry
            ) {
              evictEntry(args.assetKey);
            }
          }
          throw error;
        },
      );
      entry.variants.set(args.encoding, variant);

      evictOverflow();
      return variant.promise;
    },
  };
}
