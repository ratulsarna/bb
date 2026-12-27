import type {
  PermissionMode,
  ResolvedThreadExecutionOptions,
  ThreadExecutionSource,
} from "@bb/domain";
import { permissionModeValues } from "@bb/domain/execution-options";
import { createLastKnownCache } from "@/lib/last-known-cache";

const EXECUTION_SOURCES: ReadonlySet<string> = new Set([
  "client/thread/start",
  "client/turn/requested",
  "client/turn/start",
]);

const PERMISSION_MODES: ReadonlySet<string> = new Set(permissionModeValues);

export function parseResolvedThreadExecutionOptions(
  input: unknown,
): ResolvedThreadExecutionOptions | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const { model, serviceTier, reasoningLevel, permissionMode, source, seq } =
    record;
  if (
    typeof model !== "string" ||
    model.length < 1 ||
    typeof serviceTier !== "string" ||
    serviceTier.length < 1 ||
    typeof reasoningLevel !== "string" ||
    reasoningLevel.length < 1 ||
    typeof permissionMode !== "string" ||
    !PERMISSION_MODES.has(permissionMode) ||
    typeof source !== "string" ||
    !EXECUTION_SOURCES.has(source)
  ) {
    return null;
  }
  if (
    seq !== undefined &&
    (typeof seq !== "number" ||
      !Number.isInteger(seq) ||
      !Number.isSafeInteger(seq))
  ) {
    return null;
  }
  return {
    model,
    serviceTier,
    reasoningLevel,
    permissionMode: permissionMode as PermissionMode,
    source: source as ThreadExecutionSource,
    ...(seq === undefined ? {} : { seq }),
  };
}

const resolvedThreadExecutionOptionsCacheSchema = {
  safeParse(input: unknown) {
    const data = parseResolvedThreadExecutionOptions(input);
    return data === null
      ? { success: false as const }
      : { success: true as const, data };
  },
} as Parameters<
  typeof createLastKnownCache<ResolvedThreadExecutionOptions>
>[0]["schema"];

const threadExecutionOptionsCache =
  createLastKnownCache<ResolvedThreadExecutionOptions>({
    prefix: "bb.thread-execution-options",
    version: "1",
    schema: resolvedThreadExecutionOptionsCacheSchema,
  });

export function threadExecutionOptionsCacheKey(threadId: string): string {
  return threadExecutionOptionsCache.key(threadId);
}

export const readCachedThreadExecutionOptions =
  threadExecutionOptionsCache.read;
export const writeCachedThreadExecutionOptions =
  threadExecutionOptionsCache.write;
