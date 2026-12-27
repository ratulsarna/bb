import {
  createLastKnownCache,
  type LastKnownCacheSchema,
} from "@/lib/last-known-cache";

export interface MarkdownImageSize {
  width: number;
  height: number;
}

const REMEMBERED_IMAGE_LIMIT = 500;

type RememberedImageEntry = [string, number, number];

const rememberedImageSizesSchema: LastKnownCacheSchema<RememberedImageEntry[]> =
  {
    safeParse(input) {
      if (!Array.isArray(input)) return { success: false };
      const entries: RememberedImageEntry[] = [];
      for (const item of input) {
        if (!Array.isArray(item) || item.length !== 3) {
          return { success: false };
        }
        const [src, width, height] = item;
        if (
          typeof src !== "string" ||
          typeof width !== "number" ||
          !Number.isInteger(width) ||
          width <= 0 ||
          typeof height !== "number" ||
          !Number.isInteger(height) ||
          height <= 0
        ) {
          return { success: false };
        }
        entries.push([src, width, height]);
      }
      return { success: true, data: entries };
    },
  };

const cache = createLastKnownCache({
  prefix: "bb.markdown-image-sizes",
  version: "1",
  schema: rememberedImageSizesSchema,
});
const cacheKey = cache.key();

let remembered: Map<string, MarkdownImageSize> | null = null;

function rememberedSizes(): Map<string, MarkdownImageSize> {
  remembered ??= new Map(
    (cache.read(cacheKey) ?? []).map(([src, width, height]) => [
      src,
      { width, height },
    ]),
  );
  return remembered;
}

function persist(sizes: Map<string, MarkdownImageSize>): void {
  cache.write(
    cacheKey,
    [...sizes].map(([src, { width, height }]) => [src, width, height]),
  );
}

export function isRememberableImageSrc(src: string): boolean {
  return src !== "" && !src.startsWith("data:") && !src.startsWith("blob:");
}

export function recallMarkdownImageSize(src: string): MarkdownImageSize | null {
  if (!isRememberableImageSrc(src)) return null;
  return rememberedSizes().get(src) ?? null;
}

export function rememberMarkdownImageSize(
  src: string,
  size: MarkdownImageSize,
): void {
  if (!isRememberableImageSrc(src)) return;
  const sizes = rememberedSizes();
  const known = sizes.get(src);
  if (known?.width === size.width && known.height === size.height) return;
  sizes.delete(src);
  sizes.set(src, size);
  for (const oldest of sizes.keys()) {
    if (sizes.size <= REMEMBERED_IMAGE_LIMIT) break;
    sizes.delete(oldest);
  }
  persist(sizes);
}

export function forgetMarkdownImageSize(src: string): void {
  const sizes = rememberedSizes();
  if (sizes.delete(src)) persist(sizes);
}

export function resetMarkdownImageSizesForTest(): void {
  remembered = null;
}
