import { describe, expect, it, vi } from "vitest";
import { threadScope, turnScope, type Thread } from "@bb/domain";
import {
  createProject,
  createThread,
  deleteThreadEventSuffixInTransaction,
  getLatestStoredConversationOutlineSequence,
  getThread,
  getThreadConversationOutlineRecord,
  insertEvents,
  noopNotifier,
  threads,
  upsertHost,
  type SlowDbQueryLogFields,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { eq } from "drizzle-orm";
import {
  buildThreadConversationOutline,
  buildThreadTimelineWithProfile,
  getThreadMessage,
  loadThreadConversationOutline,
} from "../../../src/services/threads/timeline.js";
import {
  clearStoredEventDecodeCache,
  readStoredEventDecodeCacheSize,
  setStoredEventDecodeCacheFreezeForTesting,
} from "../../../src/services/threads/stored-event-decode-cache.js";
import * as threadData from "../../../src/services/threads/thread-data.js";

function setup(status: Thread["status"] = "starting") {
  const queries: SlowDbQueryLogFields[] = [];
  const db = createMigratedConnection({
    slowQueryThresholdMs: 0,
    slowQueryLogger: {
      info(fields) {
        queries.push(fields);
      },
    },
  });
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "codex",
    status,
  });
  return { db, queries, thread };
}

describe("thread conversation outline performance", () => {
  it("bounds previews while preserving whitespace normalization and Unicode", () => {
    const { db, thread } = setup();
    const cases = [
      { text: " \t\r\n\u00a0\ufeff", preview: "" },
      { text: "  Hello\t\nworld \u00a0!  ", preview: "Hello world !" },
      { text: "x".repeat(199) + " 😀tail", preview: "x".repeat(199) },
      { text: "x".repeat(199) + "😀tail", preview: "x".repeat(199) },
      { text: "x".repeat(198) + "😀tail", preview: "x".repeat(198) + "😀" },
      { text: "\n".repeat(1_000) + "Hello", preview: "Hello" },
      {
        text: " ".repeat(201) + "x".repeat(198) + "😀tail",
        preview: "x".repeat(198) + "😀",
      },
      { text: "Hello" + " ".repeat(1_000) + "world", preview: "Hello world" },
      { text: "word ".repeat(100_000), preview: "word ".repeat(40).trimEnd() },
    ];
    insertEvents(
      db,
      noopNotifier,
      cases.map(({ text }, index) => ({
        threadId: thread.id,
        sequence: index + 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ text }),
      })),
    );

    const outline = buildThreadConversationOutline(db, thread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: cases.length,
    });

    expect(outline.items.map((item) => item.preview)).toEqual(
      cases.map(({ preview }) => preview),
    );
    db.$client.close();
  });

  it("loads an exact materialized stable outline without event history", () => {
    const { db, queries, thread } = setup("idle");
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ text: "Persisted response" }),
      },
    ]);
    const outlineSequence = getLatestStoredConversationOutlineSequence(db, {
      threadId: thread.id,
    });
    const first = loadThreadConversationOutline(db, thread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 1,
      outlineSequence,
    });
    queries.length = 0;

    const second = loadThreadConversationOutline(db, thread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 2,
      outlineSequence,
    });

    expect(second).toEqual({ items: first.items, maxSeq: 2 });
    expect(queries.some((query) => query.sql.includes('from "events"'))).toBe(
      false,
    );
    expect(
      queries.some((query) =>
        query.sql.includes('from "thread_conversation_outlines"'),
      ),
    ).toBe(true);
    db.$client.close();
  });

  it("rejects materialized outlines after metadata changes and rewinds", () => {
    const { db, queries, thread } = setup("idle");
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ text: "Original response" }),
      },
    ]);
    loadThreadConversationOutline(db, thread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 1,
      outlineSequence: 1,
    });
    db.update(threads)
      .set({ title: "Renamed thread" })
      .where(eq(threads.id, thread.id))
      .run();
    const renamedThread = getThread(db, thread.id);
    if (renamedThread === null) {
      throw new Error("Expected renamed thread");
    }
    queries.length = 0;

    loadThreadConversationOutline(db, renamedThread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 1,
      outlineSequence: 1,
    });

    expect(queries.some((query) => query.sql.includes('from "events"'))).toBe(
      true,
    );
    db.transaction((tx) =>
      deleteThreadEventSuffixInTransaction(tx, {
        cutoffSequence: 1,
        oldMaxSequence: 1,
        threadId: thread.id,
      }),
    );
    queries.length = 0;

    const rewound = loadThreadConversationOutline(db, renamedThread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 0,
      outlineSequence: 0,
    });

    expect(rewound).toEqual({ items: [], maxSeq: 0 });
    expect(queries.some((query) => query.sql.includes('from "events"'))).toBe(
      true,
    );
    db.$client.close();
  });

  it("does not materialize active thread revisions", () => {
    const { db, thread } = setup("active");
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ text: "Live response" }),
      },
    ]);

    loadThreadConversationOutline(db, thread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 1,
      outlineSequence: 1,
    });

    expect(getThreadConversationOutlineRecord(db, thread.id)).toBeNull();
    db.$client.close();
  });

  it("selects only events that can produce conversation rows", () => {
    const { db, queries, thread } = setup();
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ text: "Visible response" }),
      },
      {
        threadId: thread.id,
        sequence: 2,
        type: "item/completed",
        scope: turnScope("turn-1"),
        providerThreadId: "provider-thread-1",
        itemId: "command-1",
        itemKind: "commandExecution",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            id: "command-1",
            type: "commandExecution",
            command: "printf noise",
            cwd: "/tmp/test",
            status: "completed",
            approvalStatus: null,
            aggregatedOutput: "Timeline-only noise",
            exitCode: 0,
          },
        }),
      },
    ]);
    queries.length = 0;

    const outline = buildThreadConversationOutline(db, thread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 2,
    });

    expect(outline.items).toEqual([
      expect.objectContaining({ preview: "Visible response" }),
    ]);
    const eventSelectQueries = queries.filter((query) =>
      query.sql.includes('"events"."type" in'),
    );
    expect(eventSelectQueries).toHaveLength(1);
    expect(eventSelectQueries[0]?.sql).toContain('"events"."type" in');
    expect(eventSelectQueries[0]?.sql).not.toContain('"events"."type" not in');
    db.$client.close();
  });

  it("preserves errored-turn conversation visibility", () => {
    const { db, thread } = setup();
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-1"),
        providerThreadId: "provider-thread-1",
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({}),
      },
      {
        threadId: thread.id,
        sequence: 2,
        type: "item/completed",
        scope: turnScope("turn-1"),
        providerThreadId: "provider-thread-1",
        itemId: "message-1",
        itemKind: "agentMessage",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            id: "message-1",
            type: "agentMessage",
            text: "Failed answer collapsed behind the turn summary",
          },
        }),
      },
      {
        threadId: thread.id,
        sequence: 3,
        type: "provider/error",
        scope: turnScope("turn-1"),
        providerThreadId: "provider-thread-1",
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ message: "Provider failed" }),
      },
      {
        threadId: thread.id,
        sequence: 4,
        type: "turn/completed",
        scope: turnScope("turn-1"),
        providerThreadId: "provider-thread-1",
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ status: "failed" }),
      },
    ]);

    const outline = buildThreadConversationOutline(db, thread, {
      completedTurnDisplay: "collapse",
      includeClearedContextHistory: false,
      maxSeq: 4,
    });

    expect(outline.items).toEqual([]);
    db.$client.close();
  });

  it("reuses decodeStoredEventRowCached across outline and message builds without mutating cached events", () => {
    const { db, thread } = setup("active");
    setStoredEventDecodeCacheFreezeForTesting(true);
    const parseSpy = vi.spyOn(threadData, "parseStoredEvent");
    try {
      insertEvents(db, noopNotifier, [
        {
          threadId: thread.id,
          sequence: 1,
          type: "system/manager/user_message",
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({ text: "First prompt" }),
        },
        {
          threadId: thread.id,
          sequence: 2,
          type: "turn/started",
          scope: turnScope("turn-1"),
          providerThreadId: "provider-thread-1",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({}),
        },
        {
          threadId: thread.id,
          sequence: 3,
          type: "item/completed",
          scope: turnScope("turn-1"),
          providerThreadId: "provider-thread-1",
          itemId: "msg-1",
          itemKind: "agentMessage",
          parentToolCallId: null,
          data: JSON.stringify({
            item: {
              id: "msg-1",
              type: "agentMessage",
              text: "First assistant response",
            },
          }),
        },
        {
          threadId: thread.id,
          sequence: 4,
          type: "turn/completed",
          scope: turnScope("turn-1"),
          providerThreadId: "provider-thread-1",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({ status: "completed" }),
        },
      ]);

      buildThreadTimelineWithProfile(db, thread, {
        completedTurnDisplay: "collapse",
        compactionOfferEnabled: false,
        eventBudget: 100,
        extensionStateKinds: [],
        includeClearedContextHistory: false,
        includeDiagnosticOperations: false,
        includeNestedRows: true,
        maxInlineOutputChars: null,
        maxSeq: 4,
        page: { kind: "latest", segmentLimit: 20 },
        summarizeShellCommands: true,
      });
      expect(readStoredEventDecodeCacheSize(db).entryCount).toBeGreaterThan(0);

      parseSpy.mockClear();
      const cachedOutline = buildThreadConversationOutline(db, thread, {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        maxSeq: 4,
      });
      const cachedMessage = getThreadMessage(db, thread, {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        maxSeq: 4,
        seq: 1,
        before: 0,
        after: 1,
      });
      expect(parseSpy).not.toHaveBeenCalled();

      clearStoredEventDecodeCache(db);
      const freshOutline = buildThreadConversationOutline(db, thread, {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        maxSeq: 4,
      });
      const freshMessage = getThreadMessage(db, thread, {
        completedTurnDisplay: "collapse",
        includeClearedContextHistory: false,
        maxSeq: 4,
        seq: 1,
        before: 0,
        after: 1,
      });
      expect(parseSpy).toHaveBeenCalled();
      expect(cachedOutline).toEqual(freshOutline);
      expect(cachedMessage).toEqual(freshMessage);
    } finally {
      parseSpy.mockRestore();
      setStoredEventDecodeCacheFreezeForTesting(false);
      db.$client.close();
    }
  });
});
