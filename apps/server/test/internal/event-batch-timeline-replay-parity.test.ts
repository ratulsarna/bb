import {
  appendDaemonEventsInTransaction,
  deriveStoredEventItemFields,
  type AppendDaemonEventInput,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { turnScope, type ThreadEvent } from "@bb/domain";
import {
  buildThreadTimelineFromEvents,
  buildTimelineViewRows,
} from "@bb/thread-view";
import { describe, expect, it, vi } from "vitest";
import { toThreadEventWithMeta } from "../../src/services/threads/timeline.js";
import { seedThread, seedThreadFixture } from "../helpers/seed.js";
import { createTestAppHarness } from "../helpers/test-app.js";

function toAppendInput(
  threadId: string,
  environmentId: string,
  event: ThreadEvent,
): AppendDaemonEventInput {
  const { scope, type, threadId: _t, ...data } = event;
  const providerThreadId =
    "providerThreadId" in event ? event.providerThreadId : null;
  return {
    threadId,
    environmentId,
    providerThreadId,
    scope,
    type,
    ...deriveStoredEventItemFields(event),
    data: JSON.stringify(data),
  };
}

function normalizeReplayFields(value: unknown, threadId: string): unknown {
  if (typeof value === "string") {
    return value
      .replaceAll(threadId, "<threadId>")
      .replace(/seq-\d+/g, "seq-N");
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeReplayFields(item, threadId));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (
        key === "sequence" ||
        key === "messageSeq" ||
        key === "sourceSeqStart" ||
        key === "sourceSeqEnd" ||
        key === "createdAt" ||
        key === "startedAt" ||
        key === "completedAt" ||
        key === "timestamp"
      ) {
        continue;
      }
      out[key] = normalizeReplayFields(entry, threadId);
    }
    return out;
  }
  return value;
}

function buildInterleavedTurnEvents(
  threadId: string,
  coalesceDeltas: boolean,
): ThreadEvent[] {
  const scope = turnScope("turn-replay-1");
  const providerThreadId = "prov-replay-1";
  const raw: ThreadEvent[] = [
    {
      type: "turn/started",
      threadId,
      providerThreadId,
      scope,
    },
    {
      type: "item/started",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "reasoning",
        id: "reason-1",
        summary: [],
        content: [],
      },
    },
    {
      type: "item/reasoning/summaryTextDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "reason-1",
      delta: "Inspecting ",
    },
    {
      type: "item/reasoning/summaryTextDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "reason-1",
      delta: "repository",
    },
    {
      type: "item/reasoning/textDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "reason-1",
      delta: "Step 1: ",
    },
    {
      type: "item/reasoning/textDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "reason-1",
      delta: "check files.",
    },
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "reasoning",
        id: "reason-1",
        summary: ["Inspecting repository"],
        content: ["Step 1: check files."],
      },
    },
    {
      type: "item/started",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "toolCall",
        id: "tool-1",
        tool: "read_file",
        arguments: { path: "README.md" },
        status: "pending",
      },
    },
    {
      type: "item/toolCall/progress",
      threadId,
      providerThreadId,
      scope,
      itemId: "tool-1",
      message: "reading",
    },
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "toolCall",
        id: "tool-1",
        tool: "read_file",
        arguments: { path: "README.md" },
        status: "completed",
        result: "ok",
      },
    },
    {
      type: "item/started",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "commandExecution",
        id: "cmd-1",
        command: "pnpm test",
        cwd: "/workspace",
        status: "pending",
        approvalStatus: null,
      },
    },
    {
      type: "item/commandExecution/outputDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "cmd-1",
      delta: "stale-a\n",
    },
    {
      type: "item/commandExecution/outputDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "cmd-1",
      delta: "stale-b\n",
    },
    {
      type: "item/commandExecution/outputDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "cmd-1",
      delta: "reset-line-1\n",
      reset: true,
    },
    {
      type: "item/commandExecution/outputDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "cmd-1",
      delta: "reset-line-2\n",
    },
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "commandExecution",
        id: "cmd-1",
        command: "pnpm test",
        cwd: "/workspace",
        status: "completed",
        approvalStatus: null,
        exitCode: 0,
        aggregatedOutput: "reset-line-1\nreset-line-2\n",
      },
    },
    {
      type: "item/started",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "fileChange",
        id: "fc-1",
        changes: [{ path: "src/app.ts", kind: "update" }],
        status: "pending",
        approvalStatus: null,
      },
    },
    {
      type: "item/fileChange/outputDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "fc-1",
      delta: "+line1\n",
    },
    {
      type: "item/fileChange/outputDelta",
      threadId,
      providerThreadId,
      scope,
      itemId: "fc-1",
      delta: "+line2\n",
    },
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "fileChange",
        id: "fc-1",
        changes: [{ path: "src/app.ts", kind: "update" }],
        status: "completed",
        approvalStatus: null,
      },
    },
    {
      type: "item/started",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "plan",
        id: "plan-1",
        text: "",
      },
    },
    {
      type: "item/plan/delta",
      threadId,
      providerThreadId,
      scope,
      itemId: "plan-1",
      delta: "1. Edit\n",
    },
    {
      type: "item/plan/delta",
      threadId,
      providerThreadId,
      scope,
      itemId: "plan-1",
      delta: "2. Test\n",
    },
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "plan",
        id: "plan-1",
        text: "1. Edit\n2. Test\n",
      },
    },
    {
      type: "item/started",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "agentMessage",
        id: "msg-1",
        text: "",
      },
    },
    {
      type: "item/agentMessage/delta",
      threadId,
      providerThreadId,
      scope,
      itemId: "msg-1",
      delta: "All ",
    },
    {
      type: "item/agentMessage/delta",
      threadId,
      providerThreadId,
      scope,
      itemId: "msg-1",
      delta: "checks ",
    },
    {
      type: "item/agentMessage/delta",
      threadId,
      providerThreadId,
      scope,
      itemId: "msg-1",
      delta: "passed.",
    },
    {
      type: "thread/contextWindowUsage/updated",
      threadId,
      providerThreadId,
      scope,
      contextWindowUsage: {
        usedTokens: 4096,
        modelContextWindow: 200_000,
        estimated: false,
      },
    },
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope,
      item: {
        type: "agentMessage",
        id: "msg-1",
        text: "All checks passed.",
      },
    },
    {
      type: "turn/completed",
      threadId,
      providerThreadId,
      scope,
      status: "completed",
    },
  ];

  if (!coalesceDeltas) {
    return raw;
  }

  const coalesced: ThreadEvent[] = [];
  for (const event of raw) {
    const prev = coalesced[coalesced.length - 1];
    if (
      prev !== undefined &&
      prev.type === event.type &&
      (prev.type === "item/agentMessage/delta" ||
        prev.type === "item/reasoning/summaryTextDelta" ||
        prev.type === "item/reasoning/textDelta" ||
        prev.type === "item/plan/delta" ||
        prev.type === "item/fileChange/outputDelta" ||
        prev.type === "item/commandExecution/outputDelta") &&
      prev.itemId === (event as typeof prev).itemId &&
      !(
        event.type === "item/commandExecution/outputDelta" &&
        event.reset === true
      )
    ) {
      coalesced[coalesced.length - 1] = {
        ...prev,
        delta: prev.delta + (event as typeof prev).delta,
      };
      continue;
    }
    coalesced.push(event);
  }
  return coalesced;
}

function replayTimeline(
  db: Parameters<typeof listEvents>[0],
  threadId: string,
  completedTurnDisplay: "collapse" | "flat",
  threadStatus: "active" | "idle",
): {
  timeline: ReturnType<typeof buildThreadTimelineFromEvents>;
  viewRows: ReturnType<typeof buildTimelineViewRows>;
} {
  const rows = listEvents(db, { threadId });
  const events = rows.map((row) => toThreadEventWithMeta(row));
  const timeline = buildThreadTimelineFromEvents({
    acceptedClientRequestContext: {
      acceptedClientRequestEvents: [],
      rejectedClientRequestEvents: [],
    },
    contextWindowEvents: [],
    events,
    options: {
      completedTurnDisplay,
      includeDiagnosticOperations: false,
      includeNestedRows: true,
      isLatestPage: true,
      omitSettledDelegationChildRows: false,
      summarizeShellCommands: true,
      threadName: "replay",
      threadStatus,
      workspaceRoot: "/workspace",
    },
  });
  return {
    timeline,
    viewRows: buildTimelineViewRows(timeline.rows),
  };
}

describe("event batch and delta coalescing ordered timeline replay parity", () => {
  it("produces identical ordered timeline rows for completed and mid-turn streaming replays", async () => {
    const harness = await createTestAppHarness();
    try {
      const baseSeed = seedThreadFixture(harness);
      const coalescedThread = seedThread(harness.deps, {
        projectId: baseSeed.project.id,
        environmentId: baseSeed.environment.id,
        title: "Coalesced Replay Thread",
      });
      const db = harness.db;

      const baseEvents = buildInterleavedTurnEvents(baseSeed.thread.id, false);
      const coalescedEvents = buildInterleavedTurnEvents(
        coalescedThread.id,
        true,
      );
      expect(coalescedEvents.length).toBeLessThan(baseEvents.length);

      const baseStreamingPrefix = baseEvents.slice(0, -2);
      const coalescedStreamingPrefix = coalescedEvents.slice(0, -2);
      const fixedNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
      try {
        for (const event of baseStreamingPrefix) {
          db.transaction(
            (tx) =>
              appendDaemonEventsInTransaction(tx, [
                toAppendInput(
                  baseSeed.thread.id,
                  baseSeed.environment.id,
                  event,
                ),
              ]),
            { behavior: "immediate" },
          );
        }
        db.transaction(
          (tx) =>
            appendDaemonEventsInTransaction(
              tx,
              coalescedStreamingPrefix.map((event) =>
                toAppendInput(
                  coalescedThread.id,
                  baseSeed.environment.id,
                  event,
                ),
              ),
            ),
          { behavior: "immediate" },
        );

        const baseStreaming = replayTimeline(
          db,
          baseSeed.thread.id,
          "flat",
          "active",
        );
        const coalescedStreaming = replayTimeline(
          db,
          coalescedThread.id,
          "flat",
          "active",
        );
        expect(baseStreaming.timeline.rows.length).toBeGreaterThanOrEqual(4);
        expect(
          normalizeReplayFields(
            coalescedStreaming.timeline.rows,
            coalescedThread.id,
          ),
        ).toEqual(
          normalizeReplayFields(
            baseStreaming.timeline.rows,
            baseSeed.thread.id,
          ),
        );
        expect(
          normalizeReplayFields(
            coalescedStreaming.viewRows,
            coalescedThread.id,
          ),
        ).toEqual(
          normalizeReplayFields(baseStreaming.viewRows, baseSeed.thread.id),
        );

        for (const event of baseEvents.slice(-2)) {
          db.transaction(
            (tx) =>
              appendDaemonEventsInTransaction(tx, [
                toAppendInput(
                  baseSeed.thread.id,
                  baseSeed.environment.id,
                  event,
                ),
              ]),
            { behavior: "immediate" },
          );
        }
        db.transaction(
          (tx) =>
            appendDaemonEventsInTransaction(
              tx,
              coalescedEvents
                .slice(-2)
                .map((event) =>
                  toAppendInput(
                    coalescedThread.id,
                    baseSeed.environment.id,
                    event,
                  ),
                ),
            ),
          { behavior: "immediate" },
        );

        for (const display of ["flat", "collapse"] as const) {
          const baseCompleted = replayTimeline(
            db,
            baseSeed.thread.id,
            display,
            "idle",
          );
          const coalescedCompleted = replayTimeline(
            db,
            coalescedThread.id,
            display,
            "idle",
          );
          expect(baseCompleted.timeline.rows.length).toBeGreaterThan(0);
          expect(
            normalizeReplayFields(
              coalescedCompleted.timeline.rows,
              coalescedThread.id,
            ),
          ).toEqual(
            normalizeReplayFields(
              baseCompleted.timeline.rows,
              baseSeed.thread.id,
            ),
          );
          expect(
            normalizeReplayFields(
              coalescedCompleted.viewRows,
              coalescedThread.id,
            ),
          ).toEqual(
            normalizeReplayFields(baseCompleted.viewRows, baseSeed.thread.id),
          );
        }
      } finally {
        nowSpy.mockRestore();
      }
    } finally {
      await harness.cleanup();
    }
  });
});
