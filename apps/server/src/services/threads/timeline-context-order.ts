import { threadEventJoinsRunningTurn } from "@bb/thread-view";
import {
  getDatabaseDataVersion,
  getThreadEventRewriteGeneration,
  hasTimelineGroupingContextChangesInRange,
  listTimelineOrderingContext,
  type DbConnection,
  type StoredEventRow,
} from "@bb/db";
import { decodeStoredEventRowCached } from "./stored-event-decode-cache.js";

export interface TimelineClientRequestContext {
  acceptedSequences: readonly number[];
  requestedSequences: readonly number[];
}

export interface TimelineTurnBlock {
  completionSequence: number | null;
  startedSequence: number;
  turnId: string;
}

export function rootTurnRunningAtSequence(
  turnBlocks: readonly TimelineTurnBlock[],
  sequence: number,
): TimelineTurnBlock | null {
  let running: TimelineTurnBlock | null = null;
  for (const block of turnBlocks) {
    if (block.startedSequence >= sequence) continue;
    if (
      block.completionSequence !== null &&
      block.completionSequence < sequence
    ) {
      continue;
    }
    if (running === null || block.startedSequence > running.startedSequence) {
      running = block;
    }
  }
  return running;
}

export function rootTurnJoinedByThreadRow(
  db: DbConnection,
  row: StoredEventRow,
  turnBlocks: readonly TimelineTurnBlock[],
): TimelineTurnBlock | null {
  return row.turnId === null &&
    threadEventJoinsRunningTurn(decodeStoredEventRowCached(db, row))
    ? rootTurnRunningAtSequence(turnBlocks, row.sequence)
    : null;
}

export interface TimelineGroupingContext {
  turnBlocks: readonly TimelineTurnBlock[];
  acceptedTurnIds: ReadonlyMap<string, string>;
  clientRequestIdsBySequence: ReadonlyMap<number, string>;
  clientRequests: ReadonlyMap<string, TimelineClientRequestContext>;
}

interface TimelineGroupingContextArgs {
  maxSeq: number;
  sequenceStart: number;
  threadId: string;
}

type TimelineOrderingContextRow = ReturnType<
  typeof listTimelineOrderingContext
>[number];

interface TimelineOrderingContextLog {
  bytes: number;
  dataVersion: number;
  generation: number;
  rows: TimelineOrderingContextRow[];
  threadId: string;
  throughSequence: number;
}

interface TimelineGroupingContextEntry {
  bytes: number;
  context: TimelineGroupingContext;
  dataVersion: number;
  generation: number;
  maxSeq: number;
  threadId: string;
}

interface TimelineGroupingContextBucket {
  bytes: number;
  entries: TimelineGroupingContextEntry[];
}

interface BoundedMapState<TValue extends { bytes: number }> {
  entries: Map<string, TValue>;
  totalBytes: number;
}

const GROUPING_CONTEXT_KEY_LIMIT = 128;
const GROUPING_CONTEXT_ENTRIES_PER_KEY = 4;
const GROUPING_CONTEXT_REUSE_SEQUENCE_SPAN = 1024;
const ORDERING_CONTEXT_LOGS_MAX_BYTES = 8 * 1024 * 1024;
const ORDERING_CONTEXT_LOG_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const ORDERING_CONTEXTS_MAX_BYTES = 8 * 1024 * 1024;
const ORDERING_CONTEXT_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const ORDERING_CONTEXT_ROW_OVERHEAD_BYTES = 192;
const ORDERING_CONTEXT_LOG_OVERHEAD_BYTES = 128;
const GROUPING_CONTEXT_OVERHEAD_BYTES = 256;

const orderingContexts = new WeakMap<
  DbConnection,
  BoundedMapState<TimelineGroupingContextBucket>
>();

const orderingContextLogs = new WeakMap<
  DbConnection,
  BoundedMapState<TimelineOrderingContextLog>
>();

function estimateOrderingContextRowBytes(
  row: TimelineOrderingContextRow,
): number {
  return (
    ORDERING_CONTEXT_ROW_OVERHEAD_BYTES +
    row.type.length * 2 +
    (row.turnId?.length ?? 0) * 2 +
    (row.parentToolCallId?.length ?? 0) * 2 +
    (row.requestId?.length ?? 0) * 2 +
    (row.clientRequestId?.length ?? 0) * 2
  );
}

function estimateGroupingContextBytes(
  context: TimelineGroupingContext,
): number {
  let bytes = GROUPING_CONTEXT_OVERHEAD_BYTES;
  for (const block of context.turnBlocks) {
    bytes += 96 + block.turnId.length * 2;
  }
  bytes += context.acceptedTurnIds.size * 128;
  bytes += context.clientRequestIdsBySequence.size * 96;
  for (const [requestId, request] of context.clientRequests) {
    bytes +=
      160 +
      requestId.length * 2 +
      (request.acceptedSequences.length + request.requestedSequences.length) *
        8;
  }
  return bytes;
}

function deleteBoundedEntry<TValue extends { bytes: number }>(
  state: BoundedMapState<TValue>,
  key: string,
): TValue | undefined {
  const existing = state.entries.get(key);
  if (existing === undefined) return undefined;
  state.entries.delete(key);
  state.totalBytes -= existing.bytes;
  return existing;
}

function setBoundedEntry<TValue extends { bytes: number }>(
  state: BoundedMapState<TValue>,
  key: string,
  value: TValue,
  maxBytes: number,
  maxEntryBytes: number,
): void {
  deleteBoundedEntry(state, key);
  if (value.bytes > maxEntryBytes) return;
  state.entries.set(key, value);
  state.totalBytes += value.bytes;
  while (
    state.entries.size > GROUPING_CONTEXT_KEY_LIMIT ||
    state.totalBytes > maxBytes
  ) {
    const oldest = state.entries.keys().next();
    if (oldest.done) break;
    deleteBoundedEntry(state, oldest.value);
  }
}

export function clearTimelineOrderingContextCache(db: DbConnection): void {
  orderingContexts.delete(db);
  orderingContextLogs.delete(db);
}

export function getTimelineOrderingContextCacheStats(db: DbConnection): {
  contextBytes: number;
  contextKeys: number;
  logBytes: number;
  logKeys: number;
} {
  const contexts = orderingContexts.get(db);
  const logs = orderingContextLogs.get(db);
  return {
    contextBytes: contexts?.totalBytes ?? 0,
    contextKeys: contexts?.entries.size ?? 0,
    logBytes: logs?.totalBytes ?? 0,
    logKeys: logs?.entries.size ?? 0,
  };
}

export function forgetTimelineGroupingContexts(
  db: DbConnection,
  threadId: string,
): void {
  const contexts = orderingContexts.get(db);
  if (contexts !== undefined) {
    for (const [key, bucket] of contexts.entries) {
      if (bucket.entries[0]?.threadId === threadId) {
        deleteBoundedEntry(contexts, key);
      }
    }
  }
  const logs = orderingContextLogs.get(db);
  if (logs !== undefined) {
    for (const [key, log] of logs.entries) {
      if (log.threadId === threadId) {
        deleteBoundedEntry(logs, key);
      }
    }
  }
}

function sequenceCut(
  rows: readonly TimelineOrderingContextRow[],
  maxSeq: number,
): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.sequence <= maxSeq) low = middle + 1;
    else high = middle;
  }
  return low;
}

function listOrderingContextRows(
  db: DbConnection,
  args: TimelineGroupingContextArgs,
  key: string,
  generation: number,
  dataVersion: number,
): readonly TimelineOrderingContextRow[] {
  let logs = orderingContextLogs.get(db);
  if (logs === undefined) {
    logs = { entries: new Map(), totalBytes: 0 };
    orderingContextLogs.set(db, logs);
  }
  let log = deleteBoundedEntry(logs, key);
  if (
    log === undefined ||
    log.generation !== generation ||
    log.dataVersion !== dataVersion
  ) {
    log = {
      bytes: ORDERING_CONTEXT_LOG_OVERHEAD_BYTES,
      dataVersion,
      generation,
      rows: [],
      threadId: args.threadId,
      throughSequence: args.sequenceStart - 1,
    };
  }
  if (log.throughSequence < args.maxSeq) {
    const appended = listTimelineOrderingContext(db, {
      maxSeq: args.maxSeq,
      sequenceStart: log.throughSequence + 1,
      threadId: args.threadId,
    });
    for (const row of appended) {
      log.rows.push(row);
      log.bytes += estimateOrderingContextRowBytes(row);
    }
    log.throughSequence = args.maxSeq;
  }
  setBoundedEntry(
    logs,
    key,
    log,
    ORDERING_CONTEXT_LOGS_MAX_BYTES,
    ORDERING_CONTEXT_LOG_MAX_ENTRY_BYTES,
  );
  const cut = sequenceCut(log.rows, args.maxSeq);
  return cut === log.rows.length ? log.rows : log.rows.slice(0, cut);
}

function nearestEntry(
  entries: readonly TimelineGroupingContextEntry[],
  maxSeq: number,
  side: "above" | "below",
): TimelineGroupingContextEntry | undefined {
  let nearest: TimelineGroupingContextEntry | undefined;
  for (const entry of entries) {
    const onSide =
      side === "above" ? entry.maxSeq > maxSeq : entry.maxSeq < maxSeq;
    if (
      onSide &&
      Math.abs(entry.maxSeq - maxSeq) <= GROUPING_CONTEXT_REUSE_SEQUENCE_SPAN &&
      (nearest === undefined ||
        Math.abs(entry.maxSeq - maxSeq) < Math.abs(nearest.maxSeq - maxSeq))
    ) {
      nearest = entry;
    }
  }
  return nearest;
}

function findReusableEntry(
  db: DbConnection,
  args: TimelineGroupingContextArgs,
  entries: readonly TimelineGroupingContextEntry[],
): TimelineGroupingContextEntry | undefined {
  const exact = entries.find((entry) => entry.maxSeq === args.maxSeq);
  if (exact !== undefined) return exact;
  for (const side of ["below", "above"] as const) {
    const entry = nearestEntry(entries, args.maxSeq, side);
    if (entry === undefined) continue;
    const changed = hasTimelineGroupingContextChangesInRange(db, {
      afterSequence: Math.min(entry.maxSeq, args.maxSeq),
      threadId: args.threadId,
      throughSequence: Math.max(entry.maxSeq, args.maxSeq),
    });
    if (changed) continue;
    if (side === "below") entry.maxSeq = args.maxSeq;
    return entry;
  }
  return undefined;
}

function buildBucket(
  entries: TimelineGroupingContextEntry[],
): TimelineGroupingContextBucket {
  let bytes = 0;
  const kept: TimelineGroupingContextEntry[] = [];
  for (const entry of entries) {
    if (kept.length >= GROUPING_CONTEXT_ENTRIES_PER_KEY) break;
    if (bytes + entry.bytes > ORDERING_CONTEXT_MAX_ENTRY_BYTES) {
      if (kept.length === 0) break;
      continue;
    }
    kept.push(entry);
    bytes += entry.bytes;
  }
  return { bytes, entries: kept };
}

export function getTimelineGroupingContext(
  db: DbConnection,
  args: TimelineGroupingContextArgs,
): TimelineGroupingContext {
  let cache = orderingContexts.get(db);
  if (cache === undefined) {
    cache = { entries: new Map(), totalBytes: 0 };
    orderingContexts.set(db, cache);
  }
  const key = JSON.stringify([args.threadId, args.sequenceStart]);
  const generation = getThreadEventRewriteGeneration(args.threadId);
  const dataVersion = getDatabaseDataVersion(db);
  const existing = deleteBoundedEntry(cache, key);
  const entries = (existing?.entries ?? []).filter(
    (entry) =>
      entry.generation === generation && entry.dataVersion === dataVersion,
  );
  const reusable = findReusableEntry(db, args, entries);
  if (reusable !== undefined) {
    const bucket = buildBucket([
      reusable,
      ...entries.filter((entry) => entry !== reusable),
    ]);
    if (bucket.entries.length > 0) {
      setBoundedEntry(
        cache,
        key,
        bucket,
        ORDERING_CONTEXTS_MAX_BYTES,
        ORDERING_CONTEXT_MAX_ENTRY_BYTES,
      );
    }
    return reusable.context;
  }
  const context = computeTimelineGroupingContext(
    listOrderingContextRows(db, args, key, generation, dataVersion),
  );
  const entry: TimelineGroupingContextEntry = {
    bytes: estimateGroupingContextBytes(context),
    context,
    dataVersion,
    generation,
    maxSeq: args.maxSeq,
    threadId: args.threadId,
  };
  const bucket = buildBucket([entry, ...entries]);
  if (bucket.entries.length > 0) {
    setBoundedEntry(
      cache,
      key,
      bucket,
      ORDERING_CONTEXTS_MAX_BYTES,
      ORDERING_CONTEXT_MAX_ENTRY_BYTES,
    );
  }
  return context;
}

function clientRequestContext(
  clientRequests: Map<
    string,
    { acceptedSequences: number[]; requestedSequences: number[] }
  >,
  requestId: string,
): { acceptedSequences: number[]; requestedSequences: number[] } {
  let request = clientRequests.get(requestId);
  if (request === undefined) {
    request = { acceptedSequences: [], requestedSequences: [] };
    clientRequests.set(requestId, request);
  }
  return request;
}

function computeTimelineGroupingContext(
  context: readonly TimelineOrderingContextRow[],
): TimelineGroupingContext {
  const turnBlocks = new Map<string, TimelineTurnBlock>();
  const acceptedTurnIds = new Map<string, string>();
  const clientRequestIdsBySequence = new Map<number, string>();
  const clientRequests = new Map<
    string,
    { acceptedSequences: number[]; requestedSequences: number[] }
  >();
  for (const row of context) {
    if (row.type === "client/turn/requested" && row.requestId !== null) {
      clientRequestContext(
        clientRequests,
        row.requestId,
      ).requestedSequences.push(row.sequence);
      clientRequestIdsBySequence.set(row.sequence, row.requestId);
    }
    if (row.turnId === null) continue;
    if (row.type === "turn/input/accepted" && row.clientRequestId !== null) {
      acceptedTurnIds.set(row.clientRequestId, row.turnId);
      clientRequestIdsBySequence.set(row.sequence, row.clientRequestId);
      clientRequestContext(
        clientRequests,
        row.clientRequestId,
      ).acceptedSequences.push(row.sequence);
    }
    if (
      row.type === "turn/started" &&
      row.parentToolCallId === null &&
      !turnBlocks.has(row.turnId)
    ) {
      turnBlocks.set(row.turnId, {
        completionSequence: null,
        startedSequence: row.sequence,
        turnId: row.turnId,
      });
    }
    const block = turnBlocks.get(row.turnId);
    if (
      block !== undefined &&
      row.type === "turn/completed" &&
      block.completionSequence === null
    ) {
      block.completionSequence = row.sequence;
    }
  }
  return {
    acceptedTurnIds,
    clientRequestIdsBySequence,
    clientRequests,
    turnBlocks: [...turnBlocks.values()].sort(
      (left, right) => left.startedSequence - right.startedSequence,
    ),
  };
}
