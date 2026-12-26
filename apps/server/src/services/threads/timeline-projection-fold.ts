import {
  resumeEventProjectionFold,
  type EventProjectionFold,
  type ThreadEventWithMeta,
} from "@bb/thread-view";
import {
  getDatabaseDataVersion,
  getThreadEventRewriteGeneration,
  type DbConnection,
  type StoredEventRow,
} from "@bb/db";

interface KeptTimelineProjectionFold {
  dataChars: number;
  dataVersion: number;
  eventCount: number;
  fold: EventProjectionFold;
  generation: number;
  rows: readonly StoredEventRow[];
  threadId: string;
}

interface TimelineProjectionFoldCache {
  dataChars: number;
  entries: Map<string, KeptTimelineProjectionFold>;
  eventCount: number;
}

export interface TimelineProjectionFoldArgs {
  decodedRows: readonly ThreadEventWithMeta[];
  key: string;
  rows: readonly StoredEventRow[];
  start: () => EventProjectionFold;
  threadId: string;
}

export const TIMELINE_PROJECTION_FOLD_MAX_ENTRIES = 16;
export const TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS = 8_000_000;
export const TIMELINE_PROJECTION_FOLD_MAX_EVENTS = 16_000;

const keptFolds = new WeakMap<DbConnection, TimelineProjectionFoldCache>();

function startsWithRows(
  rows: readonly StoredEventRow[],
  prefix: readonly StoredEventRow[],
): boolean {
  if (prefix.length > rows.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (rows[index] !== prefix[index]) return false;
  }
  return true;
}

function measureRowDataChars(
  rows: readonly StoredEventRow[],
  startIndex: number,
): number {
  let total = 0;
  for (let index = startIndex; index < rows.length; index += 1) {
    total += rows[index]!.data.length;
  }
  return total;
}

function deleteEntry(cache: TimelineProjectionFoldCache, key: string): void {
  const existing = cache.entries.get(key);
  if (existing === undefined) return;
  cache.entries.delete(key);
  cache.dataChars -= existing.dataChars;
  cache.eventCount -= existing.eventCount;
}

export function clearTimelineProjectionFolds(db: DbConnection): void {
  keptFolds.delete(db);
}

export function readTimelineProjectionFoldCacheSize(db: DbConnection): {
  dataChars: number;
  entryCount: number;
  eventCount: number;
} {
  const cache = keptFolds.get(db);
  if (cache === undefined) {
    return { dataChars: 0, entryCount: 0, eventCount: 0 };
  }
  return {
    dataChars: cache.dataChars,
    entryCount: cache.entries.size,
    eventCount: cache.eventCount,
  };
}

export function forgetTimelineProjectionFolds(
  db: DbConnection,
  threadId: string,
): void {
  const cache = keptFolds.get(db);
  if (cache === undefined) return;
  for (const [key, kept] of cache.entries) {
    if (kept.threadId === threadId) deleteEntry(cache, key);
  }
}

export function keepTimelineProjectionFold(
  db: DbConnection,
  stats: { foldedEventCount: number },
  args: TimelineProjectionFoldArgs,
): EventProjectionFold {
  let cache = keptFolds.get(db);
  if (cache === undefined) {
    cache = { dataChars: 0, entries: new Map(), eventCount: 0 };
    keptFolds.set(db, cache);
  }
  const generation = getThreadEventRewriteGeneration(args.threadId);
  const dataVersion = getDatabaseDataVersion(db);
  const kept = cache.entries.get(args.key);
  deleteEntry(cache, args.key);
  const resumed =
    kept !== undefined &&
    kept.generation === generation &&
    kept.dataVersion === dataVersion &&
    startsWithRows(args.rows, kept.rows) &&
    resumeEventProjectionFold(
      kept.fold,
      args.decodedRows.slice(kept.rows.length),
    );
  const fold = resumed ? kept.fold : args.start();
  stats.foldedEventCount = resumed
    ? args.rows.length - kept.rows.length
    : fold.events.length;
  const dataChars = resumed
    ? kept.dataChars + measureRowDataChars(args.rows, kept.rows.length)
    : measureRowDataChars(args.rows, 0);
  const eventCount = Math.max(args.rows.length, fold.events.length);
  if (
    dataChars <= TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS &&
    eventCount <= TIMELINE_PROJECTION_FOLD_MAX_EVENTS
  ) {
    cache.entries.set(args.key, {
      dataChars,
      dataVersion,
      eventCount,
      fold,
      generation,
      rows: args.rows,
      threadId: args.threadId,
    });
    cache.dataChars += dataChars;
    cache.eventCount += eventCount;
    while (
      cache.entries.size > TIMELINE_PROJECTION_FOLD_MAX_ENTRIES ||
      cache.dataChars > TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS ||
      cache.eventCount > TIMELINE_PROJECTION_FOLD_MAX_EVENTS
    ) {
      const oldestKey = cache.entries.keys().next().value;
      if (oldestKey === undefined) break;
      deleteEntry(cache, oldestKey);
    }
  }
  return fold;
}
