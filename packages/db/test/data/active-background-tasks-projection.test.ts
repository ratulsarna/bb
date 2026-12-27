import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SCRIPT_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  turnScope,
} from "@bb/domain";
import { createConnection, type DbQueryConnection } from "../../src/connection.js";
import { migrate } from "../../src/migrate.js";
import { events } from "../../src/schema.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import {
  insertEvents,
  listActiveBackgroundTaskCountsByThreadIds,
  type ActiveBackgroundTaskCountRow,
} from "../../src/data/events.js";

function taskData(args: {
  foreground?: boolean;
  itemId: string;
  skipTranscript?: boolean;
  status?: string;
  taskType: string;
}): string {
  return JSON.stringify({
    item: {
      id: args.itemId,
      type: "backgroundTask",
      taskType: args.taskType,
      description: `task ${args.itemId}`,
      status: args.status ?? "pending",
      taskStatus: (args.status ?? "pending") === "pending" ? "running" : "completed",
      ...(args.skipTranscript !== undefined
        ? { skipTranscript: args.skipTranscript }
        : {}),
      ...(args.foreground !== undefined ? { foreground: args.foreground } : {}),
    },
  });
}

function referenceActiveBackgroundTaskCounts(
  db: DbQueryConnection,
  args: { includeSkippedTranscript?: boolean; threadIds?: readonly string[] },
): ActiveBackgroundTaskCountRow[] {
  const sqlite = "$client" in db ? db.$client : null;
  if (!sqlite) throw new Error("expected root connection");
  const scoped = args.threadIds !== undefined;
  if (scoped && args.threadIds!.length === 0) return [];
  const includeSkipped = args.includeSkippedTranscript === true ? 1 : 0;
  const whereThread = scoped
    ? "events.thread_id IN (SELECT CAST(value AS text) FROM json_each(?))"
    : "events.thread_id IN (SELECT id FROM threads)";
  const sql = `
    WITH latest_background_task_state AS (
      SELECT
        events.thread_id AS thread_id,
        events.item_id AS item_id,
        MAX(
          CASE
            WHEN events.type IN ('item/started', 'item/backgroundTask/progress')
              THEN events.sequence
            ELSE NULL
          END
        ) AS sequence,
        MAX(
          CASE
            WHEN events.type = 'item/backgroundTask/completed' THEN 1
            ELSE 0
          END
        ) AS is_completed
      FROM events
      WHERE ${whereThread}
        AND events.item_kind = 'backgroundTask'
        AND events.type IN ('item/started', 'item/backgroundTask/progress', 'item/backgroundTask/completed')
        AND events.item_id IS NOT NULL
      GROUP BY events.thread_id, events.item_id
    )
    SELECT
      active_event.thread_id AS threadId,
      SUM(CASE WHEN json_extract(active_event.data, '$.item.taskType') = '${LOCAL_WORKFLOW_TASK_TYPE}' THEN 1 ELSE 0 END) AS activeWorkflowCount,
      SUM(CASE WHEN json_extract(active_event.data, '$.item.taskType') IN ('${LOCAL_AGENT_TASK_TYPE}', '${LOCAL_SUBAGENT_TASK_TYPE}') THEN 1 ELSE 0 END) AS activeBackgroundAgentCount,
      SUM(CASE WHEN json_extract(active_event.data, '$.item.taskType') IN ('${LOCAL_BASH_TASK_TYPE}', '${LOCAL_SCRIPT_TASK_TYPE}') THEN 1 ELSE 0 END) AS activeBackgroundCommandCount
    FROM latest_background_task_state latest
    JOIN events active_event
      ON active_event.thread_id = latest.thread_id
      AND active_event.sequence = latest.sequence
    WHERE latest.is_completed = 0
      AND latest.sequence IS NOT NULL
      AND json_extract(active_event.data, '$.item.status') = 'pending'
      AND json_extract(active_event.data, '$.item.taskType') IN (
        '${LOCAL_WORKFLOW_TASK_TYPE}',
        '${LOCAL_AGENT_TASK_TYPE}',
        '${LOCAL_SUBAGENT_TASK_TYPE}',
        '${LOCAL_BASH_TASK_TYPE}',
        '${LOCAL_SCRIPT_TASK_TYPE}'
      )
      AND (? = 1 OR COALESCE(json_extract(active_event.data, '$.item.skipTranscript'), 0) = 0)
      AND COALESCE(json_extract(active_event.data, '$.item.foreground'), 0) = 0
    GROUP BY active_event.thread_id
    ORDER BY active_event.thread_id
  `;
  const stmt = sqlite.prepare(sql);
  const rows = (
    scoped
      ? stmt.all(JSON.stringify(args.threadIds), includeSkipped)
      : stmt.all(includeSkipped)
  ) as ActiveBackgroundTaskCountRow[];
  return rows.sort((a, b) =>
    a.threadId < b.threadId ? -1 : a.threadId > b.threadId ? 1 : 0,
  );
}

function assertExactParity(
  db: ReturnType<typeof createMigratedConnection>,
  threadIds: readonly string[],
): void {
  for (const includeSkippedTranscript of [false, true]) {
    expect(
      listActiveBackgroundTaskCountsByThreadIds(db, {
        includeSkippedTranscript,
      }),
    ).toEqual(
      referenceActiveBackgroundTaskCounts(db, { includeSkippedTranscript }),
    );
    expect(
      listActiveBackgroundTaskCountsByThreadIds(db, {
        includeSkippedTranscript,
        threadIds,
      }),
    ).toEqual(
      referenceActiveBackgroundTaskCounts(db, {
        includeSkippedTranscript,
        threadIds,
      }),
    );
    expect(
      listActiveBackgroundTaskCountsByThreadIds(db, {
        includeSkippedTranscript,
        threadIds: [...threadIds, ...threadIds, "thr_nonexistent"],
      }),
    ).toEqual(
      referenceActiveBackgroundTaskCounts(db, {
        includeSkippedTranscript,
        threadIds,
      }),
    );
    expect(
      listActiveBackgroundTaskCountsByThreadIds(db, {
        includeSkippedTranscript,
        threadIds: [],
      }),
    ).toEqual([]);
  }
}

function setupFixture() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "bg-proj-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "bg-proj",
    source: { type: "local_path", hostId: host.id, path: "/tmp/bg-proj" },
  });
  const ownerId = getOwnerUserId(db);
  const t1 = createThread(db, noopNotifier, {
    createdByUserId: ownerId,
    projectId: project.id,
    providerId: "codex",
  });
  const t2 = createThread(db, noopNotifier, {
    createdByUserId: ownerId,
    projectId: project.id,
    providerId: "codex",
  });
  return { db, host, ownerId, project, t1, t2 };
}

describe("active background tasks temp projection", () => {
  it("maintains exact parity across inserts, out-of-order writes, updates, deletes, and cascades", () => {
    const { db, ownerId, project, t1, t2 } = setupFixture();
    try {
      const t3 = createThread(db, noopNotifier, {
        createdByUserId: ownerId,
        projectId: project.id,
        providerId: "codex",
      });
      const allIds = [t1.id, t2.id, t3.id];

      assertExactParity(db, allIds);

      insertEvents(db, noopNotifier, [
        {
          threadId: t1.id,
          sequence: 1,
          scope: turnScope("turn-1"),
          type: "item/started",
          itemId: "wf-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "wf-1",
            taskType: LOCAL_WORKFLOW_TASK_TYPE,
            skipTranscript: false,
            foreground: false,
          }),
        },
        {
          threadId: t1.id,
          sequence: 2,
          scope: turnScope("turn-1"),
          type: "item/started",
          itemId: "wf-skip",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "wf-skip",
            taskType: LOCAL_WORKFLOW_TASK_TYPE,
            skipTranscript: true,
            foreground: false,
          }),
        },
        {
          threadId: t1.id,
          sequence: 3,
          scope: turnScope("turn-1"),
          type: "item/started",
          itemId: "fg-ignored",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "fg-ignored",
            taskType: LOCAL_AGENT_TASK_TYPE,
            foreground: true,
          }),
        },
        {
          threadId: t2.id,
          sequence: 1,
          scope: turnScope("turn-2"),
          type: "item/started",
          itemId: "subagent-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "subagent-1",
            taskType: LOCAL_SUBAGENT_TASK_TYPE,
          }),
        },
        {
          threadId: t2.id,
          sequence: 2,
          scope: turnScope("turn-2"),
          type: "item/started",
          itemId: "script-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "script-1",
            taskType: LOCAL_SCRIPT_TASK_TYPE,
          }),
        },
        {
          threadId: t3.id,
          sequence: 1,
          scope: turnScope("turn-3"),
          type: "item/started",
          itemId: "bash-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "bash-1",
            taskType: LOCAL_BASH_TASK_TYPE,
          }),
        },
      ]);
      assertExactParity(db, allIds);

      insertEvents(db, noopNotifier, [
        {
          threadId: t1.id,
          sequence: 10,
          scope: turnScope("turn-1"),
          type: "item/backgroundTask/progress",
          itemId: "wf-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "wf-1",
            taskType: LOCAL_AGENT_TASK_TYPE,
            skipTranscript: true,
          }),
        },
      ]);
      assertExactParity(db, allIds);

      insertEvents(db, noopNotifier, [
        {
          threadId: t1.id,
          sequence: 5,
          scope: turnScope("turn-1"),
          type: "item/backgroundTask/progress",
          itemId: "wf-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "wf-1",
            taskType: LOCAL_BASH_TASK_TYPE,
            skipTranscript: false,
          }),
        },
      ]);
      assertExactParity(db, allIds);

      insertEvents(db, noopNotifier, [
        {
          threadId: t1.id,
          sequence: 11,
          scope: turnScope("turn-1"),
          type: "item/backgroundTask/completed",
          itemId: "wf-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "wf-1",
            taskType: LOCAL_AGENT_TASK_TYPE,
            status: "completed",
          }),
        },
      ]);
      assertExactParity(db, allIds);

      insertEvents(db, noopNotifier, [
        {
          threadId: t1.id,
          sequence: 12,
          scope: turnScope("turn-1"),
          type: "item/backgroundTask/progress",
          itemId: "wf-1",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "wf-1",
            taskType: LOCAL_AGENT_TASK_TYPE,
            status: "pending",
          }),
        },
      ]);
      assertExactParity(db, allIds);

      db.$client
        .prepare(
          "DELETE FROM events WHERE thread_id = ? AND item_id = ? AND type = 'item/backgroundTask/completed'",
        )
        .run(t1.id, "wf-1");
      assertExactParity(db, allIds);

      db.$client
        .prepare("UPDATE events SET data = ? WHERE thread_id = ? AND sequence = 12")
        .run(
          taskData({
            itemId: "wf-1",
            taskType: LOCAL_WORKFLOW_TASK_TYPE,
            status: "completed",
          }),
          t1.id,
        );
      assertExactParity(db, allIds);

      db.$client
        .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = 12")
        .run(t1.id);
      assertExactParity(db, allIds);

      db.$client
        .prepare("UPDATE events SET item_kind = 'toolCall' WHERE thread_id = ? AND item_id = 'script-1'")
        .run(t2.id);
      assertExactParity(db, allIds);

      db.$client
        .prepare("UPDATE events SET item_kind = 'backgroundTask' WHERE thread_id = ? AND item_id = 'script-1'")
        .run(t2.id);
      assertExactParity(db, allIds);

      db.$client.prepare("DELETE FROM threads WHERE id = ?").run(t2.id);
      assertExactParity(db, allIds);

      db.$client.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
      assertExactParity(db, allIds);
    } finally {
      db.$client.close();
    }
  });

  it("maintains transactional ACID parity across rollbacks and nested savepoints", () => {
    const { db, t1 } = setupFixture();
    try {
      expect(() =>
        db.transaction((tx) => {
          tx.insert(events)
            .values({
              id: "evt-rb-1",
              threadId: t1.id,
              scopeKind: "turn",
              turnId: "turn-1",
              sequence: 1,
              type: "item/started",
              itemId: "rolled-back-before-init",
              itemKind: "backgroundTask",
              parentToolCallId: null,
              data: taskData({
                itemId: "rolled-back-before-init",
                taskType: LOCAL_WORKFLOW_TASK_TYPE,
              }),
              createdAt: 1,
            })
            .run();
          expect(
            listActiveBackgroundTaskCountsByThreadIds(tx, {
              threadIds: [t1.id],
            }),
          ).toEqual([
            {
              threadId: t1.id,
              activeWorkflowCount: 1,
              activeBackgroundAgentCount: 0,
              activeBackgroundCommandCount: 0,
            },
          ]);
          throw new Error("rollback lazy init");
        }),
      ).toThrow("rollback lazy init");

      assertExactParity(db, [t1.id]);

      expect(() =>
        db.transaction((tx) => {
          tx.insert(events)
            .values({
              id: "evt-rb-2",
              threadId: t1.id,
              scopeKind: "turn",
              turnId: "turn-1",
              sequence: 1,
              type: "item/started",
              itemId: "rolled-back-after-init",
              itemKind: "backgroundTask",
              parentToolCallId: null,
              data: taskData({
                itemId: "rolled-back-after-init",
                taskType: LOCAL_AGENT_TASK_TYPE,
              }),
              createdAt: 1,
            })
            .run();
          expect(
            listActiveBackgroundTaskCountsByThreadIds(tx, {
              threadIds: [t1.id],
            }),
          ).toHaveLength(1);
          throw new Error("rollback post init");
        }),
      ).toThrow("rollback post init");

      assertExactParity(db, [t1.id]);

      db.transaction((tx) => {
        tx.insert(events)
          .values({
            id: "evt-outer-1",
            threadId: t1.id,
            scopeKind: "turn",
            turnId: "turn-1",
            sequence: 1,
            type: "item/started",
            itemId: "outer-kept",
            itemKind: "backgroundTask",
            parentToolCallId: null,
            data: taskData({
              itemId: "outer-kept",
              taskType: LOCAL_BASH_TASK_TYPE,
            }),
            createdAt: 1,
          })
          .run();
        expect(() =>
          tx.transaction((nested) => {
            nested
              .insert(events)
              .values({
                id: "evt-inner-2",
                threadId: t1.id,
                scopeKind: "turn",
                turnId: "turn-1",
                sequence: 2,
                type: "item/started",
                itemId: "inner-rolled-back",
                itemKind: "backgroundTask",
                parentToolCallId: null,
                data: taskData({
                  itemId: "inner-rolled-back",
                  taskType: LOCAL_WORKFLOW_TASK_TYPE,
                }),
                createdAt: 2,
              })
              .run();
            expect(
              listActiveBackgroundTaskCountsByThreadIds(nested, {
                threadIds: [t1.id],
              }),
            ).toEqual([
              {
                threadId: t1.id,
                activeWorkflowCount: 1,
                activeBackgroundAgentCount: 0,
                activeBackgroundCommandCount: 1,
              },
            ]);
            throw new Error("rollback savepoint");
          }),
        ).toThrow("rollback savepoint");
      });

      assertExactParity(db, [t1.id]);
      expect(
        listActiveBackgroundTaskCountsByThreadIds(db, { threadIds: [t1.id] }),
      ).toEqual([
        {
          threadId: t1.id,
          activeWorkflowCount: 0,
          activeBackgroundAgentCount: 0,
          activeBackgroundCommandCount: 1,
        },
      ]);
    } finally {
      db.$client.close();
    }
  });

  it("rebuilds automatically when another SQLite connection writes to the database", () => {
    const dir = mkdtempSync(join(tmpdir(), "bb-bg-proj-multi-"));
    const dbPath = join(dir, "test.db");
    const db1 = createConnection(dbPath);
    const db2 = createConnection(dbPath);
    try {
      migrate(db1);
      const host = upsertHost(db1, noopNotifier, { name: "multi-host" });
      const { project } = createProject(db1, noopNotifier, {
        name: "multi-proj",
        source: { type: "local_path", hostId: host.id, path: "/tmp/multi" },
      });
      const thread = createThread(db1, noopNotifier, {
        createdByUserId: getOwnerUserId(db1),
        projectId: project.id,
        providerId: "codex",
      });

      expect(
        listActiveBackgroundTaskCountsByThreadIds(db1, {
          threadIds: [thread.id],
        }),
      ).toEqual([]);

      insertEvents(db2, noopNotifier, [
        {
          threadId: thread.id,
          sequence: 1,
          scope: turnScope("turn-1"),
          type: "item/started",
          itemId: "remote-task",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "remote-task",
            taskType: LOCAL_WORKFLOW_TASK_TYPE,
          }),
        },
      ]);

      expect(
        listActiveBackgroundTaskCountsByThreadIds(db1, {
          threadIds: [thread.id],
        }),
      ).toEqual([
        {
          threadId: thread.id,
          activeWorkflowCount: 1,
          activeBackgroundAgentCount: 0,
          activeBackgroundCommandCount: 0,
        },
      ]);

      insertEvents(db2, noopNotifier, [
        {
          threadId: thread.id,
          sequence: 2,
          scope: turnScope("turn-1"),
          type: "item/backgroundTask/completed",
          itemId: "remote-task",
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: taskData({
            itemId: "remote-task",
            taskType: LOCAL_WORKFLOW_TASK_TYPE,
            status: "completed",
          }),
        },
      ]);

      expect(
        listActiveBackgroundTaskCountsByThreadIds(db1, {
          threadIds: [thread.id],
        }),
      ).toEqual([]);
    } finally {
      db1.$client.close();
      db2.$client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
