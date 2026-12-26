import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  appendStoredThreadEvent,
  closeSession,
  createEnvironment,
  createProject,
  createQueuedThreadMessage,
  createThread,
  getEnvironment,
  getThread,
  hostDaemonSessions,
  linkThreadEnvironment,
  listQueuedThreadMessages,
  listThreadsWithPendingInteractionState,
  noopNotifier,
  openSession,
  setQueuedThreadMessageFailureReason,
  threads as threadsTable,
  upsertHost,
  updateThread,
  type DbConnection,
  type ThreadWithPendingInteractionState,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import {
  formatClientTurnRequestIdSuffix,
  threadScope,
  turnScope,
} from "@bb/domain";
import type {
  ClientTurnRequestId,
  PromptInput,
  Thread,
  ThreadRuntimeState,
} from "@bb/domain";
import { moveThreadStatus } from "../../helpers/thread-status.js";
import { HOST_RECONNECT_GRACE_MS } from "../../../src/constants.js";
import {
  resolveThreadRuntimeState,
  buildThreadStatusChangeMetadata,
  buildThreadStatusChangeMetadataByThreadId,
  toThreadListEntryResponses,
  toThreadResponseFromThread,
  toThreadResponsesFromThreads,
} from "../../../src/services/threads/thread-runtime-display.js";
import { NotificationHub } from "../../../src/ws/hub.js";
import { createTestProviderRegistry } from "../../helpers/provider-registry.js";

const providerRegistry = await createTestProviderRegistry();

interface SetupResult {
  db: DbConnection;
  hostId: string;
  hub: NotificationHub;
}

interface OpenTestSessionArgs {
  db: DbConnection;
  hostId: string;
  leaseExpiresAt?: number;
}

interface CloseTestSessionArgs {
  closeReason?: "daemon-disconnect" | "expired";
  closedAt: number;
  db: DbConnection;
  sessionId: string;
}

interface CreateThreadWithEnvironmentArgs {
  db: DbConnection;
  environmentProviderId?: string;
  hostId: string;
  providerId?: string;
  status?: Thread["status"];
}

interface ThreadWithPinSortKey extends Thread {
  pinSortKey: string | null;
}

interface CreateThreadListEntryArgs {
  environmentHostId: string | null;
  thread: ThreadWithPinSortKey;
}

const planPromptInput: PromptInput[] = [
  {
    type: "text",
    text: "/plan inspect the failing command",
    mentions: [
      {
        start: 0,
        end: 5,
        resource: {
          kind: "command",
          trigger: "/",
          name: "plan",
          source: "command",
          origin: "user",
          label: "plan",
          argumentHint: null,
        },
      },
    ],
  },
];

function turnRequestData({
  input,
  requestId,
}: {
  input: PromptInput[];
  requestId: ClientTurnRequestId;
}) {
  return {
    direction: "outbound",
    source: "tell",
    initiator: "user",
    senderThreadId: null,
    requestId,
    input,
    target: { kind: "new-turn" },
    request: { method: "turn/start", params: {} },
    execution: {
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "workspace-write",
      source: "client/turn/requested",
      serviceTier: "default",
    },
  } as const;
}

function setup(): SetupResult {
  const db = createMigratedConnection();
  const hub = new NotificationHub();
  const host = upsertHost(db, noopNotifier, {
    id: "host-runtime-display",
    name: "Runtime Display Host",
  });
  return { db, hostId: host.id, hub };
}

function registerTestDaemon(
  hub: NotificationHub,
  args: { hostId: string; sessionId: string },
): void {
  hub.registerDaemon(args.sessionId, args.hostId, {
    close() {},
    send() {},
  });
}

function openTestSession(args: OpenTestSessionArgs) {
  const session = openSession(args.db, {
    hostId: args.hostId,
    instanceId: `instance-${randomUUID()}`,
    hostName: "Runtime Display Host",
    dataDir: `/tmp/${args.hostId}`,
    protocolVersion: 1,
    heartbeatIntervalMs: 5_000,
    leaseTimeoutMs: 30_000,
  });

  if (args.leaseExpiresAt !== undefined) {
    args.db
      .update(hostDaemonSessions)
      .set({ leaseExpiresAt: args.leaseExpiresAt })
      .where(eq(hostDaemonSessions.id, session.id))
      .run();
  }

  return session;
}

function closeTestSession(args: CloseTestSessionArgs): void {
  closeSession(
    args.db,
    noopNotifier,
    args.sessionId,
    args.closeReason ?? "daemon-disconnect",
  );
  args.db
    .update(hostDaemonSessions)
    .set({
      closedAt: args.closedAt,
      updatedAt: args.closedAt,
    })
    .where(eq(hostDaemonSessions.id, args.sessionId))
    .run();
}

function createThreadWithEnvironment(args: CreateThreadWithEnvironmentArgs) {
  const suffix = randomUUID();
  const { project } = createProject(args.db, noopNotifier, {
    name: `Runtime Display Project ${suffix}`,
    source: {
      type: "local_path",
      hostId: args.hostId,
      path: `/tmp/${args.hostId}/project/${suffix}`,
    },
  });
  const environment = createEnvironment(args.db, noopNotifier, {
    providerOwnsPath: false,
    hostId: args.hostId,
    projectId: project.id,
    path: `/tmp/${args.hostId}/environment/${suffix}`,
    status: "ready",
    environmentProvider:
      args.environmentProviderId === undefined
        ? null
        : {
            environmentProviderId: args.environmentProviderId,
            instanceKey: null,
            selection: {
              machine: { type: "existing", hostId: args.hostId },
              inputs: null,
            },
          },
  });
  const thread = createThread(args.db, noopNotifier, {
    createdByUserId: getOwnerUserId(args.db),
    projectId: project.id,
    environmentId: environment.id,
    providerId: args.providerId ?? "codex",
    status: args.status ?? "active",
  });

  return { environment, project, thread };
}

function createThreadListEntry(
  args: CreateThreadListEntryArgs,
): ThreadWithPendingInteractionState {
  return {
    ...args.thread,
    createdByUserId: "usr_owner",
    modelOverride: null,
    reasoningLevelOverride: null,
    storageDeletedAt: null,
    failureKind: null,
    statusChangedAt: args.thread.updatedAt,
    environmentBranchName: null,
    environmentPath: null,
    environmentStatus: null,
    environmentHostLifecycle: null,
    environmentProviderId: null,
    environmentIsWorktree: null,
    environmentHostId: args.environmentHostId,
    environmentName: null,
    hasPendingInteraction: false,
    startupContext: null,
  };
}

describe("thread runtime display", () => {
  it("preserves child completion activity in list and realtime payloads after reading and renaming", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const { db, hostId, hub } = setup();
      const { thread: parent } = createThreadWithEnvironment({
        db,
        hostId,
        status: "idle",
      });
      const child = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: parent.projectId,
        environmentId: parent.environmentId,
        parentThreadId: parent.id,
        providerId: parent.providerId,
        status: "active",
      });
      const deps = { db, hub, providerRegistry };
      vi.setSystemTime(2_000);
      expect(
        moveThreadStatus(deps, { threadId: child.id, move: "run.succeeded" })
          .applied,
      ).toBe(true);
      vi.setSystemTime(3_000);
      const renamed = updateThread(db, noopNotifier, child.id, {
        title: "Renamed",
        lastReadAt: 3_000,
      });
      if (renamed === null) throw new Error("thread missing after rename");
      const expected = {
        statusChangedAt: 2_000,
        latestAttentionAt: 1_000,
        updatedAt: 3_000,
      };
      const entries = toThreadListEntryResponses(deps, {
        threads: listThreadsWithPendingInteractionState(db, {
          projectId: parent.projectId,
        }),
      });
      expect(entries.find((entry) => entry.id === child.id)).toMatchObject(
        expected,
      );
      expect(
        buildThreadStatusChangeMetadata(deps, renamed).statusChange,
      ).toMatchObject(expected);
      expect(
        buildThreadStatusChangeMetadataByThreadId(deps, {
          environmentHostId: hostId,
          threads: [renamed],
        }).get(child.id)?.statusChange,
      ).toMatchObject(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps active threads active while the host daemon websocket is registered", () => {
    const { db, hostId, hub } = setup();
    const now = 1_000;
    const session = openTestSession({
      db,
      hostId,
      leaseExpiresAt: now - 1,
    });
    registerTestDaemon(hub, { hostId, sessionId: session.id });

    expect(
      resolveThreadRuntimeState(
        { db, hub },
        { environmentHostId: hostId, failure: null, now, status: "active" },
      ),
    ).toEqual({
      displayStatus: "active",
      failure: null,
    } satisfies ThreadRuntimeState);
  });

  it("does not treat a fresh lease as active without a registered daemon websocket", () => {
    const { db, hostId, hub } = setup();
    const now = 1_000;
    openTestSession({
      db,
      hostId,
      leaseExpiresAt: now + 30_000,
    });

    expect(
      resolveThreadRuntimeState(
        { db, hub },
        { environmentHostId: hostId, failure: null, now, status: "active" },
      ),
    ).toEqual({
      displayStatus: "waiting-for-host",
      failure: null,
    } satisfies ThreadRuntimeState);
  });

  it("keeps an active thread active while its host's closed socket is within the reconnect grace", () => {
    const { db, hostId, hub } = setup();
    const now = 60_000;
    const session = openTestSession({ db, hostId });
    closeTestSession({
      closedAt: now - HOST_RECONNECT_GRACE_MS + 1_000,
      db,
      sessionId: session.id,
    });

    expect(
      resolveThreadRuntimeState(
        { db, hub },
        { environmentHostId: hostId, failure: null, now, status: "active" },
      ),
    ).toEqual({
      displayStatus: "active",
      failure: null,
    } satisfies ThreadRuntimeState);
  });

  it("keeps an active thread active while its reconnecting daemon has not registered its socket", () => {
    const { db, hostId, hub } = setup();
    const now = Date.now();
    const lost = openTestSession({ db, hostId });
    closeTestSession({
      closedAt: now - 1_000,
      db,
      sessionId: lost.id,
    });
    openTestSession({ db, hostId });

    expect(
      resolveThreadRuntimeState(
        { db, hub },
        { environmentHostId: hostId, failure: null, now, status: "active" },
      ),
    ).toEqual({
      displayStatus: "active",
      failure: null,
    } satisfies ThreadRuntimeState);
  });

  it("shows waiting-for-host as soon as the server closes a silent daemon session", () => {
    const { db, hostId, hub } = setup();
    const now = 60_000;
    const session = openTestSession({ db, hostId });
    closeTestSession({
      closeReason: "expired",
      closedAt: now - 1_000,
      db,
      sessionId: session.id,
    });

    expect(
      resolveThreadRuntimeState(
        { db, hub },
        { environmentHostId: hostId, failure: null, now, status: "active" },
      ),
    ).toEqual({
      displayStatus: "waiting-for-host",
      failure: null,
    } satisfies ThreadRuntimeState);
  });

  it("shows waiting-for-host after the reconnect grace expires", () => {
    const { db, hostId, hub } = setup();
    const now = 60_000;
    const session = openTestSession({ db, hostId });
    closeTestSession({
      closedAt: now - HOST_RECONNECT_GRACE_MS - 1,
      db,
      sessionId: session.id,
    });

    expect(
      resolveThreadRuntimeState(
        { db, hub },
        { environmentHostId: hostId, failure: null, now, status: "active" },
      ),
    ).toEqual({
      displayStatus: "waiting-for-host",
      failure: null,
    } satisfies ThreadRuntimeState);
  });

  it("does not require a host id for active threads without an environment host", () => {
    const { db, hub } = setup();

    expect(
      resolveThreadRuntimeState(
        { db, hub },
        {
          environmentHostId: null,
          failure: null,
          now: 1_000,
          status: "active",
        },
      ),
    ).toEqual({
      displayStatus: "active",
      failure: null,
    } satisfies ThreadRuntimeState);
  });

  it("reports the selected machine before a new thread has an environment", () => {
    const { db, hostId, hub } = setup();
    const { project } = createThreadWithEnvironment({ db, hostId });
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
      status: "pending",
      startupContext: JSON.stringify({
        kind: "pending",
        environmentIntent: {
          type: "provider",
          environmentProviderId: "git-worktree",
          machine: { type: "existing", hostId },
          inputs: null,
          selectionResolved: true,
        },
        fork: null,
        startedOnBehalfOf: null,
        titleProvided: false,
      }),
    });

    const [entry] = toThreadListEntryResponses(
      { db, hub, providerRegistry },
      {
        threads: listThreadsWithPendingInteractionState(db, {
          projectId: project.id,
        }).filter((row) => row.id === thread.id),
      },
    );

    expect(entry?.environmentHostId).toBe(hostId);
    expect(entry?.environmentId).toBeNull();
  });

  it("resolves list entry runtime from daemon registration per host", () => {
    const { db, hostId, hub } = setup();
    const now = 1_000;
    const session = openTestSession({
      db,
      hostId,
      leaseExpiresAt: now - 1,
    });
    registerTestDaemon(hub, { hostId, sessionId: session.id });
    const first = createThreadWithEnvironment({ db, hostId });
    const second = createThreadWithEnvironment({ db, hostId });
    const noHost = createThreadWithEnvironment({
      db,
      hostId,
      status: "active",
    });

    const entries = toThreadListEntryResponses(
      { db, hub, providerRegistry },
      {
        now,
        threads: [
          createThreadListEntry({
            environmentHostId: hostId,
            thread: first.thread,
          }),
          createThreadListEntry({
            environmentHostId: hostId,
            thread: second.thread,
          }),
          createThreadListEntry({
            environmentHostId: null,
            thread: noHost.thread,
          }),
        ],
      },
    );

    expect(entries.map((entry) => entry.runtime)).toEqual([
      {
        displayStatus: "active",
        failure: null,
      },
      {
        displayStatus: "active",
        failure: null,
      },
      {
        displayStatus: "active",
        failure: null,
      },
    ] satisfies ThreadRuntimeState[]);
  });

  it("reports each thread's queued work, with a failure outranking a wait and bb notices alone not counting as a wait", () => {
    const { db, hostId, hub } = setup();
    const empty = createThreadWithEnvironment({ db, hostId, status: "idle" });
    const waiting = createThreadWithEnvironment({ db, hostId, status: "idle" });
    const failed = createThreadWithEnvironment({ db, hostId, status: "idle" });
    const noticesOnly = createThreadWithEnvironment({
      db,
      hostId,
      status: "idle",
    });
    const noticeAndMessage = createThreadWithEnvironment({
      db,
      hostId,
      status: "idle",
    });
    const notice = { kind: "child-completed" as const, subject: null };

    for (const { thread, count, systemNotices } of [
      { thread: waiting.thread, count: 1, systemNotices: 0 },
      { thread: failed.thread, count: 2, systemNotices: 0 },
      { thread: noticesOnly.thread, count: 2, systemNotices: 2 },
      { thread: noticeAndMessage.thread, count: 2, systemNotices: 1 },
    ]) {
      for (let index = 0; index < count; index += 1) {
        createQueuedThreadMessage(db, noopNotifier, {
          senderUserId: null,
          threadId: thread.id,
          content: [{ type: "text", text: `queued ${index}`, mentions: [] }],
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "auto",
          serviceTier: "default",
          waitingOn: { kind: "thread-busy" },
          sendAt: null,
          payload: { kind: "inline" },
          systemNotice: index < systemNotices ? notice : null,
        });
      }
    }
    const failedRow = listQueuedThreadMessages(db, failed.thread.id)[0]!;
    setQueuedThreadMessageFailureReason(db, noopNotifier, {
      id: failedRow.id,
      threadId: failed.thread.id,
      failureReason: "The message could not be sent.",
      now: Date.now(),
      retryDelaysMs: [],
    });

    const entries = toThreadListEntryResponses(
      { db, hub, providerRegistry },
      {
        now: 1_000,
        threads: [
          empty.thread,
          waiting.thread,
          failed.thread,
          noticesOnly.thread,
          noticeAndMessage.thread,
        ].map((thread) =>
          createThreadListEntry({
            environmentHostId: hostId,
            thread: { ...thread, pinSortKey: null },
          }),
        ),
      },
    );

    expect(entries.map((entry) => entry.queuedWork)).toEqual([
      "none",
      "waiting",
      "failed",
      "none",
      "waiting",
    ]);
  });

  it("builds active list entries above the SQLite variable limit", () => {
    const { db, hostId, hub } = setup();
    const { thread } = createThreadWithEnvironment({ db, hostId });
    const template = createThreadListEntry({
      environmentHostId: null,
      thread,
    });
    const threads = Array.from({ length: 32_767 }, (_, index) => ({
      ...template,
      id: `thr_variable_limit_${index}`,
    }));

    expect(
      toThreadListEntryResponses(
        { db, hub, providerRegistry },
        {
          now: 1_000,
          threads,
        },
      ),
    ).toHaveLength(32_767);
  });

  it("marks list entries active for an open Plan turn but never for a Goal", () => {
    const { db, hostId, hub } = setup();
    const activePlan = createThreadWithEnvironment({ db, hostId });
    const completedPlan = createThreadWithEnvironment({ db, hostId });
    const activeGoal = createThreadWithEnvironment({ db, hostId });
    const clearedGoal = createThreadWithEnvironment({ db, hostId });
    const concurrentPlanGoal = createThreadWithEnvironment({ db, hostId });
    const claudePlan = createThreadWithEnvironment({
      db,
      hostId,
      providerId: "claude-code",
    });
    const activePlanRequestId = formatClientTurnRequestIdSuffix({
      suffix: "23456789ab",
    });
    const completedPlanRequestId = formatClientTurnRequestIdSuffix({
      suffix: "23456789ac",
    });
    const concurrentPlanRequestId = formatClientTurnRequestIdSuffix({
      suffix: "23456789ad",
    });
    const claudePlanRequestId = formatClientTurnRequestIdSuffix({
      suffix: "23456789ae",
    });

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: activePlan.thread.id,
      scope: threadScope(),
      type: "client/turn/requested",
      data: turnRequestData({
        input: planPromptInput,
        requestId: activePlanRequestId,
      }),
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: activePlan.thread.id,
      scope: turnScope("turn-active-plan"),
      providerThreadId: "provider-active-plan",
      type: "turn/input/accepted",
      data: {
        providerThreadId: "provider-active-plan",
        clientRequestId: activePlanRequestId,
      },
    });

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: completedPlan.thread.id,
      scope: threadScope(),
      type: "client/turn/requested",
      data: turnRequestData({
        input: planPromptInput,
        requestId: completedPlanRequestId,
      }),
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: completedPlan.thread.id,
      scope: turnScope("turn-completed-plan"),
      providerThreadId: "provider-completed-plan",
      type: "turn/input/accepted",
      data: {
        providerThreadId: "provider-completed-plan",
        clientRequestId: completedPlanRequestId,
      },
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: completedPlan.thread.id,
      scope: turnScope("turn-completed-plan"),
      providerThreadId: "provider-completed-plan",
      type: "turn/completed",
      data: {
        providerThreadId: "provider-completed-plan",
        status: "completed",
      },
    });

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: activeGoal.thread.id,
      scope: threadScope(),
      providerThreadId: "provider-active-goal",
      type: "thread/goal/updated",
      data: {
        providerThreadId: "provider-active-goal",
        objective: "Finish the sidebar activity indicator",
        status: "active",
        tokenBudget: 10_000,
        tokensUsed: 512,
        timeUsedSeconds: 42,
      },
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: clearedGoal.thread.id,
      scope: threadScope(),
      providerThreadId: "provider-cleared-goal",
      type: "thread/goal/updated",
      data: {
        providerThreadId: "provider-cleared-goal",
        objective: "This goal was cleared",
        status: "active",
        tokenBudget: null,
        tokensUsed: 128,
        timeUsedSeconds: 10,
      },
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: clearedGoal.thread.id,
      scope: threadScope(),
      providerThreadId: "provider-cleared-goal",
      type: "thread/goal/cleared",
      data: { providerThreadId: "provider-cleared-goal" },
    });
    for (const [target, requestId, turnId, providerThreadId] of [
      [
        concurrentPlanGoal,
        concurrentPlanRequestId,
        "turn-concurrent-plan-goal",
        "provider-concurrent-plan-goal",
      ],
      [
        claudePlan,
        claudePlanRequestId,
        "turn-claude-plan",
        "provider-claude-plan",
      ],
    ] as const) {
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: target.thread.id,
        scope: threadScope(),
        type: "client/turn/requested",
        data: turnRequestData({ input: planPromptInput, requestId }),
      });
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: target.thread.id,
        scope: turnScope(turnId),
        providerThreadId,
        type: "turn/input/accepted",
        data: { providerThreadId, clientRequestId: requestId },
      });
    }
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: concurrentPlanGoal.thread.id,
      scope: threadScope(),
      providerThreadId: "provider-concurrent-plan-goal",
      type: "thread/goal/updated",
      data: {
        providerThreadId: "provider-concurrent-plan-goal",
        objective: "Keep working while planning",
        status: "active",
        tokenBudget: null,
        tokensUsed: 64,
        timeUsedSeconds: 5,
      },
    });

    const entries = toThreadListEntryResponses(
      { db, hub, providerRegistry },
      {
        threads: [
          createThreadListEntry({
            environmentHostId: hostId,
            thread: activePlan.thread,
          }),
          createThreadListEntry({
            environmentHostId: hostId,
            thread: completedPlan.thread,
          }),
          createThreadListEntry({
            environmentHostId: hostId,
            thread: activeGoal.thread,
          }),
          createThreadListEntry({
            environmentHostId: hostId,
            thread: clearedGoal.thread,
          }),
          createThreadListEntry({
            environmentHostId: hostId,
            thread: concurrentPlanGoal.thread,
          }),
          createThreadListEntry({
            environmentHostId: hostId,
            thread: claudePlan.thread,
          }),
        ],
      },
    );
    const activityByThreadId = new Map(
      entries.map((entry) => [entry.id, entry.activity]),
    );

    expect(activityByThreadId.get(activePlan.thread.id)).toMatchObject({
      activePlanModeCount: 1,
    });
    expect(activityByThreadId.get(completedPlan.thread.id)).toMatchObject({
      activePlanModeCount: 0,
    });
    expect(activityByThreadId.get(activeGoal.thread.id)).toMatchObject({
      activePlanModeCount: 0,
    });
    expect(activityByThreadId.get(clearedGoal.thread.id)).toMatchObject({
      activePlanModeCount: 0,
    });
    expect(activityByThreadId.get(concurrentPlanGoal.thread.id)).toMatchObject({
      activePlanModeCount: 1,
    });
    expect(activityByThreadId.get(claudePlan.thread.id)).toMatchObject({
      activePlanModeCount: 1,
    });
  });

  it("produces identical ThreadResponse payloads across toThreadResponseFromThread and toThreadResponsesFromThreads for all thread states", () => {
    const { db, hostId, hub } = setup();
    const now = 60_000;
    const session = openTestSession({ db, hostId });
    registerTestDaemon(hub, { hostId, sessionId: session.id });
    const disconnectedHost = upsertHost(db, noopNotifier, {
      id: "host-runtime-display-disconnected",
      name: "Disconnected Host",
    });
    const closedSession = openTestSession({ db, hostId: disconnectedHost.id });
    closeTestSession({
      closedAt: now - HOST_RECONNECT_GRACE_MS - 5_000,
      db,
      sessionId: closedSession.id,
    });

    const activeConnected = createThreadWithEnvironment({
      db,
      hostId,
      status: "active",
    });
    const activeDisconnected = createThreadWithEnvironment({
      db,
      hostId: disconnectedHost.id,
      status: "active",
    });
    const startingThread = createThreadWithEnvironment({
      db,
      hostId,
      status: "starting",
    });
    const idleReady = createThreadWithEnvironment({
      db,
      hostId,
      status: "idle",
    });
    const idleDestroyed = createThreadWithEnvironment({
      db,
      hostId,
      status: "idle",
    });
    db.$client
      .prepare("UPDATE environments SET status = 'destroyed' WHERE id = ?")
      .run(idleDestroyed.environment.id);

    const errorWithFailedTurn = createThreadWithEnvironment({
      db,
      hostId,
      status: "error",
    });
    const failedReqId = formatClientTurnRequestIdSuffix({
      suffix: "23456789af",
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: errorWithFailedTurn.thread.id,
      environmentId: errorWithFailedTurn.environment.id,
      scope: threadScope(),
      type: "client/turn/requested",
      data: turnRequestData({
        input: [{ type: "text", text: "Retry me", mentions: [] }],
        requestId: failedReqId,
      }),
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: errorWithFailedTurn.thread.id,
      environmentId: errorWithFailedTurn.environment.id,
      providerThreadId: "prov-failed",
      scope: turnScope("turn-failed-1"),
      type: "turn/input/accepted",
      data: { providerThreadId: "prov-failed", clientRequestId: failedReqId },
    });

    const errorProvisioning = createThreadWithEnvironment({
      db,
      hostId,
      status: "error",
    });
    db.update(threadsTable)
      .set({ failureKind: "provisioning" })
      .where(eq(threadsTable.id, errorProvisioning.thread.id))
      .run();

    const archivedError = createThreadWithEnvironment({
      db,
      hostId,
      status: "error",
    });
    db.update(threadsTable)
      .set({ archivedAt: now })
      .where(eq(threadsTable.id, archivedError.thread.id))
      .run();

    const deletedIdle = createThreadWithEnvironment({
      db,
      hostId,
      status: "idle",
    });
    db.update(threadsTable)
      .set({ deletedAt: now })
      .where(eq(threadsTable.id, deletedIdle.thread.id))
      .run();

    const depth2 = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: activeConnected.project.id,
      environmentId: activeConnected.environment.id,
      parentThreadId: activeConnected.thread.id,
      providerId: "codex",
      status: "active",
    });
    const depth3 = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: activeConnected.project.id,
      environmentId: activeConnected.environment.id,
      parentThreadId: depth2.id,
      providerId: "codex",
      status: "active",
    });
    const depth4 = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: activeConnected.project.id,
      environmentId: activeConnected.environment.id,
      parentThreadId: depth3.id,
      providerId: "codex",
      status: "active",
    });

    createQueuedThreadMessage(db, noopNotifier, {
      senderUserId: null,
      threadId: activeConnected.thread.id,
      content: [{ type: "text", text: "queued", mentions: [] }],
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "auto",
      serviceTier: "default",
      waitingOn: { kind: "thread-busy" },
      sendAt: null,
      payload: { kind: "inline" },
      systemNotice: null,
    });

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: activeConnected.thread.id,
      environmentId: activeConnected.environment.id,
      providerThreadId: "prov-bg",
      scope: turnScope("turn-bg"),
      type: "item/started",
      data: {
        providerThreadId: "prov-bg",
        item: {
          type: "backgroundTask",
          id: "bg-agent-1",
          taskType: "local_agent",
          status: "pending",
          taskStatus: "running",
          description: "Worker",
          skipTranscript: false,
          foreground: false,
        },
      },
    });

    const extraWorkEnv = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      hostId,
      projectId: activeConnected.project.id,
      path: `/tmp/${hostId}/work-env-extra`,
      status: "ready",
    });
    linkThreadEnvironment(db, {
      threadId: activeConnected.thread.id,
      environmentId: extraWorkEnv.id,
      origin: "attached",
    });

    const allThreads = [
      activeConnected.thread.id,
      activeDisconnected.thread.id,
      startingThread.thread.id,
      idleReady.thread.id,
      idleDestroyed.thread.id,
      errorWithFailedTurn.thread.id,
      errorProvisioning.thread.id,
      archivedError.thread.id,
      deletedIdle.thread.id,
      depth2.id,
      depth3.id,
      depth4.id,
    ].map((id) => {
      const row = getThread(db, id);
      if (row === null) throw new Error(`missing thread ${id}`);
      return row;
    });

    const deps = { db, hub, providerRegistry };
    const singleResponses = allThreads.map((thread) =>
      toThreadResponseFromThread(deps, { thread, now }),
    );
    const batchedResponses = toThreadResponsesFromThreads(deps, {
      threads: allThreads,
      now,
    });
    const environmentsById = new Map(
      allThreads.flatMap((thread) =>
        thread.environmentId === null
          ? []
          : [
              [
                thread.environmentId,
                getEnvironment(db, thread.environmentId),
              ] as const,
            ],
      ),
    );
    const preloadedBatchedResponses = toThreadResponsesFromThreads(deps, {
      threads: allThreads,
      environmentsById,
      now,
    });

    expect(batchedResponses).toEqual(singleResponses);
    expect(preloadedBatchedResponses).toEqual(singleResponses);

    const byId = new Map(batchedResponses.map((row) => [row.id, row]));
    expect(byId.get(activeConnected.thread.id)).toMatchObject({
      runtime: { displayStatus: "active", failure: null },
      activeBackgroundAgentCount: 1,
      queuedMessageCount: 1,
      workEnvironmentIds: [extraWorkEnv.id],
      canSpawnChild: true,
    });
    expect(byId.get(activeDisconnected.thread.id)?.runtime).toEqual({
      displayStatus: "waiting-for-host",
      failure: null,
    });
    expect(byId.get(errorWithFailedTurn.thread.id)?.failedTurn).toEqual({
      turnRequestId: failedReqId,
      inputAccepted: true,
      retryQueued: false,
    });
    expect(byId.get(errorProvisioning.thread.id)).toMatchObject({
      runtime: { displayStatus: "error", failure: "provisioning" },
      failedTurn: null,
    });
    expect(byId.get(archivedError.thread.id)).toMatchObject({
      canRestoreEnvironment: false,
      canEditMessages: false,
      failedTurn: null,
    });
    expect(byId.get(deletedIdle.thread.id)).toMatchObject({
      canRestoreEnvironment: false,
      canEditMessages: false,
      failedTurn: null,
    });
    expect(byId.get(depth3.id)?.canSpawnChild).toBe(true);
    expect(byId.get(depth4.id)?.canSpawnChild).toBe(false);

    const plainDomainErrorProvisioning: Thread = {
      id: errorProvisioning.thread.id,
      projectId: errorProvisioning.thread.projectId,
      environmentId: errorProvisioning.thread.environmentId,
      providerId: errorProvisioning.thread.providerId,
      title: errorProvisioning.thread.title,
      titleFallback: errorProvisioning.thread.titleFallback,
      sectionId: errorProvisioning.thread.sectionId,
      status: errorProvisioning.thread.status,
      parentThreadId: errorProvisioning.thread.parentThreadId,
      sourceThreadId: errorProvisioning.thread.sourceThreadId,
      lifecycleOwnerThreadId: errorProvisioning.thread.lifecycleOwnerThreadId,
      originKind: errorProvisioning.thread.originKind,
      originPluginId: errorProvisioning.thread.originPluginId,
      visibility: errorProvisioning.thread.visibility,
      parentNotifications: errorProvisioning.thread.parentNotifications,
      archivedAt: errorProvisioning.thread.archivedAt,
      pinnedAt: errorProvisioning.thread.pinnedAt,
      deletedAt: errorProvisioning.thread.deletedAt,
      lastReadAt: errorProvisioning.thread.lastReadAt,
      latestAttentionAt: errorProvisioning.thread.latestAttentionAt,
      createdAt: errorProvisioning.thread.createdAt,
      updatedAt: errorProvisioning.thread.updatedAt,
    };
    expect(
      toThreadResponseFromThread(deps, {
        thread: plainDomainErrorProvisioning,
        now,
      }),
    ).toEqual(byId.get(errorProvisioning.thread.id));
  });

  it("avoids redundant queries in toThreadResponseFromThread and batches multi-thread DTO reads", () => {
    const { db, hostId, hub } = setup();
    const session = openTestSession({ db, hostId });
    registerTestDaemon(hub, { hostId, sessionId: session.id });
    const parent = createThreadWithEnvironment({ db, hostId, status: "idle" });
    const activeBatch = Array.from({ length: 10 }, (_, index) =>
      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: parent.project.id,
        environmentId: parent.environment.id,
        parentThreadId: index < 3 ? parent.thread.id : null,
        providerId: "codex",
        status: "active",
      }),
    );
    const archived = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: parent.project.id,
      environmentId: parent.environment.id,
      providerId: "codex",
      status: "idle",
    });
    db.update(threadsTable)
      .set({ archivedAt: 1_000 })
      .where(eq(threadsTable.id, archived.id))
      .run();
    const archivedRow = getThread(db, archived.id)!;

    let queryCount = 0;
    const client = db.$client as unknown as {
      prepare: (sql: string) => Record<string, unknown>;
    };
    const originalPrepare = client.prepare.bind(client);
    client.prepare = (sqlText: string) => {
      const stmt = originalPrepare(sqlText);
      for (const method of ["get", "all", "run", "iterate"] as const) {
        const fn = stmt[method];
        if (typeof fn === "function") {
          stmt[method] = function wrapped(...args: unknown[]) {
            queryCount += 1;
            return (fn as (...a: unknown[]) => unknown).apply(this, args);
          };
        }
      }
      return stmt;
    };

    const deps = { db, hub, providerRegistry };
    queryCount = 0;
    toThreadResponseFromThread(deps, { thread: archivedRow });
    expect(queryCount).toBe(3);

    queryCount = 0;
    const batched = toThreadResponsesFromThreads(deps, {
      threads: activeBatch,
    });
    expect(batched).toHaveLength(10);
    expect(queryCount).toBeLessThanOrEqual(6);
  });
});
