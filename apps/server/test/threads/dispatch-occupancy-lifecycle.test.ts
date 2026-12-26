import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getLatestThreadSequence,
  getThread,
  listQueuedThreadMessages,
} from "@bb/db";
import { LOCAL_BASH_TASK_TYPE, threadScope, turnScope } from "@bb/domain";
import { threadRunningResponseSchema } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initDb } from "../../src/db.js";
import { handleDaemonSocketClosed } from "../../src/internal/session-owner-side-effects.js";
import { setPluginHookProvider } from "../../src/services/plugins/plugin-hook-registry.js";
import { listRunningThreadsWithIntendedHosts } from "../../src/services/threads/dispatch-attempt.js";
import {
  interruptActiveThreadsForHost,
  reconcileDaemonReportedThreads,
} from "../../src/services/threads/thread-lifecycle.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  installAdmissionHooks,
  postDispatchEvents,
  seedDispatchGoal,
  seedDispatchThread,
} from "../helpers/dispatch-admission.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedStoredEvent } from "../helpers/seed.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

afterEach(() => setPluginHookProvider(undefined));

describe("dispatch occupancy lifecycle", () => {
  it("serializes concurrent dispatches competing for a single slot and wakes the queued waiter on completion", async () => {
    await withTestHarness(async (harness) => {
      const first = seedDispatchThread(harness, { hostId: "slot-host" });
      const second = seedDispatchThread(harness, { hostId: "slot-host-2" });

      installAdmissionHooks([
        {
          pluginId: "capacity-1",
          experimental_enforcement: "strict",
          handler: () =>
            listRunningThreadsWithIntendedHosts(harness.deps, true).length >= 1
              ? { action: "wait", reason: "Capacity 1 full" }
              : { action: "proceed" },
        },
      ]);

      const [r1, r2] = await Promise.all([
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          thread: first.thread,
          payload: { input: textInput("Job 1"), mode: "auto" },
        }),
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          thread: second.thread,
          payload: { input: textInput("Job 2"), mode: "auto" },
        }),
      ]);

      expect([r1.delivery, r2.delivery].sort()).toEqual(["queued", "sent"]);
      const winner = r1.delivery === "sent" ? first : second;
      const loser = r1.delivery === "sent" ? second : first;

      expect(
        listRunningThreadsWithIntendedHosts(harness.deps, true).map(
          (row) => row.id,
        ),
      ).toEqual([winner.thread.id]);

      const submit = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" &&
          command.threadId === winner.thread.id,
      );
      await reportQueuedCommandSuccess(harness, submit, {
        trace: { spans: [] },
      });
      expect(
        (
          await postDispatchEvents(harness, winner.session, [
            {
              type: "turn/started",
              threadId: winner.thread.id,
              providerThreadId: winner.providerThreadId,
              scope: turnScope("concurrent-turn-1"),
            },
            {
              type: "turn/completed",
              threadId: winner.thread.id,
              providerThreadId: winner.providerThreadId,
              scope: turnScope("concurrent-turn-1"),
              status: "completed",
            },
          ])
        ).status,
      ).toBe(200);
      expect(getThread(harness.db, winner.thread.id)?.status).toBe("idle");

      await vi.waitFor(() =>
        expect(getThread(harness.db, loser.thread.id)?.status).toBe("active"),
      );
      expect(listQueuedThreadMessages(harness.db, loser.thread.id)).toEqual([]);
      expect(
        listRunningThreadsWithIntendedHosts(harness.deps, true).map(
          (row) => row.id,
        ),
      ).toEqual([loser.thread.id]);
    });
  });

  it("preserves exact occupancy across a full server restart from on-disk SQLite and releases after completion", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bb-occ-restart-"));
    const dbPath = join(dir, "bb.db");
    const noopLogger = {
      info() {},
      warn() {},
      error() {},
    };
    let server1: Awaited<ReturnType<typeof startTestServer>> | undefined;
    let server2: Awaited<ReturnType<typeof startTestServer>> | undefined;

    try {
      const db1 = initDb(dbPath, { dataDir: dir, logger: noopLogger });
      server1 = await startTestServer({
        restartOn: { dataDir: dir, db: db1 },
        seedFirstPartyProviders: false,
      });

      const activeThread = seedDispatchThread(server1, {
        hostId: "restart-host-a",
        status: "active",
      });
      const goalThread = seedDispatchThread(server1, {
        hostId: "restart-host-b",
        status: "idle",
      });
      seedDispatchGoal(server1, goalThread);
      const bgThread = seedDispatchThread(server1, {
        hostId: "restart-host-c",
        status: "idle",
      });
      seedStoredEvent(server1.deps, {
        threadId: bgThread.thread.id,
        sequence:
          getLatestThreadSequence(server1.db, {
            threadId: bgThread.thread.id,
          }) + 1,
        type: "item/started",
        providerThreadId: bgThread.providerThreadId,
        scope: threadScope(),
        itemId: "restart-bg-1",
        itemKind: "backgroundTask",
        data: {
          item: {
            id: "restart-bg-1",
            type: "backgroundTask",
            taskType: LOCAL_BASH_TASK_TYPE,
            status: "pending",
            taskStatus: "running",
            description: "Running across restart",
            foreground: false,
            skipTranscript: false,
          },
        },
      });
      seedDispatchThread(server1, {
        hostId: "restart-host-d",
        status: "idle",
      });

      const expectedBefore = [
        { id: activeThread.thread.id, hostId: activeThread.host.id },
        { id: goalThread.thread.id, hostId: goalThread.host.id },
        { id: bgThread.thread.id, hostId: bgThread.host.id },
      ].sort((a, b) => a.id.localeCompare(b.id));

      const beforeRes = await fetch(
        `${server1.baseUrl}/api/v1/threads/running?experimental_includeDispatchOccupancy=true`,
        { headers: { Authorization: server1.localAuthorization } },
      );
      expect(beforeRes.status).toBe(200);
      expect(
        threadRunningResponseSchema.parse(await readJson(beforeRes)),
      ).toEqual(expectedBefore);

      await server1.shutdown();
      server1 = undefined;

      const db2 = initDb(dbPath, { dataDir: dir, logger: noopLogger });
      server2 = await startTestServer({
        restartOn: { dataDir: dir, db: db2 },
        seedFirstPartyProviders: false,
      });

      const afterRes = await fetch(
        `${server2.baseUrl}/api/v1/threads/running?experimental_includeDispatchOccupancy=true`,
        { headers: { Authorization: server2.localAuthorization } },
      );
      expect(afterRes.status).toBe(200);
      expect(
        threadRunningResponseSchema.parse(await readJson(afterRes)),
      ).toEqual(expectedBefore);

      seedStoredEvent(server2.deps, {
        threadId: bgThread.thread.id,
        sequence:
          getLatestThreadSequence(server2.db, {
            threadId: bgThread.thread.id,
          }) + 1,
        type: "item/backgroundTask/completed",
        providerThreadId: bgThread.providerThreadId,
        scope: threadScope(),
        itemId: "restart-bg-1",
        itemKind: "backgroundTask",
        data: {
          item: {
            id: "restart-bg-1",
            type: "backgroundTask",
            taskType: LOCAL_BASH_TASK_TYPE,
            status: "completed",
            taskStatus: "completed",
            description: "Done after restart",
            foreground: false,
            skipTranscript: false,
          },
        },
      });

      const afterCompleteRes = await fetch(
        `${server2.baseUrl}/api/v1/threads/running?experimental_includeDispatchOccupancy=true`,
        { headers: { Authorization: server2.localAuthorization } },
      );
      expect(afterCompleteRes.status).toBe(200);
      expect(
        threadRunningResponseSchema.parse(await readJson(afterCompleteRes)),
      ).toEqual(expectedBefore.filter((row) => row.id !== bgThread.thread.id));
    } finally {
      await server1?.shutdown();
      await server2?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles daemon disconnect, same-instance resume, and fresh-instance reconnect release", async () => {
    await withTestHarness(async (harness) => {
      const occupied = seedDispatchThread(harness, {
        hostId: "reconnect-host",
        status: "idle",
      });
      seedDispatchGoal(harness, occupied);

      const waiter = seedDispatchThread(harness, {
        hostId: "reconnect-waiter",
        status: "idle",
      });
      installAdmissionHooks([
        {
          pluginId: "capacity",
          experimental_enforcement: "strict",
          handler: () =>
            listRunningThreadsWithIntendedHosts(harness.deps, true).some(
              (row) => row.id === occupied.thread.id,
            )
              ? { action: "wait", reason: "Occupied" }
              : { action: "proceed" },
        },
      ]);

      await expect(
        acceptThreadSendRequest(harness.deps, {
          senderUserId: null,
          thread: waiter.thread,
          payload: { input: textInput("Queued"), mode: "auto" },
        }),
      ).resolves.toMatchObject({ delivery: "queued" });

      handleDaemonSocketClosed(harness.deps, {
        sessionId: occupied.session.id,
      });
      await reconcileDaemonReportedThreads(harness.deps, {
        hostId: occupied.host.id,
        activeThreadIds: [],
        turnCommandThreadIds: [],
        undeliveredEventThreadIds: [],
        sameDaemonInstance: true,
      });
      expect(
        listRunningThreadsWithIntendedHosts(harness.deps, true).some(
          (row) => row.id === occupied.thread.id,
        ),
      ).toBe(true);
      expect(getThread(harness.db, waiter.thread.id)?.status).toBe("idle");

      interruptActiveThreadsForHost(harness.deps, {
        hostId: occupied.host.id,
        includeStopping: false,
        reason: "host-daemon-restarted",
        resumingThreadIds: new Set(),
      });
      await reconcileDaemonReportedThreads(harness.deps, {
        hostId: occupied.host.id,
        activeThreadIds: [],
        turnCommandThreadIds: [],
        undeliveredEventThreadIds: [],
        sameDaemonInstance: false,
      });

      expect(
        listRunningThreadsWithIntendedHosts(harness.deps, true).some(
          (row) => row.id === occupied.thread.id,
        ),
      ).toBe(false);
      await vi.waitFor(() =>
        expect(getThread(harness.db, waiter.thread.id)?.status).toBe("active"),
      );
      expect(listQueuedThreadMessages(harness.db, waiter.thread.id)).toEqual(
        [],
      );
    });
  });
});
