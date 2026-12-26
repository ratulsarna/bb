import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import {
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SCRIPT_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  THREAD_RUNTIME_STOPPED_OPERATION,
  clientTurnRequestIdSchema,
  threadScope,
  turnScope,
  type ThreadStatus,
} from "@bb/domain";
import { describe, expect, it } from "vitest";
import { createConnection, type DbConnection } from "../../src/connection.js";
import {
  appendStoredThreadEventsInTransaction,
  listThreadDispatchOccupancy,
  type AppendStoredThreadEventArgs,
} from "../../src/data/events.js";
import {
  archiveThread,
  createThread,
  deleteThread,
  DISPATCH_OCCUPYING_THREAD_STATUSES,
  markThreadDeleted,
  updateThread,
  type RunningThreadRow,
} from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { migrate } from "../../src/migrate.js";
import { noopNotifier } from "../../src/notifier.js";
import {
  environments,
  events,
  hosts,
  projects,
  threads,
} from "../../src/schema.js";
import { createMigratedConnection } from "../../src/testing.js";

function oracleDispatchOccupancy(
  db: DbConnection,
  args: { threadIds?: readonly string[]; goalStateKind: string },
): RunningThreadRow[] {
  if (args.threadIds?.length === 0) return [];
  const scoped = args.threadIds !== undefined;
  const statusList = DISPATCH_OCCUPYING_THREAD_STATUSES.map(
    (s) => `'${s}'`,
  ).join(", ");
  const rows = db.$client
    .prepare(
      `
      WITH requested AS (
        ${
          scoped
            ? "SELECT CAST(value AS text) AS thread_id FROM json_each(?)"
            : "SELECT id AS thread_id FROM threads"
        }
      ),
      latest_goal_rows AS (
        SELECT e.thread_id, e.data
        FROM events e
        WHERE e.rowid IN (
          SELECT (
            SELECT c.rowid
            FROM events c
            WHERE c.thread_id = r.thread_id
              AND c.type IN ('thread/goal/updated', 'thread/goal/cleared', 'thread/extensionState/updated')
              AND (c.type <> 'thread/extensionState/updated' OR json_extract(c.data, '$.kind') = ?)
            ORDER BY c.sequence DESC
            LIMIT 1
          )
          FROM requested r
        )
        AND coalesce(json_extract(e.data, '$.payload.status'), json_extract(e.data, '$.status')) = 'active'
        AND NOT EXISTS (
          SELECT 1
          FROM events rt
          WHERE rt.thread_id = e.thread_id
            AND rt.type IN ('system/operation', 'system/error', 'system/thread/interrupted')
            AND rt.sequence > MAX(
              COALESCE((SELECT sequence FROM events rs WHERE rs.thread_id = e.thread_id AND rs.type = 'client/turn/requested' ORDER BY sequence DESC LIMIT 1), -1),
              COALESCE((SELECT sequence FROM events rs WHERE rs.thread_id = e.thread_id AND rs.type = 'turn/started' ORDER BY sequence DESC LIMIT 1), -1)
            )
            AND (
              (rt.type = 'system/operation'
                AND json_extract(rt.data, '$.operation') = '${THREAD_RUNTIME_STOPPED_OPERATION}'
                AND json_extract(rt.data, '$.status') = 'completed')
              OR (rt.type = 'system/error'
                AND json_extract(rt.data, '$.code') = 'provider_process_exited')
              OR (rt.type = 'system/thread/interrupted'
                AND coalesce(json_extract(rt.data, '$.cause'), json_extract(rt.data, '$.reason'))
                  IN ('host-daemon-restarted', 'host-connection-lost', 'host-removed'))
            )
        )
      ),
      latest_bg AS (
        SELECT
          thread_id,
          item_id,
          MAX(CASE WHEN type IN ('item/started', 'item/backgroundTask/progress') THEN sequence ELSE NULL END) AS seq,
          MAX(CASE WHEN type = 'item/backgroundTask/completed' THEN 1 ELSE 0 END) AS done
        FROM events
        WHERE thread_id IN (SELECT thread_id FROM requested)
          AND item_kind = 'backgroundTask'
          AND type IN ('item/started', 'item/backgroundTask/progress', 'item/backgroundTask/completed')
          AND item_id IS NOT NULL
        GROUP BY thread_id, item_id
      ),
      active_bg AS (
        SELECT DISTINCT lb.thread_id
        FROM latest_bg lb
        JOIN events ev ON ev.thread_id = lb.thread_id AND ev.sequence = lb.seq
        WHERE lb.done = 0
          AND lb.seq IS NOT NULL
          AND json_extract(ev.data, '$.item.status') = 'pending'
          AND json_extract(ev.data, '$.item.taskType') IN (
            '${LOCAL_WORKFLOW_TASK_TYPE}',
            '${LOCAL_AGENT_TASK_TYPE}',
            '${LOCAL_SUBAGENT_TASK_TYPE}',
            '${LOCAL_BASH_TASK_TYPE}',
            '${LOCAL_SCRIPT_TASK_TYPE}'
          )
          AND COALESCE(json_extract(ev.data, '$.item.foreground'), 0) = 0
      )
      SELECT t.id AS id, env.host_id AS hostId
      FROM threads t
      LEFT JOIN environments env ON env.id = t.environment_id
      WHERE t.id IN (
        SELECT id FROM threads WHERE status IN (${statusList}) AND id IN (SELECT thread_id FROM requested)
        UNION SELECT thread_id FROM active_bg
        UNION SELECT thread_id FROM latest_goal_rows
      )
      ORDER BY t.id
    `,
    )
    .all(
      ...(scoped
        ? [JSON.stringify(args.threadIds), args.goalStateKind]
        : [args.goalStateKind]),
    ) as RunningThreadRow[];
  return rows;
}

function seedWorld(db: DbConnection) {
  const now = Date.now();
  const ownerId = getOwnerUserId(db);
  db.insert(hosts)
    .values([
      {
        id: "host-a",
        name: "Host A",
        type: "persistent",
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "host-b",
        name: "Host B",
        type: "persistent",
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ])
    .run();
  db.insert(projects)
    .values([
      {
        id: "proj-a",
        name: "Project A",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "proj-b",
        name: "Project B",
        createdAt: now,
        updatedAt: now,
      },
    ])
    .run();
  db.insert(environments)
    .values([
      {
        id: "env-a",
        projectId: "proj-a",
        hostId: "host-a",
        path: "/tmp/proj-a",
        isGitRepo: true,
        status: "ready",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "env-b",
        projectId: "proj-b",
        hostId: "host-b",
        path: "/tmp/proj-b",
        isGitRepo: true,
        status: "ready",
        createdAt: now,
        updatedAt: now,
      },
    ])
    .run();

  const makeThread = (opts: {
    status?: ThreadStatus;
    projectId?: string;
    environmentId?: string | null;
  }) =>
    createThread(db, noopNotifier, {
      createdByUserId: ownerId,
      projectId: opts.projectId ?? "proj-a",
      environmentId:
        opts.environmentId === undefined ? "env-a" : opts.environmentId,
      providerId: "codex",
      status: opts.status ?? "idle",
    });

  const append = (rows: AppendStoredThreadEventArgs[]) =>
    db.transaction((tx) => appendStoredThreadEventsInTransaction(tx, rows));

  return { makeThread, append };
}

function assertMatchesOracle(
  db: DbConnection,
  goalStateKind = LEGACY_CODEX_GOAL_EXTENSION_KIND,
  subsets: readonly (readonly string[])[] = [],
) {
  expect(listThreadDispatchOccupancy(db, { goalStateKind })).toEqual(
    oracleDispatchOccupancy(db, { goalStateKind }),
  );
  for (const threadIds of subsets) {
    expect(
      listThreadDispatchOccupancy(db, { goalStateKind, threadIds }),
    ).toEqual(oracleDispatchOccupancy(db, { goalStateKind, threadIds }));
  }
}

function goalPayload(status: "active" | "paused") {
  return {
    objective: "Goal",
    status,
    tokenBudget: 10_000,
    tokensUsed: 100,
    timeUsedSeconds: 5,
  };
}

function bgItem(
  id: string,
  taskType: string,
  opts: {
    status?: "pending" | "completed";
    foreground?: boolean;
    skipTranscript?: boolean;
  } = {},
) {
  const status = opts.status ?? "pending";
  return {
    id,
    type: "backgroundTask" as const,
    taskType,
    status,
    taskStatus: status === "completed" ? ("completed" as const) : ("running" as const),
    description: "Task",
    foreground: opts.foreground ?? false,
    skipTranscript: opts.skipTranscript ?? false,
  };
}

describe("listThreadDispatchOccupancy materialized projection", () => {
  it("matches the full-scan oracle across a rich matrix of thread, goal, and background-task states", () => {
    const db = createMigratedConnection();
    try {
      const { makeThread, append } = seedWorld(db);

      const tStarting = makeThread({ status: "starting", environmentId: null });
      const tActive = makeThread({ status: "active" });
      const tStopping = makeThread({
        status: "stopping",
        projectId: "proj-b",
        environmentId: "env-b",
      });
      const tIdle = makeThread({ status: "idle" });
      const tPending = makeThread({ status: "pending" });
      const tError = makeThread({ status: "error" });
      const tArchivedActive = makeThread({ status: "active" });
      archiveThread(db, noopNotifier, tArchivedActive.id);
      const tDeletedStopping = makeThread({ status: "stopping" });
      markThreadDeleted(db, noopNotifier, { threadId: tDeletedStopping.id });

      const tGoalActive = makeThread({ status: "idle" });
      const tGoalLegacyActive = makeThread({ status: "idle" });
      const tGoalCleared = makeThread({ status: "idle" });
      const tGoalPaused = makeThread({ status: "idle" });
      const tGoalStoppedOp = makeThread({ status: "idle" });
      const tGoalStoppedExit = makeThread({ status: "idle" });
      const tGoalStoppedRestart = makeThread({ status: "idle" });
      const tGoalRestartedByRequest = makeThread({ status: "idle" });
      const tGoalRestartedByTurn = makeThread({ status: "idle" });
      const tOtherExtensionKind = makeThread({ status: "idle" });
      const tArchivedGoal = makeThread({ status: "idle" });
      archiveThread(db, noopNotifier, tArchivedGoal.id);

      append([
        {
          threadId: tGoalActive.id,
          providerThreadId: "pt-1",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-1",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tGoalLegacyActive.id,
          providerThreadId: "pt-2",
          scope: threadScope(),
          type: "thread/goal/updated",
          data: {
            providerThreadId: "pt-2",
            ...goalPayload("active"),
          },
        },
        {
          threadId: tGoalCleared.id,
          providerThreadId: "pt-3",
          scope: threadScope(),
          type: "thread/goal/updated",
          data: {
            providerThreadId: "pt-3",
            ...goalPayload("active"),
          },
        },
        {
          threadId: tGoalCleared.id,
          providerThreadId: "pt-3",
          scope: threadScope(),
          type: "thread/goal/cleared",
          data: { providerThreadId: "pt-3" },
        },
        {
          threadId: tGoalPaused.id,
          providerThreadId: "pt-4",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-4",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tGoalPaused.id,
          providerThreadId: "pt-4",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-4",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("paused"),
          },
        },
        {
          threadId: tGoalStoppedOp.id,
          providerThreadId: "pt-5",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-5",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tGoalStoppedOp.id,
          providerThreadId: "pt-5",
          scope: threadScope(),
          type: "system/operation",
          data: {
            operation: THREAD_RUNTIME_STOPPED_OPERATION,
            operationId: "op-1",
            status: "completed",
            message: "Stopped",
          },
        },
        {
          threadId: tGoalStoppedExit.id,
          providerThreadId: "pt-6",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-6",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tGoalStoppedExit.id,
          providerThreadId: "pt-6",
          scope: threadScope(),
          type: "system/error",
          data: { code: "provider_process_exited", message: "Exited" },
        },
        {
          threadId: tGoalStoppedRestart.id,
          providerThreadId: "pt-7",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-7",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tGoalStoppedRestart.id,
          providerThreadId: "pt-7",
          scope: threadScope(),
          type: "system/thread/interrupted",
          data: { reason: "host-daemon-restarted" },
        },
        {
          threadId: tGoalRestartedByRequest.id,
          providerThreadId: "pt-8",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-8",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tGoalRestartedByRequest.id,
          providerThreadId: "pt-8",
          scope: threadScope(),
          type: "system/operation",
          data: {
            operation: THREAD_RUNTIME_STOPPED_OPERATION,
            operationId: "op-2",
            status: "completed",
            message: "Stopped",
          },
        },
        {
          threadId: tGoalRestartedByRequest.id,
          providerThreadId: "pt-8",
          scope: threadScope(),
          type: "client/turn/requested",
          data: {
            direction: "outbound",
            requestId: clientTurnRequestIdSchema.parse("creq_23456789ab"),
            source: "tell",
            initiator: "user",
            senderThreadId: null,
            input: [{ type: "text", text: "Continue goal", mentions: [] }],
            target: { kind: "new-turn" },
            request: { method: "turn/start", params: {} },
            execution: {
              model: "gpt-5",
              permissionMode: "full",
              reasoningLevel: "medium",
              serviceTier: "default",
              source: "client/turn/requested",
            },
          },
        },
        {
          threadId: tGoalRestartedByTurn.id,
          providerThreadId: "pt-9",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-9",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tGoalRestartedByTurn.id,
          providerThreadId: "pt-9",
          scope: threadScope(),
          type: "system/thread/interrupted",
          data: { reason: "host-daemon-restarted", cause: "host-connection-lost" },
        },
        {
          threadId: tGoalRestartedByTurn.id,
          providerThreadId: "pt-9",
          scope: turnScope("turn-resumed"),
          type: "turn/started",
          data: { providerThreadId: "pt-9" },
        },
        {
          threadId: tOtherExtensionKind.id,
          providerThreadId: "pt-10",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-10",
            kind: "other-plugin/goal",
            payload: goalPayload("active"),
          },
        },
        {
          threadId: tArchivedGoal.id,
          providerThreadId: "pt-11",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-11",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: goalPayload("active"),
          },
        },
      ]);

      const tBgPending = makeThread({ status: "idle" });
      const tBgCompleted = makeThread({ status: "idle" });
      const tBgForeground = makeThread({ status: "idle" });
      const tBgSkipTranscript = makeThread({ status: "idle" });
      const tBgMulti = makeThread({ status: "idle" });
      const tBgArchived = makeThread({ status: "idle" });
      archiveThread(db, noopNotifier, tBgArchived.id);

      append([
        {
          threadId: tBgPending.id,
          providerThreadId: "pt-bg-1",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-bg-1",
            item: bgItem("bg-1", LOCAL_BASH_TASK_TYPE),
          },
        },
        {
          threadId: tBgCompleted.id,
          providerThreadId: "pt-bg-2",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-bg-2",
            item: bgItem("bg-2", LOCAL_AGENT_TASK_TYPE),
          },
        },
        {
          threadId: tBgCompleted.id,
          providerThreadId: "pt-bg-2",
          scope: threadScope(),
          type: "item/backgroundTask/completed",
          data: {
            providerThreadId: "pt-bg-2",
            item: bgItem("bg-2", LOCAL_AGENT_TASK_TYPE, {
              status: "completed",
            }),
          },
        },
        {
          threadId: tBgForeground.id,
          providerThreadId: "pt-bg-3",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-bg-3",
            item: bgItem("bg-3", LOCAL_SCRIPT_TASK_TYPE, { foreground: true }),
          },
        },
        {
          threadId: tBgSkipTranscript.id,
          providerThreadId: "pt-bg-4",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-bg-4",
            item: bgItem("bg-4", LOCAL_WORKFLOW_TASK_TYPE, {
              skipTranscript: true,
            }),
          },
        },
        {
          threadId: tBgMulti.id,
          providerThreadId: "pt-bg-5",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-bg-5",
            item: bgItem("bg-5a", LOCAL_SUBAGENT_TASK_TYPE),
          },
        },
        {
          threadId: tBgMulti.id,
          providerThreadId: "pt-bg-5",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-bg-5",
            item: bgItem("bg-5b", LOCAL_BASH_TASK_TYPE),
          },
        },
        {
          threadId: tBgMulti.id,
          providerThreadId: "pt-bg-5",
          scope: threadScope(),
          type: "item/backgroundTask/completed",
          data: {
            providerThreadId: "pt-bg-5",
            item: bgItem("bg-5a", LOCAL_SUBAGENT_TASK_TYPE, {
              status: "completed",
            }),
          },
        },
        {
          threadId: tBgArchived.id,
          providerThreadId: "pt-bg-6",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-bg-6",
            item: bgItem("bg-6", LOCAL_AGENT_TASK_TYPE),
          },
        },
      ]);

      const allIds = [
        tStarting.id,
        tActive.id,
        tStopping.id,
        tIdle.id,
        tPending.id,
        tError.id,
        tArchivedActive.id,
        tDeletedStopping.id,
        tGoalActive.id,
        tGoalLegacyActive.id,
        tGoalCleared.id,
        tGoalPaused.id,
        tGoalStoppedOp.id,
        tGoalStoppedExit.id,
        tGoalStoppedRestart.id,
        tGoalRestartedByRequest.id,
        tGoalRestartedByTurn.id,
        tOtherExtensionKind.id,
        tArchivedGoal.id,
        tBgPending.id,
        tBgCompleted.id,
        tBgForeground.id,
        tBgSkipTranscript.id,
        tBgMulti.id,
        tBgArchived.id,
      ];

      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [],
        [tActive.id],
        [tIdle.id, tGoalActive.id, tBgPending.id, "nonexistent-thread"],
        allIds,
      ]);
      assertMatchesOracle(db, "other-plugin/goal", [[tOtherExtensionKind.id]]);

      db.update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, tActive.id))
        .run();
      db.update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, tIdle.id))
        .run();
      updateThread(db, noopNotifier, tIdle.id, { environmentId: "env-b" });
      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [tActive.id, tIdle.id],
      ]);

      append([
        {
          threadId: tBgMulti.id,
          providerThreadId: "pt-bg-5",
          scope: threadScope(),
          type: "item/backgroundTask/completed",
          data: {
            providerThreadId: "pt-bg-5",
            item: bgItem("bg-5b", LOCAL_BASH_TASK_TYPE, {
              status: "completed",
            }),
          },
        },
      ]);
      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [tBgMulti.id],
      ]);
      db.delete(events)
        .where(
          sql`${events.threadId} = ${tBgMulti.id} AND ${events.type} = 'item/backgroundTask/completed' AND ${events.itemId} = 'bg-5b'`,
        )
        .run();
      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [tBgMulti.id],
      ]);

      append([
        {
          threadId: tGoalActive.id,
          providerThreadId: "pt-1",
          scope: threadScope(),
          type: "thread/goal/cleared",
          data: { providerThreadId: "pt-1" },
        },
      ]);
      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [tGoalActive.id],
      ]);
      db.delete(events)
        .where(
          sql`${events.threadId} = ${tGoalActive.id} AND ${events.type} = 'thread/goal/cleared'`,
        )
        .run();
      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [tGoalActive.id],
      ]);

      deleteThread(db, noopNotifier, tArchivedActive.id);
      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [tArchivedActive.id],
      ]);
      db.delete(projects).where(eq(projects.id, "proj-b")).run();
      assertMatchesOracle(db, LEGACY_CODEX_GOAL_EXTENSION_KIND, [
        [tStopping.id],
      ]);
    } finally {
      db.$client.close();
    }
  });

  it("preserves ACID consistency across transaction rollbacks (both cold and warm)", () => {
    const db = createMigratedConnection();
    try {
      const { makeThread, append } = seedWorld(db);
      const t1 = makeThread({ status: "idle" });

      expect(() =>
        db.transaction((tx) => {
          tx.update(threads)
            .set({ status: "active" })
            .where(eq(threads.id, t1.id))
            .run();
          expect(
            listThreadDispatchOccupancy(tx, {
              goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            }),
          ).toEqual([{ id: t1.id, hostId: "host-a" }]);
          throw new Error("rollback-cold");
        }),
      ).toThrow("rollback-cold");

      expect(
        listThreadDispatchOccupancy(db, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }),
      ).toEqual([]);

      const t2 = makeThread({ status: "idle" });
      const t3 = makeThread({ status: "idle" });
      expect(() =>
        db.transaction((tx) => {
          tx.update(threads)
            .set({ status: "starting" })
            .where(eq(threads.id, t1.id))
            .run();
          appendStoredThreadEventsInTransaction(tx, [
            {
              threadId: t2.id,
              providerThreadId: "pt-tx-2",
              scope: threadScope(),
              type: "thread/extensionState/updated",
              data: {
                providerThreadId: "pt-tx-2",
                kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
                payload: { objective: "Tx goal", status: "active" },
              },
            },
            {
              threadId: t3.id,
              providerThreadId: "pt-tx-3",
              scope: threadScope(),
              type: "item/started",
              data: {
                providerThreadId: "pt-tx-3",
                item: bgItem("tx-bg", LOCAL_BASH_TASK_TYPE),
              },
            },
          ]);
          expect(
            listThreadDispatchOccupancy(tx, {
              goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            }).map((r) => r.id),
          ).toEqual([t1.id, t2.id, t3.id].sort());
          throw new Error("rollback-warm");
        }),
      ).toThrow("rollback-warm");

      expect(
        listThreadDispatchOccupancy(db, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }),
      ).toEqual([]);

      append([
        {
          threadId: t2.id,
          providerThreadId: "pt-tx-2",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-tx-2",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: { objective: "Committed goal", status: "active" },
          },
        },
      ]);
      expect(
        listThreadDispatchOccupancy(db, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }),
      ).toEqual([{ id: t2.id, hostId: "host-a" }]);
    } finally {
      db.$client.close();
    }
  });

  it("restores exact occupancy across cold DB reopen and detects external connection writes via data_version", () => {
    const dir = mkdtempSync(join(tmpdir(), "bb-dispatch-occ-"));
    const dbPath = join(dir, "test.db");
    let connA: DbConnection | undefined;
    let connB: DbConnection | undefined;
    let reopened: DbConnection | undefined;
    try {
      connA = createConnection(dbPath);
      migrate(connA);
      const { makeThread, append } = seedWorld(connA);
      const tStatus = makeThread({ status: "active" });
      const tGoal = makeThread({ status: "idle" });
      const tBg = makeThread({ status: "idle" });
      const tIdle = makeThread({ status: "idle" });

      append([
        {
          threadId: tGoal.id,
          providerThreadId: "pt-p-1",
          scope: threadScope(),
          type: "thread/extensionState/updated",
          data: {
            providerThreadId: "pt-p-1",
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: { objective: "Persist goal", status: "active" },
          },
        },
        {
          threadId: tBg.id,
          providerThreadId: "pt-p-2",
          scope: threadScope(),
          type: "item/started",
          data: {
            providerThreadId: "pt-p-2",
            item: bgItem("persist-bg", LOCAL_AGENT_TASK_TYPE),
          },
        },
      ]);

      const initial = listThreadDispatchOccupancy(connA, {
        goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
      });
      expect(initial.map((r) => r.id)).toEqual(
        [tStatus.id, tGoal.id, tBg.id].sort(),
      );

      connB = createConnection(dbPath);
      connB
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, tStatus.id))
        .run();
      connB
        .update(threads)
        .set({ status: "stopping" })
        .where(eq(threads.id, tIdle.id))
        .run();
      connB.transaction((tx) =>
        appendStoredThreadEventsInTransaction(tx, [
          {
            threadId: tBg.id,
            providerThreadId: "pt-p-2",
            scope: threadScope(),
            type: "item/backgroundTask/completed",
            data: {
              providerThreadId: "pt-p-2",
              item: bgItem("persist-bg", LOCAL_AGENT_TASK_TYPE, {
                status: "completed",
              }),
            },
          },
        ]),
      );

      expect(
        listThreadDispatchOccupancy(connA, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }).map((r) => r.id),
      ).toEqual([tGoal.id, tIdle.id].sort());

      connA.$client.close();
      connA = undefined;
      connB.$client.close();
      connB = undefined;

      reopened = createConnection(dbPath);
      migrate(reopened);
      expect(
        listThreadDispatchOccupancy(reopened, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }),
      ).toEqual(
        oracleDispatchOccupancy(reopened, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }),
      );
      expect(
        listThreadDispatchOccupancy(reopened, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }).map((r) => r.id),
      ).toEqual([tGoal.id, tIdle.id].sort());
    } finally {
      connA?.$client.close();
      connB?.$client.close();
      reopened?.$client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("avoids scanning threads or events on steady-state unscoped reads", () => {
    const loggedSql: string[] = [];
    const db = createMigratedConnection({
      slowQueryThresholdMs: 0,
      slowQueryLogger: {
        info(fields) {
          loggedSql.push(fields.sql);
        },
      },
    });
    try {
      const { makeThread, append } = seedWorld(db);
      for (let i = 0; i < 200; i += 1) {
        const t = makeThread({ status: i === 0 ? "active" : "idle" });
        if (i < 160) archiveThread(db, noopNotifier, t.id);
        if (i % 10 === 0) {
          append([
            {
              threadId: t.id,
              providerThreadId: `pt-s-${i}`,
              scope: threadScope(),
              type: "item/started",
              data: {
                providerThreadId: `pt-s-${i}`,
                item: bgItem(`bg-${i}`, LOCAL_BASH_TASK_TYPE),
              },
            },
            {
              threadId: t.id,
              providerThreadId: `pt-s-${i}`,
              scope: threadScope(),
              type: "item/backgroundTask/completed",
              data: {
                providerThreadId: `pt-s-${i}`,
                item: bgItem(`bg-${i}`, LOCAL_BASH_TASK_TYPE, {
                  status: "completed",
                }),
              },
            },
          ]);
        }
      }

      expect(
        listThreadDispatchOccupancy(db, {
          goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
        }),
      ).toHaveLength(1);

      loggedSql.length = 0;
      const rows = listThreadDispatchOccupancy(db, {
        goalStateKind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
      });
      expect(rows).toHaveLength(1);
      expect(loggedSql.some((s) => /\bFROM\s+events\b/i.test(s))).toBe(false);
      expect(
        loggedSql.some((s) => s.includes("bb_dispatch_status_occupancy")),
      ).toBe(true);

      const readSql = loggedSql.find((s) =>
        s.includes("bb_dispatch_status_occupancy"),
      )!;
      const plan = (
        db.$client
          .prepare(`EXPLAIN QUERY PLAN ${readSql}`)
          .all(LEGACY_CODEX_GOAL_EXTENSION_KIND) as Array<{ detail: string }>
      )
        .map((step) => step.detail)
        .join(" | ");
      expect(plan).not.toMatch(/\bSCAN threads\b/);
      expect(plan).not.toContain("events");
    } finally {
      db.$client.close();
    }
  });
});
