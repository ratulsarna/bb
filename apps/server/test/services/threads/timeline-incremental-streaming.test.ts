import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getThread, type DbConnection } from "@bb/db";
import { encodeClientTurnRequestIdNumber, type Thread } from "@bb/domain";
import {
  isThreadTimelineDelta,
  type ThreadTimelineReadResponse,
  type ThreadTimelineResponse,
} from "@bb/server-contract";
import {
  createThreadTimelineWindows,
  type ThreadTimelineWindowRequest,
} from "../../../src/services/threads/thread-timeline-windows.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import {
  appendRows,
  withTestThread,
  type RowSpec,
} from "../../helpers/timeline-cache-fixture.js";

const request: ThreadTimelineWindowRequest = {
  deferContent: true,
  includeNestedRows: false,
  page: { kind: "latest", segmentLimit: 20 },
};

const execution = {
  model: "gpt-5",
  serviceTier: "default",
  reasoningLevel: "medium",
  permissionMode: "full",
  source: "client/turn/requested",
} as const;

let harness: TestAppHarness;

beforeAll(async () => {
  harness = await createTestAppHarness();
});

afterAll(async () => {
  await harness.cleanup();
});

function full(response: ThreadTimelineReadResponse): ThreadTimelineResponse {
  if (isThreadTimelineDelta(response)) {
    throw new Error("Expected full timeline response");
  }
  return response;
}

function readCold(db: DbConnection, threadId: string): ThreadTimelineResponse {
  return full(
    createThreadTimelineWindows({ ...harness.deps, db }).read(
      getThread(db, threadId) as Thread,
      request,
      undefined,
    ),
  );
}

function completedTurnRows(turnIndex: number): RowSpec[] {
  const turnId = `turn-${turnIndex}`;
  const requestId = encodeClientTurnRequestIdNumber({ value: turnIndex + 1 });
  const asstId = `asst-${turnIndex}`;
  return [
    {
      type: "client/turn/requested",
      data: {
        direction: "outbound",
        source: "tell",
        initiator: "user",
        request: { method: "turn/start", params: {} },
        requestId,
        senderThreadId: null,
        input: [{ type: "text", text: `User turn ${turnIndex}`, mentions: [] }],
        target:
          turnIndex === 0 ? { kind: "thread-start" } : { kind: "new-turn" },
        execution,
      },
    },
    { type: "turn/started", turnId },
    {
      type: "turn/input/accepted",
      turnId,
      data: { clientRequestId: requestId },
    },
    {
      type: "item/completed",
      turnId,
      itemId: asstId,
      itemKind: "agentMessage",
      data: {
        item: {
          type: "agentMessage",
          id: asstId,
          text: `Assistant turn ${turnIndex}\n`,
        },
      },
    },
    { type: "turn/completed", turnId, data: { status: "completed" } },
  ];
}

describe("server incremental streaming timeline fast path", () => {
  it("matches cold DB builds byte-for-byte across text, reasoning, command output, and completion while preserving prefix row identity", () => {
    withTestThread((testThread) => {
      const { coldDb, db, thread } = testThread;
      const seedSpecs: RowSpec[] = [];
      for (let i = 0; i < 5; i += 1) {
        seedSpecs.push(...completedTurnRows(i));
      }
      const liveReqId = encodeClientTurnRequestIdNumber({ value: 99 });
      seedSpecs.push(
        {
          type: "client/turn/requested",
          data: {
            direction: "outbound",
            source: "tell",
            initiator: "user",
            request: { method: "turn/start", params: {} },
            requestId: liveReqId,
            senderThreadId: null,
            input: [{ type: "text", text: "Stream me", mentions: [] }],
            target: { kind: "new-turn" },
            execution,
          },
        },
        { type: "turn/started", turnId: "turn-live" },
        {
          type: "turn/input/accepted",
          turnId: "turn-live",
          data: { clientRequestId: liveReqId },
        },
        {
          type: "item/started",
          turnId: "turn-live",
          itemId: "reason-live",
          itemKind: "reasoning",
          data: {
            item: {
              type: "reasoning",
              id: "reason-live",
              summary: [],
              content: [],
            },
          },
        },
      );
      appendRows(testThread, seedSpecs);

      const windows = createThreadTimelineWindows({ ...harness.deps, db });
      const readWarm = () =>
        full(
          windows.read(getThread(db, thread.id) as Thread, request, undefined),
        );

      const initial = readWarm();
      expect(JSON.stringify(initial)).toBe(
        JSON.stringify(readCold(coldDb, thread.id)),
      );

      appendRows(testThread, [
        {
          type: "item/reasoning/summaryTextDelta",
          turnId: "turn-live",
          itemId: "reason-live",
          data: { itemId: "reason-live", delta: "Analyzing stream..." },
        },
      ]);
      const afterReasoning = readWarm();
      expect(JSON.stringify(afterReasoning)).toBe(
        JSON.stringify(readCold(coldDb, thread.id)),
      );
      expect(afterReasoning.rows.length).toBe(initial.rows.length);
      for (let idx = 0; idx < initial.rows.length; idx += 1) {
        expect(afterReasoning.rows[idx]).toBe(initial.rows[idx]);
      }

      appendRows(testThread, [
        {
          type: "item/started",
          turnId: "turn-live",
          itemId: "asst-live",
          itemKind: "agentMessage",
          data: {
            item: { type: "agentMessage", id: "asst-live", text: "" },
          },
        },
        {
          type: "item/agentMessage/delta",
          turnId: "turn-live",
          itemId: "asst-live",
          data: { itemId: "asst-live", delta: "First line\n" },
        },
      ]);
      const firstStream = readWarm();
      expect(JSON.stringify(firstStream)).toBe(
        JSON.stringify(readCold(coldDb, thread.id)),
      );

      const prefixBeforeDelta = firstStream.rows.slice(0, -1);
      for (let i = 0; i < 10; i += 1) {
        appendRows(testThread, [
          {
            type: "item/agentMessage/delta",
            turnId: "turn-live",
            itemId: "asst-live",
            data: { itemId: "asst-live", delta: `Chunk ${i}\n` },
          },
        ]);
        const next = readWarm();
        expect(JSON.stringify(next)).toBe(
          JSON.stringify(readCold(coldDb, thread.id)),
        );
        expect(next.rows.length).toBe(firstStream.rows.length);
        for (let idx = 0; idx < prefixBeforeDelta.length; idx += 1) {
          expect(next.rows[idx]).toBe(prefixBeforeDelta[idx]);
        }
      }

      appendRows(testThread, [
        {
          type: "item/completed",
          turnId: "turn-live",
          itemId: "asst-live",
          itemKind: "agentMessage",
          data: {
            item: {
              type: "agentMessage",
              id: "asst-live",
              text: "First line\nChunk 0\nFinal\n",
            },
          },
        },
        {
          type: "turn/completed",
          turnId: "turn-live",
          data: { status: "completed" },
        },
      ]);
      const completed = readWarm();
      expect(JSON.stringify(completed)).toBe(
        JSON.stringify(readCold(coldDb, thread.id)),
      );
    });
  });
});
