import { describe, expect, it } from "vitest";
import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import {
  advanceIncrementalStreamingTimeline,
  buildThreadTimelineFromEvents,
  buildThreadTimelineFromProjection,
  createIncrementalStreamingTimelineState,
  projectThreadTimelineEvents,
  startThreadTimelineProjectionFold,
  type AcceptedClientRequestContext,
  type ThreadEventWithMeta,
  type ThreadTimelineFromEventsOptions,
} from "../src/index.js";

const EMPTY_CLIENT_REQUEST_CONTEXT: AcceptedClientRequestContext = {
  acceptedClientRequestEvents: [],
  rejectedClientRequestEvents: [],
};

const BASE_OPTIONS: ThreadTimelineFromEventsOptions = {
  completedTurnDisplay: "collapse",
  includeDiagnosticOperations: false,
  includeNestedRows: false,
  isLatestPage: true,
  omitSettledDelegationChildRows: true,
  summarizeShellCommands: true,
  threadName: "Streaming Test Thread",
  threadStatus: "active",
  workspaceRoot: "/repo",
};

const PROVIDER_THREAD_ID = "pt_inc";
const EXECUTION = {
  model: "gpt-5",
  serviceTier: "default",
  reasoningLevel: "medium",
  permissionMode: "full",
  source: "client/turn/requested",
} as const;

function makeMeta(seq: number, createdAt: number) {
  return { id: `evt_${seq}`, seq, createdAt };
}

function makeSeedEvents(): {
  events: ThreadEventWithMeta[];
  nextMeta: () => { id: string; seq: number; createdAt: number };
} {
  let seq = 1;
  let ts = 1_700_000_000_000;
  const nextMeta = () => {
    const currentSeq = seq++;
    ts += 100;
    return makeMeta(currentSeq, ts);
  };
  const threadId = "thr_inc";
  const events: ThreadEventWithMeta[] = [];

  for (let turn = 0; turn < 3; turn += 1) {
    const turnId = `turn_${turn}`;
    const requestId = encodeClientTurnRequestIdNumber({ value: turn + 1 });
    const cmdId = `cmd_${turn}`;
    const asstId = `asst_${turn}`;
    events.push(
      {
        event: {
          type: "client/turn/requested",
          threadId,
          direction: "outbound",
          source: "tell",
          request: { method: "turn/start", params: {} },
          requestId,
          senderThreadId: null,
          scope: { kind: "thread" },
          target: turn === 0 ? { kind: "thread-start" } : { kind: "new-turn" },
          initiator: "user",
          input: [{ type: "text", text: `Prompt ${turn}`, mentions: [] }],
          execution: EXECUTION,
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "turn/started",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "turn/input/accepted",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          clientRequestId: requestId,
          scope: { kind: "turn", turnId },
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "item/started",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          item: {
            type: "commandExecution",
            id: cmdId,
            command: `echo ${turn}`,
            cwd: "/repo",
            status: "pending",
            approvalStatus: null,
          },
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "item/completed",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          item: {
            type: "commandExecution",
            id: cmdId,
            command: `echo ${turn}`,
            cwd: "/repo",
            status: "completed",
            exitCode: 0,
            aggregatedOutput: `ok ${turn}\n`,
            approvalStatus: null,
          },
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "item/completed",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          item: {
            type: "agentMessage",
            id: asstId,
            text: `Answer ${turn}\n`,
          },
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "turn/completed",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          status: "completed",
        },
        meta: nextMeta(),
      },
    );
  }

  const liveTurnId = "turn_live";
  const liveRequestId = encodeClientTurnRequestIdNumber({ value: 99 });
  events.push(
    {
      event: {
        type: "client/turn/requested",
        threadId,
        direction: "outbound",
        source: "tell",
        request: { method: "turn/start", params: {} },
        requestId: liveRequestId,
        senderThreadId: null,
        scope: { kind: "thread" },
        target: { kind: "new-turn" },
        initiator: "user",
        input: [{ type: "text", text: "Live prompt", mentions: [] }],
        execution: EXECUTION,
      },
      meta: nextMeta(),
    },
    {
      event: {
        type: "turn/started",
        threadId,
        providerThreadId: PROVIDER_THREAD_ID,
        scope: { kind: "turn", turnId: liveTurnId },
      },
      meta: nextMeta(),
    },
    {
      event: {
        type: "turn/input/accepted",
        threadId,
        providerThreadId: PROVIDER_THREAD_ID,
        clientRequestId: liveRequestId,
        scope: { kind: "turn", turnId: liveTurnId },
      },
      meta: nextMeta(),
    },
  );

  return { events, nextMeta };
}

function buildCold(
  events: ThreadEventWithMeta[],
  options: ThreadTimelineFromEventsOptions = BASE_OPTIONS,
) {
  return buildThreadTimelineFromEvents({
    acceptedClientRequestContext: EMPTY_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events,
    options,
  });
}

function buildInitialState(
  events: ThreadEventWithMeta[],
  options: ThreadTimelineFromEventsOptions = BASE_OPTIONS,
) {
  const fold = startThreadTimelineProjectionFold({
    acceptedClientRequestContext: EMPTY_CLIENT_REQUEST_CONTEXT,
    events,
    options,
  });
  const projection = projectThreadTimelineEvents({
    acceptedClientRequestContext: EMPTY_CLIENT_REQUEST_CONTEXT,
    events,
    fold,
    options,
  });
  const result = buildThreadTimelineFromProjection({
    acceptedClientRequestContext: EMPTY_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events,
    options,
    projection,
  });
  return createIncrementalStreamingTimelineState({ fold, options, result });
}

describe("incremental streaming timeline tail patch", () => {
  it("matches cold build byte-for-byte across assistant text deltas and preserves prefix row references", () => {
    const { events, nextMeta } = makeSeedEvents();
    const threadId = "thr_inc";
    const turnId = "turn_live";
    events.push({
      event: {
        type: "item/started",
        threadId,
        providerThreadId: PROVIDER_THREAD_ID,
        scope: { kind: "turn", turnId },
        item: { type: "agentMessage", id: "asst_live", text: "" },
      },
      meta: nextMeta(),
    });

    const state = buildInitialState(events);
    const initialRows = state.result.rows;

    const deltas = [
      "Partial without newline",
      " still no newline",
      "\nSecond line",
      " continues\n",
      "",
      "Third line\n",
    ];
    for (const delta of deltas) {
      const entry: ThreadEventWithMeta = {
        event: {
          type: "item/agentMessage/delta",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          itemId: "asst_live",
          delta,
        },
        meta: nextMeta(),
      };
      events.push(entry);
      const patched = advanceIncrementalStreamingTimeline(state, [entry]);
      expect(patched).not.toBeNull();
      expect(JSON.stringify(patched)).toBe(JSON.stringify(buildCold(events)));
      for (let i = 0; i < initialRows.length; i += 1) {
        expect(patched!.rows[i]).toBe(initialRows[i]);
      }
    }
  });

  it("matches cold build across reasoning deltas without cloning rows", () => {
    const { events, nextMeta } = makeSeedEvents();
    const threadId = "thr_inc";
    const turnId = "turn_live";
    events.push({
      event: {
        type: "item/started",
        threadId,
        providerThreadId: PROVIDER_THREAD_ID,
        scope: { kind: "turn", turnId },
        item: {
          type: "reasoning",
          id: "reason_live",
          summary: [],
          content: [],
        },
      },
      meta: nextMeta(),
    });

    const state = buildInitialState(events);
    const baselineRows = state.result.rows;

    const reasoningEvents: ThreadEventWithMeta[] = [
      {
        event: {
          type: "item/reasoning/summaryTextDelta",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          itemId: "reason_live",
          delta: "Planning step 1. ",
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "item/reasoning/textDelta",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          itemId: "reason_live",
          delta: "Checking files.",
        },
        meta: nextMeta(),
      },
    ];

    for (const entry of reasoningEvents) {
      events.push(entry);
      const patched = advanceIncrementalStreamingTimeline(state, [entry]);
      expect(patched).not.toBeNull();
      expect(patched!.rows).toBe(baselineRows);
      expect(JSON.stringify(patched)).toBe(JSON.stringify(buildCold(events)));
    }
  });

  it("matches cold build across command output deltas and tool call progress", () => {
    const { events, nextMeta } = makeSeedEvents();
    const threadId = "thr_inc";
    const turnId = "turn_live";
    events.push({
      event: {
        type: "item/started",
        threadId,
        providerThreadId: PROVIDER_THREAD_ID,
        scope: { kind: "turn", turnId },
        item: {
          type: "commandExecution",
          id: "cmd_live",
          command: "pnpm test",
          cwd: "/repo",
          status: "pending",
          approvalStatus: null,
        },
      },
      meta: nextMeta(),
    });

    let state = buildInitialState(events);
    const prefixLength = state.result.rows.length - 1;
    const prefixSnapshot = state.result.rows.slice(0, prefixLength);

    const cmdDeltas: ThreadEventWithMeta[] = [
      {
        event: {
          type: "item/commandExecution/outputDelta",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          itemId: "cmd_live",
          delta: "line 1\n",
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "item/commandExecution/outputDelta",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          itemId: "cmd_live",
          delta: "partial",
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "item/commandExecution/outputDelta",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          itemId: "cmd_live",
          delta: "reset output\n",
          reset: true,
        },
        meta: nextMeta(),
      },
    ];

    for (const entry of cmdDeltas) {
      events.push(entry);
      const patched = advanceIncrementalStreamingTimeline(state, [entry]);
      expect(patched).not.toBeNull();
      expect(JSON.stringify(patched)).toBe(JSON.stringify(buildCold(events)));
      for (let i = 0; i < prefixLength; i += 1) {
        expect(patched!.rows[i]).toBe(prefixSnapshot[i]);
      }
    }

    events.push({
      event: {
        type: "item/started",
        threadId,
        providerThreadId: PROVIDER_THREAD_ID,
        scope: { kind: "turn", turnId },
        item: {
          type: "toolCall",
          id: "tool_live",
          tool: "search_docs",
          arguments: { q: "streaming" },
          status: "pending",
        },
      },
      meta: nextMeta(),
    });
    state = buildInitialState(events);
    const toolProgress: ThreadEventWithMeta = {
      event: {
        type: "item/toolCall/progress",
        threadId,
        providerThreadId: PROVIDER_THREAD_ID,
        scope: { kind: "turn", turnId },
        itemId: "tool_live",
        message: "Indexed 42 files",
      },
      meta: nextMeta(),
    };
    events.push(toolProgress);
    const patchedTool = advanceIncrementalStreamingTimeline(state, [
      toolProgress,
    ]);
    expect(patchedTool).not.toBeNull();
    expect(JSON.stringify(patchedTool)).toBe(JSON.stringify(buildCold(events)));
  });

  it("falls back cleanly to null on completion, errors, new turns, and out-of-order events", () => {
    const { events, nextMeta } = makeSeedEvents();
    const threadId = "thr_inc";
    const turnId = "turn_live";
    events.push(
      {
        event: {
          type: "item/started",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          item: { type: "agentMessage", id: "asst_live", text: "" },
        },
        meta: nextMeta(),
      },
      {
        event: {
          type: "item/agentMessage/delta",
          threadId,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: { kind: "turn", turnId },
          itemId: "asst_live",
          delta: "Line 1\n",
        },
        meta: nextMeta(),
      },
    );

    const completionState = buildInitialState(events);
    expect(
      advanceIncrementalStreamingTimeline(completionState, [
        {
          event: {
            type: "item/completed",
            threadId,
            providerThreadId: PROVIDER_THREAD_ID,
            scope: { kind: "turn", turnId },
            item: { type: "agentMessage", id: "asst_live", text: "Line 1\n" },
          },
          meta: nextMeta(),
        },
      ]),
    ).toBeNull();

    const turnCompletedState = buildInitialState(events);
    expect(
      advanceIncrementalStreamingTimeline(turnCompletedState, [
        {
          event: {
            type: "turn/completed",
            threadId,
            providerThreadId: PROVIDER_THREAD_ID,
            scope: { kind: "turn", turnId },
            status: "completed",
          },
          meta: nextMeta(),
        },
      ]),
    ).toBeNull();

    const errorState = buildInitialState(events);
    expect(
      advanceIncrementalStreamingTimeline(errorState, [
        {
          event: {
            type: "provider/error",
            threadId,
            providerThreadId: PROVIDER_THREAD_ID,
            scope: { kind: "turn", turnId },
            message: "Network timeout",
          },
          meta: nextMeta(),
        },
      ]),
    ).toBeNull();

    const rewindState = buildInitialState(events);
    expect(
      advanceIncrementalStreamingTimeline(rewindState, [
        {
          event: {
            type: "item/agentMessage/delta",
            threadId,
            providerThreadId: PROVIDER_THREAD_ID,
            scope: { kind: "turn", turnId },
            itemId: "asst_live",
            delta: "Rewound\n",
          },
          meta: makeMeta(1, 1_700_000_999_000),
        },
      ]),
    ).toBeNull();
  });
});
