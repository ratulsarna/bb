import { describe, expect, it } from "vitest";
import { threadScope, turnScope, type ThreadEventType } from "@bb/domain";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import {
  getStoredConversationOutlineProjectionState,
  insertEvents,
} from "../../src/data/events.js";

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "nested-root-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "nested-root-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/nested-root" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "codex",
  });
  return { db, thread };
}

function requestData(
  requestId: string,
  target: { kind: "new-turn" | "thread-start" | "steer"; expectedTurnId?: string },
) {
  return JSON.stringify({
    requestId,
    input: { parts: [{ type: "text", text: "prompt" }] },
    target,
  });
}

function eventRow(
  threadId: string,
  sequence: number,
  type: ThreadEventType,
  opts: {
    data?: string;
    parentToolCallId?: string | null;
    turnId?: string;
  } = {},
) {
  return {
    threadId,
    sequence,
    type,
    scope: opts.turnId === undefined ? threadScope() : turnScope(opts.turnId),
    itemId: null,
    itemKind: null,
    parentToolCallId: opts.parentToolCallId ?? null,
    data: opts.data ?? "{}",
  };
}

describe("acceptedNestedRoot outline projection query", () => {
  it("drives from events_parent_tool_call_thread_parent_sequence_idx", () => {
    const { db, thread } = setup();
    try {
      const captured: Array<{ params: unknown[]; sql: string }> = [];
      const raw = db.$client;
      const originalPrepare = raw.prepare.bind(raw);
      Object.defineProperty(raw, "prepare", {
        configurable: true,
        writable: true,
        value: (source: string) => {
          const stmt = originalPrepare(source);
          const originalGet = stmt.get.bind(stmt);
          stmt.get = (...params: unknown[]) => {
            captured.push({ params, sql: source });
            return originalGet(...params);
          };
          return stmt;
        },
      });
      try {
        expect(
          getStoredConversationOutlineProjectionState(db, {
            classificationSequenceStart: 0,
            sequenceStart: 0,
            summaryCompactionDeltaThreshold: 1_000,
            threadId: thread.id,
          }).includeNestedEvents,
        ).toBe(false);
      } finally {
        Object.defineProperty(raw, "prepare", {
          configurable: true,
          writable: true,
          value: originalPrepare,
        });
      }

      const nestedQuery = captured.find((entry) =>
        entry.sql.includes("nested_start"),
      );
      if (!nestedQuery) {
        throw new Error("Expected acceptedNestedRoot query");
      }
      const plan = db.$client
        .prepare(`EXPLAIN QUERY PLAN ${nestedQuery.sql}`)
        .all(...nestedQuery.params) as Array<{ detail: string }>;
      const planText = plan.map((row) => row.detail).join("\n");
      expect(planText).toContain(
        "SEARCH nested_start USING INDEX events_parent_tool_call_thread_parent_sequence_idx (thread_id=? AND parent_tool_call_id>?)",
      );
      expect(planText).not.toContain("SCAN events");
    } finally {
      db.$client.close();
    }
  });

  it("matches exact semantics across empty, root-only, steered, and multi-event nested turns", () => {
    const { db, thread } = setup();
    try {
      insertEvents(db, noopNotifier, [
        eventRow(thread.id, 1, "client/turn/requested", {
          data: requestData("creq_1", { kind: "thread-start" }),
        }),
        eventRow(thread.id, 2, "turn/started", { turnId: "turn-root-only" }),
        eventRow(thread.id, 3, "turn/input/accepted", {
          turnId: "turn-root-only",
          data: JSON.stringify({ clientRequestId: "creq_1" }),
        }),
      ]);

      const check = (classificationSequenceStart: number) =>
        getStoredConversationOutlineProjectionState(db, {
          classificationSequenceStart,
          sequenceStart: 0,
          summaryCompactionDeltaThreshold: 1_000,
          threadId: thread.id,
        }).includeNestedEvents;

      expect(check(0)).toBe(false);

      insertEvents(db, noopNotifier, [
        eventRow(thread.id, 4, "client/turn/requested", {
          data: requestData("creq_2", { kind: "new-turn" }),
        }),
        eventRow(thread.id, 5, "turn/started", { turnId: "turn-nested" }),
        eventRow(thread.id, 6, "turn/started", {
          turnId: "turn-nested",
          parentToolCallId: "tool-call-1",
        }),
        eventRow(thread.id, 7, "turn/input/accepted", {
          turnId: "turn-nested",
          data: JSON.stringify({ clientRequestId: "creq_2" }),
        }),
        eventRow(thread.id, 8, "client/turn/requested", {
          data: requestData("creq_3", {
            kind: "steer",
            expectedTurnId: "turn-steered",
          }),
        }),
        eventRow(thread.id, 9, "turn/started", { turnId: "turn-steered" }),
        eventRow(thread.id, 10, "turn/started", {
          turnId: "turn-steered",
          parentToolCallId: "tool-call-2",
        }),
        eventRow(thread.id, 11, "turn/input/accepted", {
          turnId: "turn-steered",
          data: JSON.stringify({ clientRequestId: "creq_3" }),
        }),
      ]);

      expect(check(0)).toBe(true);
      expect(check(6)).toBe(true);
      expect(check(7)).toBe(true);
      expect(check(8)).toBe(false);
    } finally {
      db.$client.close();
    }
  });
});
