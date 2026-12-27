import { describe, expect, it, vi } from "vitest";
import { turnScope, type ThreadEventRow } from "@bb/domain";
import {
  buildThreadTimelineFromEvents,
  resumeEventProjectionFold,
  startThreadTimelineProjectionFold,
  type ThreadEventWithMeta,
} from "../src/index.js";
import {
  buildEventProjection,
  finishEventProjectionFold,
  startEventProjectionFold,
} from "../src/build-event-projection.js";
import { getProjectionEntryMessages } from "../src/event-projection-flatten.js";
import type {
  BuildEventProjectionOptions,
  EventProjection,
  EventProjectionMessage,
} from "../src/event-projection-types.js";
import { collectItemRecordMessages } from "../src/item-record-messages.js";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import {
  createTimelineEventFactory,
  fromRows,
} from "./timeline-test-harness.js";

const options = {
  completedTurnDisplay: "collapse",
  includeDiagnosticOperations: false,
  includeNestedRows: true,
  isLatestPage: true,
  omitSettledDelegationChildRows: false,
  summarizeShellCommands: true,
  threadName: "",
  threadStatus: "active",
  workspaceRoot: null,
} as const;

function build(
  events: ThreadEventWithMeta[],
  fold?: ReturnType<typeof startThreadTimelineProjectionFold>,
) {
  return buildThreadTimelineFromEvents({
    acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events,
    fold,
    options,
  });
}

type FirstTurnEnd = "completed" | "interrupted" | "interrupted-settled";

function streamingTurn(firstTurnEnd: FirstTurnEnd): {
  events: ThreadEventWithMeta[];
  resumableFrom: number;
} {
  const event = createTimelineEventFactory({ threadId: "thread-1" });
  const rows: ThreadEventRow[] = [
    event.turnStarted({ turnId: "turn-1" }),
    event.commandStarted({
      command: "ls",
      itemId: "command-1",
      turnId: "turn-1",
    }),
    event.commandOutputDelta({
      delta: "a\n",
      itemId: "command-1",
      turnId: "turn-1",
    }),
    ...(firstTurnEnd === "interrupted-settled"
      ? [
          event.commandCompleted({
            aggregatedOutput: "a\n",
            command: "ls",
            exitCode: 0,
            itemId: "command-1",
            turnId: "turn-1",
          }),
        ]
      : []),
    event.turnCompleted({
      status: firstTurnEnd === "completed" ? "completed" : "interrupted",
      turnId: "turn-1",
    }),
    event.turnStarted({ turnId: "turn-2" }),
  ];
  const resumableFrom = rows.length;
  rows.push(
    event.reasoningStarted({ itemId: "reasoning-2", turnId: "turn-2" }),
    event.reasoningDelta({
      delta: "Thinking",
      itemId: "reasoning-2",
      turnId: "turn-2",
    }),
    event.assistantDelta({
      delta: "Hello",
      itemId: "assistant-2",
      turnId: "turn-2",
    }),
    event.commandStarted({
      command: "pnpm test",
      itemId: "command-2",
      turnId: "turn-2",
    }),
    event.commandOutputDelta({
      delta: "ok\n",
      itemId: "command-2",
      turnId: "turn-2",
    }),
    event.commandOutputDelta({
      delta: "done\n",
      itemId: "command-1",
      turnId: "turn-1",
    }),
    event.commandCompleted({
      aggregatedOutput: "ok\n",
      command: "pnpm test",
      exitCode: 0,
      itemId: "command-2",
      turnId: "turn-2",
    }),
    event.assistantDelta({
      delta: " world",
      itemId: "assistant-2",
      turnId: "turn-2",
    }),
    event.commandStarted({
      command: "sleep 9",
      itemId: "command-3",
      turnId: "turn-2",
    }),
  );
  return { events: fromRows(rows), resumableFrom };
}

describe("event projection fold", () => {
  it.each([
    { firstTurnEnd: "completed", label: "completed earlier turn" },
    { firstTurnEnd: "interrupted", label: "interrupted earlier turn" },
    {
      firstTurnEnd: "interrupted-settled",
      label: "interrupted earlier turn with nothing pending",
    },
  ] as const)(
    "matches a cold build after every resumed event ($label)",
    ({ firstTurnEnd }) => {
      const { events, resumableFrom } = streamingTurn(firstTurnEnd);
      for (let start = resumableFrom; start < events.length; start += 1) {
        const fold = startThreadTimelineProjectionFold({
          acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
          events: events.slice(0, start),
          options,
        });
        expect(build(events.slice(0, start), fold)).toEqual(
          build(events.slice(0, start)),
        );
        for (let end = start + 1; end <= events.length; end += 1) {
          expect(
            resumeEventProjectionFold(fold, events.slice(end - 1, end)),
          ).toBe(true);
          const cold = build(events.slice(0, end));
          expect(build(events.slice(0, end), fold), `${start}..${end}`).toEqual(
            cold,
          );
          expect(build(events.slice(0, end), fold)).toEqual(cold);
        }
      }
    },
  );

  it("finishes without deep-copying the fold once an interrupted turn has nothing pending", () => {
    const { events, resumableFrom } = streamingTurn("interrupted-settled");
    const fold = startThreadTimelineProjectionFold({
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events: events.slice(0, resumableFrom),
      options,
    });
    expect(resumeEventProjectionFold(fold, events.slice(resumableFrom))).toBe(
      true,
    );
    const clone = vi.spyOn(globalThis, "structuredClone");
    try {
      expect(build(events, fold)).toEqual(build(events));
      expect(clone).not.toHaveBeenCalled();
    } finally {
      clone.mockRestore();
    }
  });

  it("refuses events that change the fold's request and turn lookups", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const events = fromRows([
      event.turnStarted({ turnId: "turn-1" }),
      event.assistantDelta({
        delta: "Hi",
        itemId: "assistant-1",
        turnId: "turn-1",
      }),
    ]);
    const fold = startThreadTimelineProjectionFold({
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events,
      options,
    });
    const [nextTurn] = fromRows([event.turnStarted({ turnId: "turn-2" })]);
    expect(resumeEventProjectionFold(fold, [nextTurn!])).toBe(false);
    expect(resumeEventProjectionFold(fold, [events[0]!])).toBe(false);
    expect(fold.events).toHaveLength(2);
  });

  it("never calls structuredClone when finishing interrupted or idle folds", () => {
    const { events, resumableFrom } = streamingTurn("interrupted");
    const activeFold = startThreadTimelineProjectionFold({
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events: events.slice(0, resumableFrom),
      options,
    });
    expect(
      resumeEventProjectionFold(activeFold, events.slice(resumableFrom)),
    ).toBe(true);

    const idleOptions: BuildEventProjectionOptions = {
      includeDiagnosticOperations: false,
      threadName: "",
      threadStatus: "idle",
      turnMessageDetail: "full",
    };
    const idleFold = startEventProjectionFold(events, idleOptions);

    const clone = vi.spyOn(globalThis, "structuredClone");
    try {
      expect(build(events, activeFold)).toEqual(build(events));
      expect(finishEventProjectionFold(idleFold, events)).toEqual(
        buildEventProjection(events, idleOptions),
      );
      expect(clone).not.toHaveBeenCalled();
    } finally {
      clone.mockRestore();
    }
  });

  it("keeps fold state and previous projections immutable across repeated finish and resume calls", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const initialRows: ThreadEventRow[] = [
      event.threadProvisioning({
        provisioningId: "prov-1",
        environmentId: "env-1",
        status: "failed",
        entries: [],
      }),
      event.systemError({
        code: "thread_provisioning_failed",
        message: "Provisioning failed",
        detail: "disk full",
      }),
      event.turnStarted({ turnId: "turn-1" }),
      event.commandStarted({
        command: "sleep 10",
        itemId: "cmd-1",
        turnId: "turn-1",
      }),
      event.fileChangeStarted({
        itemId: "edit-1",
        turnId: "turn-1",
        changes: [{ path: "src/a.ts", kind: "update" }],
      }),
      event.permissionGrantLifecycle({
        interactionId: "perm-1",
        itemId: "cmd-1",
        providerRequestId: "req-1",
        turnId: "turn-1",
      }),
      event.turnCompleted({
        status: "interrupted",
        turnId: "turn-1",
      }),
      event.turnStarted({ turnId: "turn-2" }),
      event.contextCompactionStarted({
        itemId: "compact-1",
        turnId: "turn-2",
      }),
    ];
    const initialEvents = fromRows(initialRows);
    const activeOptions: BuildEventProjectionOptions = {
      includeDiagnosticOperations: false,
      threadName: "Thread",
      threadStatus: "active",
      turnMessageDetail: "full",
    };

    const fold = startEventProjectionFold(initialEvents, activeOptions);
    const foldSnapshotBefore = structuredClone({
      messages: fold.state.messages,
      pendingFinalizationByTurnId: fold.state.pendingFinalizationByTurnId,
    });

    const firstProjection = finishEventProjectionFold(fold, initialEvents);
    const firstProjectionSnapshot = structuredClone(firstProjection);
    expect(firstProjection).toEqual(
      buildEventProjection(initialEvents, activeOptions),
    );
    expect({
      messages: fold.state.messages,
      pendingFinalizationByTurnId: fold.state.pendingFinalizationByTurnId,
    }).toEqual(foldSnapshotBefore);

    const secondProjection = finishEventProjectionFold(fold, initialEvents);
    expect(secondProjection).toEqual(firstProjectionSnapshot);

    const resumedRows: ThreadEventRow[] = [
      ...initialRows,
      event.contextCompactionCompleted({
        itemId: "compact-1",
        turnId: "turn-2",
      }),
      event.assistantCompleted({
        itemId: "asst-2",
        text: "Recovered",
        turnId: "turn-2",
      }),
    ];
    const resumedEvents = fromRows(resumedRows);
    expect(
      resumeEventProjectionFold(
        fold,
        resumedEvents.slice(initialEvents.length),
      ),
    ).toBe(true);

    expect(firstProjection).toEqual(firstProjectionSnapshot);

    const thirdProjection = finishEventProjectionFold(fold, resumedEvents);
    expect(thirdProjection).toEqual(
      buildEventProjection(resumedEvents, activeOptions),
    );
  });

  it("does not mutate deeply frozen fold state or cached item messages across all 20 message kinds", () => {
    const { initialEvents } = buildAllKindsEvents();
    for (const threadStatus of ["active", "idle"] as const) {
      const projectionOptions: BuildEventProjectionOptions = {
        includeDiagnosticOperations: false,
        threadName: "Freeze test",
        threadStatus,
        turnMessageDetail: "full",
      };
      const fold = startEventProjectionFold(initialEvents, projectionOptions);
      collectItemRecordMessages(fold.state.items, threadStatus !== "active");

      deepFreeze(fold.state.messages);
      for (const record of fold.state.items.records) {
        if (record.formatted !== null) {
          deepFreeze(record.formatted.messages);
        }
      }
      for (const value of fold.state.pendingFinalizationByTurnId.values()) {
        deepFreeze(value);
      }

      const first = finishEventProjectionFold(fold, initialEvents);
      const second = finishEventProjectionFold(fold, initialEvents);
      const cold = buildEventProjection(initialEvents, projectionOptions);

      expect(first).toEqual(cold);
      expect(second).toEqual(cold);
      expect(collectProjectionMessageKinds(first)).toEqual(
        ALL_EVENT_PROJECTION_MESSAGE_KINDS,
      );
    }
  });

  it("preserves deeply frozen projections across repeated resume and finish cycles for all 20 message kinds", () => {
    const { initialEvents, resumedEvents } = buildAllKindsEvents();
    const activeOptions: BuildEventProjectionOptions = {
      includeDiagnosticOperations: false,
      threadName: "Resume freeze test",
      threadStatus: "active",
      turnMessageDetail: "full",
    };

    const fold = startEventProjectionFold(initialEvents, activeOptions);
    const first = finishEventProjectionFold(fold, initialEvents);
    const firstCold = buildEventProjection(initialEvents, activeOptions);
    expect(first).toEqual(firstCold);
    expect(collectProjectionMessageKinds(first)).toEqual(
      ALL_EVENT_PROJECTION_MESSAGE_KINDS,
    );

    deepFreeze(first);

    expect(
      resumeEventProjectionFold(
        fold,
        resumedEvents.slice(initialEvents.length),
      ),
    ).toBe(true);

    expect(first).toEqual(firstCold);

    const second = finishEventProjectionFold(fold, resumedEvents);
    const secondCold = buildEventProjection(resumedEvents, activeOptions);
    expect(second).toEqual(secondCold);

    deepFreeze(second);

    const third = finishEventProjectionFold(fold, resumedEvents);
    expect(third).toEqual(secondCold);
  });
});

const ALL_EVENT_PROJECTION_MESSAGE_KINDS = new Set<
  EventProjectionMessage["kind"]
>([
  "assistant-text",
  "command",
  "delegation",
  "error",
  "extension",
  "file-edit",
  "file-read",
  "image-generation",
  "image-view",
  "operation",
  "permission-grant-lifecycle",
  "plan-steps",
  "plugin-form-lifecycle",
  "search",
  "tool-call",
  "user",
  "user-question-lifecycle",
  "web-fetch",
  "web-search",
  "workflow",
]);

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (value instanceof Map) {
    for (const [key, entry] of value) {
      deepFreeze(key, seen);
      deepFreeze(entry, seen);
    }
    return value;
  }
  if (value instanceof Set) {
    for (const entry of value) {
      deepFreeze(entry, seen);
    }
    return value;
  }
  for (const key of Reflect.ownKeys(value)) {
    const child = (value as Record<PropertyKey, unknown>)[key];
    deepFreeze(child, seen);
  }
  return Object.freeze(value);
}

function collectProjectionMessageKinds(
  projection: EventProjection,
): Set<EventProjectionMessage["kind"]> {
  const kinds = new Set<EventProjectionMessage["kind"]>();
  const visit = (current: EventProjection): void => {
    for (const entry of current.entries) {
      for (const message of getProjectionEntryMessages(entry)) {
        kinds.add(message.kind);
        if (message.kind === "delegation") {
          visit(message.childProjection);
        }
      }
    }
  };
  visit(projection);
  return kinds;
}

function buildAllKindsEvents(): {
  initialEvents: ThreadEventWithMeta[];
  resumedEvents: ThreadEventWithMeta[];
} {
  const event = createTimelineEventFactory({ threadId: "thread-1" });
  const baseRows: ThreadEventRow[] = [
    event.threadProvisioning({
      provisioningId: "prov-1",
      environmentId: "env-1",
      status: "failed",
      entries: [],
    }),
    event.systemError({
      code: "thread_provisioning_failed",
      message: "Provisioning failed",
      detail: "disk full",
    }),
    event.systemOperation({
      operation: "sync_worktree",
      operationId: "op-sync-1",
      status: "running",
      message: "Syncing worktree",
    }),
    event.clientTurnRequested({ text: "Run full audit" }),
    event.turnStarted({ turnId: "turn-1" }),
    event.commandStarted({
      command: "sleep 10",
      itemId: "cmd-1",
      turnId: "turn-1",
    }),
    event.toolCallStarted({
      itemId: "tool-1",
      tool: "lookup",
      arguments: { nested: { key: "value" } },
      turnId: "turn-1",
    }),
    event.delegationStarted({
      itemId: "delegate-1",
      childRef: "thr_child",
      label: "Worker",
      turnId: "turn-1",
    }),
    event.fileChangeStarted({
      itemId: "edit-1",
      turnId: "turn-1",
      changes: [{ path: "src/a.ts", kind: "update" }],
    }),
    event.fileReadStarted({
      itemId: "read-1",
      path: "src/a.ts",
      turnId: "turn-1",
    }),
    event.searchStarted({
      itemId: "search-1",
      mode: "content",
      query: "needle",
      turnId: "turn-1",
    }),
    event.webSearchStarted({
      itemId: "web-search-1",
      queries: ["bb watcher"],
      turnId: "turn-1",
    }),
    event.webFetchStarted({
      itemId: "web-fetch-1",
      url: "https://example.com",
      turnId: "turn-1",
    }),
    event.planStepsCompleted({
      itemId: "plan-1",
      steps: [{ step: "Audit", status: "completed" }],
      turnId: "turn-1",
    }),
    event.extensionStarted({
      itemId: "ext-1",
      kind: "custom/widget",
      payload: { items: [1, 2] },
      presentation: {
        label: { pending: "Running widget", completed: "Ran widget" },
        icon: { glyph: "Toolbox" },
      },
      turnId: "turn-1",
    }),
    event.permissionGrantLifecycle({
      interactionId: "perm-1",
      itemId: "cmd-1",
      providerRequestId: "req-perm-1",
      turnId: "turn-1",
    }),
    event.userQuestionLifecycle({
      interactionId: "q-1",
      providerRequestId: "req-q-1",
      turnId: "turn-1",
    }),
    event.pluginFormLifecycle({
      interactionId: "form-1",
      turnId: "turn-1",
    }),
    event.providerError({
      message: "Transient error",
      detail: "retryable",
      turnId: "turn-1",
    }),
    event.turnCompleted({
      status: "interrupted",
      turnId: "turn-1",
    }),
    event.turnStarted({ turnId: "turn-2" }),
    event.contextCompactionStarted({
      itemId: "compact-1",
      turnId: "turn-2",
    }),
    event.assistantDelta({
      itemId: "asst-2",
      delta: "Working...\n",
      turnId: "turn-2",
    }),
  ];

  const baseDecoded = fromRows(baseRows);
  let nextSeq = (baseDecoded.at(-1)?.meta.seq ?? 0) + 1;
  const makeCustom = (
    item: Extract<
      ThreadEventWithMeta["event"],
      { type: "item/started" }
    >["item"],
    turnId: string,
    type:
      | "item/started"
      | "item/completed"
      | "item/backgroundTask/completed" = "item/started",
  ): ThreadEventWithMeta => {
    const seq = nextSeq;
    nextSeq += 1;
    return {
      event:
        type === "item/backgroundTask/completed"
          ? {
              type,
              threadId: "thread-1",
              providerThreadId: "provider-thread-1",
              scope: turnScope(turnId),
              item: item as Extract<
                ThreadEventWithMeta["event"],
                { type: "item/backgroundTask/completed" }
              >["item"],
            }
          : {
              type,
              threadId: "thread-1",
              providerThreadId: "provider-thread-1",
              scope: turnScope(turnId),
              item,
            },
      meta: {
        id: `custom-${seq}`,
        seq,
        createdAt: seq * 1_000,
      },
    };
  };

  const initialEvents: ThreadEventWithMeta[] = [
    ...baseDecoded,
    makeCustom(
      {
        type: "imageView",
        id: "img-view-1",
        path: "/tmp/shot.png",
      },
      "turn-1",
      "item/started",
    ),
    makeCustom(
      {
        type: "imageGeneration",
        id: "img-gen-1",
        status: "pending",
        prompt: "Draw box",
        path: null,
        error: null,
        transparentBackground: false,
      },
      "turn-1",
      "item/started",
    ),
    makeCustom(
      {
        type: "backgroundTask",
        id: "bg-agent-1",
        taskType: "local_agent",
        description: "Background worker",
        status: "pending",
        taskStatus: "running",
        skipTranscript: false,
        foreground: false,
        parentToolCallId: "delegate-1",
      },
      "turn-2",
      "item/started",
    ),
  ];

  const resumeFactoryRows: ThreadEventRow[] = [
    event.contextCompactionCompleted({
      itemId: "compact-1",
      turnId: "turn-2",
    }),
    event.systemOperation({
      operation: "sync_worktree",
      operationId: "op-sync-1",
      status: "completed",
      message: "Synced worktree",
    }),
    event.permissionGrantLifecycle({
      interactionId: "perm-1",
      itemId: "cmd-1",
      providerRequestId: "req-perm-1",
      status: "resolved",
      resolution: {
        decision: "allow_once",
        grantedPermissions: null,
      },
      turnId: "turn-1",
    }),
    event.userQuestionLifecycle({
      interactionId: "q-1",
      providerRequestId: "req-q-1",
      status: "resolved",
      turnId: "turn-1",
    }),
    event.pluginFormLifecycle({
      interactionId: "form-1",
      status: "resolved",
      turnId: "turn-1",
    }),
    event.assistantCompleted({
      itemId: "asst-2",
      text: "Working...\nDone.",
      turnId: "turn-2",
    }),
  ];
  const resumedDecodedTail = fromRows(resumeFactoryRows).map((entry) => {
    const seq = nextSeq;
    nextSeq += 1;
    return {
      ...entry,
      meta: {
        ...entry.meta,
        id: `resumed-${seq}`,
        seq,
        createdAt: seq * 1_000,
      },
    };
  });
  const bgCompleted = makeCustom(
    {
      type: "backgroundTask",
      id: "bg-agent-1",
      taskType: "local_agent",
      description: "Background worker",
      status: "completed",
      taskStatus: "completed",
      skipTranscript: false,
      foreground: false,
      parentToolCallId: "delegate-1",
    },
    "turn-2",
    "item/backgroundTask/completed",
  );

  return {
    initialEvents,
    resumedEvents: [...initialEvents, ...resumedDecodedTail, bgCompleted],
  };
}
