import {
  advanceIncrementalStreamingTimeline,
  createIncrementalStreamingTimelineState,
  type EventProjectionFold,
  type IncrementalStreamingTimelineState,
  type ThreadEventWithMeta,
  type ThreadTimelineFromEventsOptions,
  type ThreadTimelineFromEventsResult,
} from "@bb/thread-view";
import {
  getDatabaseDataVersion,
  getThreadEventRewriteGeneration,
  type DbConnection,
  type StoredEventRow,
} from "@bb/db";
import type { TimelineRow } from "@bb/server-contract";
import type { RetainedOutputPreviews } from "./timeline.js";
import {
  isTimelineProjectionFoldKept,
  syncTimelineProjectionFoldRows,
} from "./timeline-projection-fold.js";

const INCREMENTAL_STREAMING_TIMELINE_MAX_ENTRIES = 16;

interface KeptIncrementalStreamingTimeline {
  compactedEventCount: number;
  dataVersion: number;
  foldKey: string;
  generation: number;
  mappedRows: TimelineRow[];
  retainedOutputPreviews: RetainedOutputPreviews;
  rows: readonly StoredEventRow[];
  state: IncrementalStreamingTimelineState;
  threadId: string;
}

export interface TryAdvanceIncrementalStreamingTimelineArgs {
  db: DbConnection;
  decodedRows: readonly ThreadEventWithMeta[];
  key: string;
  mapTailRow: (
    row: TimelineRow,
    retainedOutputPreviews: RetainedOutputPreviews,
  ) => TimelineRow;
  now: number;
  rows: readonly StoredEventRow[];
  stats: { foldedEventCount: number };
  threadId: string;
}

export interface IncrementalStreamingTimelineHit {
  compactedEventCount: number;
  mappedRows: TimelineRow[];
  projectedRowCount: number;
  retainedOutputPreviews: RetainedOutputPreviews;
  summary: Omit<ThreadTimelineFromEventsResult, "rows">;
}

export interface RememberIncrementalStreamingTimelineArgs {
  compactedEventCount: number;
  db: DbConnection;
  fold: EventProjectionFold;
  foldKey: string;
  key: string;
  mappedRows: TimelineRow[];
  options: ThreadTimelineFromEventsOptions;
  result: ThreadTimelineFromEventsResult;
  retainedOutputPreviews: RetainedOutputPreviews;
  rows: readonly StoredEventRow[];
  threadId: string;
}

const keptStreamingTimelines = new WeakMap<
  DbConnection,
  Map<string, KeptIncrementalStreamingTimeline>
>();

function startsWithStoredRows(
  rows: readonly StoredEventRow[],
  prefix: readonly StoredEventRow[],
): boolean {
  if (prefix.length > rows.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (rows[index] !== prefix[index]) return false;
  }
  return true;
}

export function clearIncrementalStreamingTimelines(db: DbConnection): void {
  keptStreamingTimelines.delete(db);
}

export function forgetIncrementalStreamingTimelines(
  db: DbConnection,
  threadId: string,
): void {
  const entries = keptStreamingTimelines.get(db);
  if (entries === undefined) return;
  for (const [key, kept] of entries) {
    if (kept.threadId === threadId) entries.delete(key);
  }
}

export function tryAdvanceIncrementalStreamingTimeline(
  args: TryAdvanceIncrementalStreamingTimelineArgs,
): IncrementalStreamingTimelineHit | null {
  const entries = keptStreamingTimelines.get(args.db);
  const kept = entries?.get(args.key);
  if (entries === undefined || kept === undefined) {
    return null;
  }

  const generation = getThreadEventRewriteGeneration(args.threadId);
  const dataVersion = getDatabaseDataVersion(args.db);
  if (
    kept.generation !== generation ||
    kept.dataVersion !== dataVersion ||
    !isTimelineProjectionFoldKept(args.db, kept.foldKey, kept.state.fold) ||
    (kept.retainedOutputPreviews.expiresAt !== null &&
      kept.retainedOutputPreviews.expiresAt <= args.now) ||
    !startsWithStoredRows(args.rows, kept.rows)
  ) {
    entries.delete(args.key);
    return null;
  }

  const appendedCount = args.rows.length - kept.rows.length;
  if (appendedCount === 0) {
    entries.delete(args.key);
    entries.set(args.key, kept);
    args.stats.foldedEventCount = 0;
    const { rows: projectedRows, ...summary } = kept.state.result;
    return {
      compactedEventCount: kept.compactedEventCount,
      mappedRows: kept.mappedRows,
      projectedRowCount: projectedRows.length,
      retainedOutputPreviews: kept.retainedOutputPreviews,
      summary,
    };
  }

  const previousProjectedRows = kept.state.result.rows;
  const appended = args.decodedRows.slice(kept.rows.length);
  const nextResult = advanceIncrementalStreamingTimeline(kept.state, appended);
  if (nextResult === null) {
    entries.delete(args.key);
    return null;
  }

  let nextMappedRows = kept.mappedRows;
  if (nextResult.rows !== previousProjectedRows) {
    const nextProjectedTail = nextResult.rows[nextResult.rows.length - 1];
    if (nextProjectedTail === undefined) {
      entries.delete(args.key);
      return null;
    }
    const mappedTail = args.mapTailRow(
      nextProjectedTail,
      kept.retainedOutputPreviews,
    );
    if (nextResult.rows.length === previousProjectedRows.length) {
      nextMappedRows = kept.mappedRows.slice();
      nextMappedRows[nextMappedRows.length - 1] = mappedTail;
    } else if (nextResult.rows.length === previousProjectedRows.length + 1) {
      nextMappedRows = kept.mappedRows.concat(mappedTail);
    } else {
      entries.delete(args.key);
      return null;
    }
  }

  kept.rows = args.rows;
  kept.mappedRows = nextMappedRows;
  kept.compactedEventCount += appendedCount;
  entries.delete(args.key);
  entries.set(args.key, kept);
  syncTimelineProjectionFoldRows(
    args.db,
    kept.foldKey,
    kept.state.fold,
    args.rows,
  );
  args.stats.foldedEventCount = appendedCount;

  const { rows: projectedRows, ...summary } = nextResult;
  return {
    compactedEventCount: kept.compactedEventCount,
    mappedRows: nextMappedRows,
    projectedRowCount: projectedRows.length,
    retainedOutputPreviews: kept.retainedOutputPreviews,
    summary,
  };
}

export function rememberIncrementalStreamingTimeline(
  args: RememberIncrementalStreamingTimelineArgs,
): void {
  let entries = keptStreamingTimelines.get(args.db);
  if (entries === undefined) {
    entries = new Map();
    keptStreamingTimelines.set(args.db, entries);
  }
  entries.delete(args.key);
  entries.set(args.key, {
    compactedEventCount: args.compactedEventCount,
    dataVersion: getDatabaseDataVersion(args.db),
    foldKey: args.foldKey,
    generation: getThreadEventRewriteGeneration(args.threadId),
    mappedRows: args.mappedRows,
    retainedOutputPreviews: args.retainedOutputPreviews,
    rows: args.rows,
    state: createIncrementalStreamingTimelineState({
      fold: args.fold,
      options: args.options,
      result: args.result,
    }),
    threadId: args.threadId,
  });
  while (entries.size > INCREMENTAL_STREAMING_TIMELINE_MAX_ENTRIES) {
    entries.delete(entries.keys().next().value!);
  }
}
