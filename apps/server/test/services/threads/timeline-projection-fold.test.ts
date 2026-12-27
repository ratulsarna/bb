import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { turnScope } from "@bb/domain";
import {
  createProject,
  createThread,
  getOwnerUserId,
  insertEvents,
  listStoredEventRows,
  noopNotifier,
  upsertHost,
  type DbConnection,
  type StoredEventRow,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import {
  buildThreadTimelineFromEvents,
  startThreadTimelineProjectionFold,
  type ThreadEventWithMeta,
} from "@bb/thread-view";
import {
  clearTimelineProjectionFolds,
  forgetTimelineProjectionFolds,
  keepTimelineProjectionFold,
  readTimelineProjectionFoldCacheSize,
  TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS,
  TIMELINE_PROJECTION_FOLD_MAX_ENTRIES,
  TIMELINE_PROJECTION_FOLD_MAX_EVENTS,
} from "../../../src/services/threads/timeline-projection-fold.js";
import { parseStoredEvent } from "../../../src/services/threads/thread-data.js";

let db: DbConnection;
let turnStartedRow: StoredEventRow;
let turnStartedDecoded: ThreadEventWithMeta;
let templateRow: StoredEventRow;
let templateDecoded: ThreadEventWithMeta;

beforeAll(() => {
  db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "fold-cache-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "fold-cache-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/fold-cache" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "codex",
  });
  insertEvents(db, noopNotifier, [
    {
      data: JSON.stringify({}),
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      providerThreadId: "provider-fold-cache",
      scope: turnScope("turn-1"),
      sequence: 1,
      threadId: thread.id,
      type: "turn/started",
    },
    {
      data: JSON.stringify({
        item: { type: "agentMessage", id: "msg-1", text: "Hello" },
      }),
      itemId: "msg-1",
      itemKind: "agentMessage",
      parentToolCallId: null,
      providerThreadId: "provider-fold-cache",
      scope: turnScope("turn-1"),
      sequence: 2,
      threadId: thread.id,
      type: "item/completed",
    },
  ]);
  const rows = listStoredEventRows(db, { threadId: thread.id });
  turnStartedRow = rows[0]!;
  turnStartedDecoded = {
    event: parseStoredEvent(turnStartedRow),
    meta: {
      createdAt: turnStartedRow.createdAt,
      id: turnStartedRow.id,
      seq: turnStartedRow.sequence,
    },
  };
  templateRow = rows[1]!;
  templateDecoded = {
    event: parseStoredEvent(templateRow),
    meta: {
      createdAt: templateRow.createdAt,
      id: templateRow.id,
      seq: templateRow.sequence,
    },
  };
});

beforeEach(() => {
  clearTimelineProjectionFolds(db);
});

afterAll(() => {
  db.$client.close();
});

function makeSyntheticRows(args: {
  count: number;
  dataCharsPerRow: number;
  threadId: string;
}): { decodedRows: ThreadEventWithMeta[]; rows: StoredEventRow[] } {
  const padded = JSON.stringify({
    item: {
      type: "agentMessage",
      id: "msg",
      text: "x".repeat(Math.max(1, args.dataCharsPerRow - 50)),
    },
  });
  const rows: StoredEventRow[] = [];
  const decodedRows: ThreadEventWithMeta[] = [];
  for (let index = 0; index < args.count; index += 1) {
    const id = `${args.threadId}-row-${index}`;
    const isStart = index === 0;
    const baseRow = isStart ? turnStartedRow : templateRow;
    const baseEvent = isStart
      ? turnStartedDecoded.event
      : templateDecoded.event;
    rows.push({
      ...baseRow,
      data: isStart ? baseRow.data : padded,
      id,
      sequence: index + 1,
      threadId: args.threadId,
    });
    decodedRows.push({
      event: baseEvent,
      meta: {
        createdAt: templateRow.createdAt + index,
        id,
        seq: index + 1,
      },
    });
  }
  return { decodedRows, rows };
}

function keepThread(
  threadId: string,
  rows: StoredEventRow[],
  decodedRows: ThreadEventWithMeta[],
): {
  fold: ReturnType<typeof keepTimelineProjectionFold>;
  foldedEventCount: number;
} {
  const stats = { foldedEventCount: 0 };
  const fold = keepTimelineProjectionFold(db, stats, {
    decodedRows,
    key: `key:${threadId}`,
    rows,
    start: () =>
      startThreadTimelineProjectionFold({
        acceptedClientRequestContext: {
          acceptedClientRequestEvents: [],
          rejectedClientRequestEvents: [],
        },
        events: decodedRows,
        options: {
          completedTurnDisplay: "collapse",
          includeDiagnosticOperations: false,
          includeNestedRows: true,
          isLatestPage: true,
          omitSettledDelegationChildRows: false,
          summarizeShellCommands: true,
          threadName: threadId,
          threadStatus: "active",
          workspaceRoot: null,
        },
      }),
    threadId,
  });
  return { fold, foldedEventCount: stats.foldedEventCount };
}

describe("timeline projection fold cache budgets", () => {
  it("caps retained entries at TIMELINE_PROJECTION_FOLD_MAX_ENTRIES via LRU eviction", () => {
    const keptByThread = new Map<
      string,
      { decodedRows: ThreadEventWithMeta[]; rows: StoredEventRow[] }
    >();
    for (
      let index = 0;
      index < TIMELINE_PROJECTION_FOLD_MAX_ENTRIES + 4;
      index += 1
    ) {
      const threadId = `thr_entry_${index}`;
      const payload = makeSyntheticRows({
        count: 2,
        dataCharsPerRow: 100,
        threadId,
      });
      keptByThread.set(threadId, payload);
      keepThread(threadId, payload.rows, payload.decodedRows);
    }

    const size = readTimelineProjectionFoldCacheSize(db);
    expect(size.entryCount).toBe(TIMELINE_PROJECTION_FOLD_MAX_ENTRIES);

    const newest = keptByThread.get(
      `thr_entry_${TIMELINE_PROJECTION_FOLD_MAX_ENTRIES + 3}`,
    )!;
    expect(
      keepThread(
        `thr_entry_${TIMELINE_PROJECTION_FOLD_MAX_ENTRIES + 3}`,
        newest.rows,
        newest.decodedRows,
      ).foldedEventCount,
    ).toBe(0);

    const oldest = keptByThread.get("thr_entry_0")!;
    expect(
      keepThread("thr_entry_0", oldest.rows, oldest.decodedRows)
        .foldedEventCount,
    ).toBe(2);
  });

  it("evicts oldest folds when retained dataChars exceed TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS", () => {
    const perThreadRows = 20;
    const dataCharsPerRow = Math.ceil(
      TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS / (3 * perThreadRows),
    );
    const threads = Array.from({ length: 8 }, (_unused, index) => {
      const threadId = `thr_bytes_${index}`;
      return {
        threadId,
        ...makeSyntheticRows({
          count: perThreadRows,
          dataCharsPerRow,
          threadId,
        }),
      };
    });

    for (const thread of threads) {
      keepThread(thread.threadId, thread.rows, thread.decodedRows);
    }

    const size = readTimelineProjectionFoldCacheSize(db);
    expect(size.dataChars).toBeLessThanOrEqual(
      TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS,
    );
    expect(size.entryCount).toBeLessThan(threads.length);
    expect(size.entryCount).toBeGreaterThanOrEqual(2);

    const latest = threads.at(-1)!;
    expect(
      keepThread(latest.threadId, latest.rows, latest.decodedRows)
        .foldedEventCount,
    ).toBe(0);

    const oldest = threads[0]!;
    expect(
      keepThread(oldest.threadId, oldest.rows, oldest.decodedRows)
        .foldedEventCount,
    ).toBe(perThreadRows);
  });

  it("evicts oldest folds when retained events exceed TIMELINE_PROJECTION_FOLD_MAX_EVENTS", () => {
    const perThreadEvents = Math.ceil(TIMELINE_PROJECTION_FOLD_MAX_EVENTS / 3);
    const threads = Array.from({ length: 6 }, (_unused, index) => {
      const threadId = `thr_events_${index}`;
      return {
        threadId,
        ...makeSyntheticRows({
          count: perThreadEvents,
          dataCharsPerRow: 80,
          threadId,
        }),
      };
    });

    for (const thread of threads) {
      keepThread(thread.threadId, thread.rows, thread.decodedRows);
    }

    const size = readTimelineProjectionFoldCacheSize(db);
    expect(size.eventCount).toBeLessThanOrEqual(
      TIMELINE_PROJECTION_FOLD_MAX_EVENTS,
    );
    expect(size.entryCount).toBeLessThan(threads.length);
    expect(size.entryCount).toBeGreaterThanOrEqual(2);
  });

  it("does not retain an oversized fold, preserves active folds, and renders identically to cold projection", () => {
    const small = makeSyntheticRows({
      count: 4,
      dataCharsPerRow: 100,
      threadId: "thr_small",
    });
    keepThread("thr_small", small.rows, small.decodedRows);
    const beforeOversized = readTimelineProjectionFoldCacheSize(db);

    const buildTimeline = (
      threadId: string,
      decodedRows: ThreadEventWithMeta[],
      fold?: ReturnType<typeof keepTimelineProjectionFold>,
    ) =>
      buildThreadTimelineFromEvents({
        acceptedClientRequestContext: {
          acceptedClientRequestEvents: [],
          rejectedClientRequestEvents: [],
        },
        contextWindowEvents: [],
        events: decodedRows,
        fold,
        options: {
          completedTurnDisplay: "collapse",
          includeDiagnosticOperations: false,
          includeNestedRows: true,
          isLatestPage: true,
          omitSettledDelegationChildRows: false,
          summarizeShellCommands: true,
          threadName: threadId,
          threadStatus: "active",
          workspaceRoot: null,
        },
      });

    const hugeChars = makeSyntheticRows({
      count: 3,
      dataCharsPerRow:
        Math.ceil(TIMELINE_PROJECTION_FOLD_MAX_DATA_CHARS / 2) + 1_000,
      threadId: "thr_huge_chars",
    });
    const hugeCharsFirst = keepThread(
      "thr_huge_chars",
      hugeChars.rows,
      hugeChars.decodedRows,
    );
    const hugeCharsSecond = keepThread(
      "thr_huge_chars",
      hugeChars.rows,
      hugeChars.decodedRows,
    );
    expect(hugeCharsFirst.foldedEventCount).toBe(3);
    expect(hugeCharsSecond.foldedEventCount).toBe(3);
    expect(
      buildTimeline(
        "thr_huge_chars",
        hugeChars.decodedRows,
        hugeCharsFirst.fold,
      ),
    ).toEqual(buildTimeline("thr_huge_chars", hugeChars.decodedRows));
    expect(
      buildTimeline(
        "thr_huge_chars",
        hugeChars.decodedRows,
        hugeCharsSecond.fold,
      ),
    ).toEqual(buildTimeline("thr_huge_chars", hugeChars.decodedRows));
    expect(readTimelineProjectionFoldCacheSize(db)).toEqual(beforeOversized);

    const hugeEvents = makeSyntheticRows({
      count: TIMELINE_PROJECTION_FOLD_MAX_EVENTS + 1,
      dataCharsPerRow: 80,
      threadId: "thr_huge_events",
    });
    const hugeEventsResult = keepThread(
      "thr_huge_events",
      hugeEvents.rows,
      hugeEvents.decodedRows,
    );
    expect(hugeEventsResult.foldedEventCount).toBe(
      TIMELINE_PROJECTION_FOLD_MAX_EVENTS + 1,
    );
    expect(
      buildTimeline(
        "thr_huge_events",
        hugeEvents.decodedRows,
        hugeEventsResult.fold,
      ),
    ).toEqual(buildTimeline("thr_huge_events", hugeEvents.decodedRows));
    expect(readTimelineProjectionFoldCacheSize(db)).toEqual(beforeOversized);

    expect(
      keepThread("thr_small", small.rows, small.decodedRows).foldedEventCount,
    ).toBe(0);
  });

  it("accurately accounts for forgetTimelineProjectionFolds and clearTimelineProjectionFolds", () => {
    const a = makeSyntheticRows({
      count: 3,
      dataCharsPerRow: 100,
      threadId: "thr_a",
    });
    const b = makeSyntheticRows({
      count: 5,
      dataCharsPerRow: 100,
      threadId: "thr_b",
    });
    keepThread("thr_a", a.rows, a.decodedRows);
    keepThread("thr_b", b.rows, b.decodedRows);
    expect(readTimelineProjectionFoldCacheSize(db).entryCount).toBe(2);
    expect(readTimelineProjectionFoldCacheSize(db).eventCount).toBe(8);

    forgetTimelineProjectionFolds(db, "thr_a");
    expect(readTimelineProjectionFoldCacheSize(db).entryCount).toBe(1);
    expect(readTimelineProjectionFoldCacheSize(db).eventCount).toBe(5);

    clearTimelineProjectionFolds(db);
    expect(readTimelineProjectionFoldCacheSize(db)).toEqual({
      dataChars: 0,
      entryCount: 0,
      eventCount: 0,
    });
  });
});
