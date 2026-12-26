import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  createThread,
  getLatestThreadSequence,
  insertEvents,
  noopNotifier,
  threadConversationOutlines,
} from "@bb/db";
import { maybePruneActiveThreadEventHistory } from "../../../src/services/system/event-pruning.js";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
} from "@bb/domain";
import { eq } from "drizzle-orm";
import { registerThreadDataRoutes } from "../../../src/routes/threads/data.js";
import { createThreadTimelineWindows } from "../../../src/services/threads/thread-timeline-windows.js";
import {
  getTimelineGroupingContext,
  getTimelineOrderingContextCacheStats,
} from "../../../src/services/threads/timeline-context-order.js";
import {
  forgetReportedMissingWorkspaceFolders,
  reportMissingWorkspaceFolders,
} from "../../../src/services/threads/workspace-folder-notices.js";
import {
  fetchRegistryRepositoryStars,
  fetchRegistrySkillDetail,
} from "../../../src/services/skills/registry-proxy.js";
import { NotificationHub } from "../../../src/ws/hub.js";
import { seedThreadFixture } from "../../helpers/seed.js";
import { withTestHarness } from "../../helpers/test-app.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("bounded server caches and thread-deleted eviction", () => {
  it("evicts conversationOutlineCache and timeline ordering caches on thread-deleted", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project, thread } = seedThreadFixture(harness);
      const requestId = encodeClientTurnRequestIdNumber({ value: 1 });
      insertEvents(harness.db, noopNotifier, [
        {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-delete",
          sequence: 1,
          type: "client/turn/requested",
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({
            direction: "outbound",
            execution: {
              model: "gpt-5",
              permissionMode: "full",
              reasoningLevel: "medium",
              serviceTier: "default",
              source: "client/turn/requested",
            },
            initiator: "user",
            input: [{ type: "text", text: "hello outline" }],
            request: { method: "turn/start", params: {} },
            requestId,
            senderThreadId: null,
            source: "tell",
            target: { kind: "new-turn" },
          }),
          createdAt: Date.now(),
        },
        {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-delete",
          sequence: 2,
          type: "turn/started",
          scope: turnScope("turn-1"),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: "{}",
          createdAt: Date.now(),
        },
        {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-delete",
          sequence: 3,
          type: "turn/completed",
          scope: turnScope("turn-1"),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({ status: "completed" }),
          createdAt: Date.now(),
        },
      ]);

      const hub = new NotificationHub();
      const app = new Hono();
      const deps = { ...harness.deps, hub };
      registerThreadDataRoutes(app, deps);
      createThreadTimelineWindows(deps);

      const first = await app.request(
        `/threads/${thread.id}/conversation-outline`,
      );
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as {
        items: { preview: string }[];
      };
      expect(firstBody.items).toHaveLength(1);

      getTimelineGroupingContext(harness.db, {
        maxSeq: 3,
        sequenceStart: 0,
        threadId: thread.id,
      });
      expect(getTimelineOrderingContextCacheStats(harness.db).contextKeys).toBe(
        1,
      );

      reportMissingWorkspaceFolders(deps, {
        environmentId: environment.id,
        missingPaths: ["/missing/folder"],
        threadId: thread.id,
      });
      const seqAfterFirstNotice = getLatestThreadSequence(harness.db, {
        threadId: thread.id,
      });
      reportMissingWorkspaceFolders(deps, {
        environmentId: environment.id,
        missingPaths: ["/missing/folder"],
        threadId: thread.id,
      });
      expect(getLatestThreadSequence(harness.db, { threadId: thread.id })).toBe(
        seqAfterFirstNotice,
      );

      harness.db
        .update(threadConversationOutlines)
        .set({
          itemsJson: JSON.stringify([
            {
              attachmentSummary: null,
              id: "mutated",
              messageSeq: 1,
              preview: "reloaded after eviction",
              role: "user",
            },
          ]),
        })
        .where(eq(threadConversationOutlines.threadId, thread.id))
        .run();

      const stillCached = await app.request(
        `/threads/${thread.id}/conversation-outline`,
      );
      expect(
        ((await stillCached.json()) as { items: { preview: string }[] })
          .items[0]?.preview,
      ).toBe("hello outline");

      hub.notifyThread(thread.id, ["thread-deleted"]);

      expect(getTimelineOrderingContextCacheStats(harness.db).contextKeys).toBe(
        0,
      );
      expect(getTimelineOrderingContextCacheStats(harness.db).logKeys).toBe(0);

      const afterDelete = await app.request(
        `/threads/${thread.id}/conversation-outline`,
      );
      expect(
        ((await afterDelete.json()) as { items: { preview: string }[] })
          .items[0]?.preview,
      ).toBe("reloaded after eviction");

      reportMissingWorkspaceFolders(deps, {
        environmentId: environment.id,
        missingPaths: ["/missing/folder"],
        threadId: thread.id,
      });
      expect(getLatestThreadSequence(harness.db, { threadId: thread.id })).toBe(
        seqAfterFirstNotice + 1,
      );

      const secondThread = createThread(harness.db, noopNotifier, {
        createdByUserId: thread.createdByUserId,
        environmentId: environment.id,
        projectId: project.id,
        providerId: thread.providerId,
        status: "idle",
        title: "second",
      });
      reportMissingWorkspaceFolders(deps, {
        environmentId: environment.id,
        missingPaths: ["/missing/other"],
        threadId: secondThread.id,
      });
      const secondSeq = getLatestThreadSequence(harness.db, {
        threadId: secondThread.id,
      });
      forgetReportedMissingWorkspaceFolders(harness.db, secondThread.id);
      reportMissingWorkspaceFolders(deps, {
        environmentId: environment.id,
        missingPaths: ["/missing/other"],
        threadId: secondThread.id,
      });
      expect(
        getLatestThreadSequence(harness.db, { threadId: secondThread.id }),
      ).toBe(secondSeq + 1);
    });
  });

  it("caps timeline ordering context cache bytes across many large threads", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project, thread } = seedThreadFixture(harness);
      const longSuffix = "x".repeat(400);
      for (let t = 0; t < 30; t += 1) {
        const nextThread = createThread(harness.db, noopNotifier, {
          createdByUserId: thread.createdByUserId,
          environmentId: environment.id,
          projectId: project.id,
          providerId: thread.providerId,
          status: "idle",
          title: `budget-${t}`,
        });
        const rows = [];
        let seq = 1;
        for (let m = 0; m < 120; m += 1) {
          const turnId = `turn-${t}-${m}-${longSuffix}`;
          const requestId = `req-${t}-${m}-${longSuffix}`;
          rows.push(
            {
              threadId: nextThread.id,
              environmentId: environment.id,
              providerThreadId: "provider-budget",
              sequence: seq++,
              type: "client/turn/requested" as const,
              scope: threadScope(),
              itemId: null,
              itemKind: null,
              parentToolCallId: null,
              data: JSON.stringify({ requestId }),
              createdAt: Date.now(),
            },
            {
              threadId: nextThread.id,
              environmentId: environment.id,
              providerThreadId: "provider-budget",
              sequence: seq++,
              type: "turn/started" as const,
              scope: turnScope(turnId),
              itemId: null,
              itemKind: null,
              parentToolCallId: null,
              data: "{}",
              createdAt: Date.now(),
            },
            {
              threadId: nextThread.id,
              environmentId: environment.id,
              providerThreadId: "provider-budget",
              sequence: seq++,
              type: "turn/input/accepted" as const,
              scope: turnScope(turnId),
              itemId: null,
              itemKind: null,
              parentToolCallId: null,
              data: JSON.stringify({ clientRequestId: requestId }),
              createdAt: Date.now(),
            },
            {
              threadId: nextThread.id,
              environmentId: environment.id,
              providerThreadId: "provider-budget",
              sequence: seq++,
              type: "turn/completed" as const,
              scope: turnScope(turnId),
              itemId: null,
              itemKind: null,
              parentToolCallId: null,
              data: JSON.stringify({ status: "completed" }),
              createdAt: Date.now(),
            },
          );
        }
        insertEvents(harness.db, noopNotifier, rows);
        getTimelineGroupingContext(harness.db, {
          maxSeq: seq - 1,
          sequenceStart: 0,
          threadId: nextThread.id,
        });
      }

      const stats = getTimelineOrderingContextCacheStats(harness.db);
      expect(stats.logBytes).toBeLessThanOrEqual(8 * 1024 * 1024);
      expect(stats.contextBytes).toBeLessThanOrEqual(8 * 1024 * 1024);
      expect(stats.logKeys).toBeLessThan(30);
    });
  });

  it("caps registryDetailCache by bytes and githubRepositoryStarsCache by entries", async () => {
    const bigMarkdown = `# Skill\n${"a".repeat(250_000)}`;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://api.github.com/repos/")) {
        return new Response(JSON.stringify({ stargazers_count: 42 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/skills/")) {
        return new Response(bigMarkdown, { status: 200 });
      }
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await fetchRegistrySkillDetail("owner/repo-detail-cap", "skill-0");
    const callsAfterFirst = fetchMock.mock.calls.length;
    await fetchRegistrySkillDetail("owner/repo-detail-cap", "skill-0");
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);

    for (let i = 1; i <= 40; i += 1) {
      await fetchRegistrySkillDetail("owner/repo-detail-cap", `skill-${i}`);
    }
    const callsBeforeReload = fetchMock.mock.calls.length;
    await fetchRegistrySkillDetail("owner/repo-detail-cap", "skill-0");
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBeforeReload);

    fetchMock.mockClear();
    await fetchRegistryRepositoryStars("owner/stars-0");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await fetchRegistryRepositoryStars("owner/stars-0");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    for (let i = 1; i <= 1_030; i += 1) {
      await fetchRegistryRepositoryStars(`owner/stars-${i}`);
    }
    const starCallsBeforeReload = fetchMock.mock.calls.length;
    await fetchRegistryRepositoryStars("owner/stars-0");
    expect(fetchMock.mock.calls.length).toBe(starCallsBeforeReload + 1);
  });

  it("caps conversationOutlineCache by bytes and bounds activeThreadPruneStateByThreadId", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project, thread } = seedThreadFixture(harness);
      const hub = new NotificationHub();
      const app = new Hono();
      const deps = { ...harness.deps, hub };
      registerThreadDataRoutes(app, deps);

      const largePreview = "p".repeat(1_800);
      const createdIds: string[] = [];
      for (let t = 0; t < 24; t += 1) {
        const nextThread = createThread(harness.db, noopNotifier, {
          createdByUserId: thread.createdByUserId,
          environmentId: environment.id,
          projectId: project.id,
          providerId: thread.providerId,
          status: "idle",
          title: `outline-cap-${t}`,
        });
        createdIds.push(nextThread.id);
        const items = Array.from({ length: 140 }, (_, i) => ({
          attachmentSummary: null,
          id: `item-${t}-${i}`,
          messageSeq: i + 1,
          preview: `${t}-${i}-${largePreview}`,
          role: i % 2 === 0 ? "user" : "assistant",
        }));
        const firstRequestId = encodeClientTurnRequestIdNumber({ value: 1 });
        insertEvents(harness.db, noopNotifier, [
          {
            threadId: nextThread.id,
            environmentId: environment.id,
            providerThreadId: "provider-outline-cap",
            sequence: 1,
            type: "client/turn/requested",
            scope: threadScope(),
            itemId: null,
            itemKind: null,
            parentToolCallId: null,
            data: JSON.stringify({
              direction: "outbound",
              execution: {
                model: "gpt-5",
                permissionMode: "full",
                reasoningLevel: "medium",
                serviceTier: "default",
                source: "client/turn/requested",
              },
              initiator: "user",
              input: [{ type: "text", text: "seed" }],
              request: { method: "turn/start", params: {} },
              requestId: firstRequestId,
              senderThreadId: null,
              source: "tell",
              target: { kind: "new-turn" },
            }),
            createdAt: Date.now(),
          },
        ]);
        const warm = await app.request(
          `/threads/${nextThread.id}/conversation-outline`,
        );
        expect(warm.status).toBe(200);
        harness.db
          .update(threadConversationOutlines)
          .set({ itemsJson: JSON.stringify(items) })
          .where(eq(threadConversationOutlines.threadId, nextThread.id))
          .run();
        hub.notifyThread(nextThread.id, ["thread-deleted"]);
        const loaded = await app.request(
          `/threads/${nextThread.id}/conversation-outline`,
        );
        expect(loaded.status).toBe(200);
      }

      const firstId = createdIds[0]!;
      harness.db
        .update(threadConversationOutlines)
        .set({
          itemsJson: JSON.stringify([
            {
              attachmentSummary: null,
              id: "evicted-check",
              messageSeq: 1,
              preview: "reloaded-after-byte-eviction",
              role: "user",
            },
          ]),
        })
        .where(eq(threadConversationOutlines.threadId, firstId))
        .run();

      const afterEviction = await app.request(
        `/threads/${firstId}/conversation-outline`,
      );
      expect(
        ((await afterEviction.json()) as { items: { preview: string }[] })
          .items[0]?.preview,
      ).toBe("reloaded-after-byte-eviction");

      const firstPruned = maybePruneActiveThreadEventHistory(deps, {
        latestPrunableSequence: 300,
        threadId: thread.id,
      });
      expect(firstPruned).not.toBeNull();
      expect(
        maybePruneActiveThreadEventHistory(deps, {
          latestPrunableSequence: 600,
          threadId: thread.id,
        }),
      ).toBeNull();
      hub.notifyThread(thread.id, ["thread-deleted"]);
      expect(
        maybePruneActiveThreadEventHistory(deps, {
          latestPrunableSequence: 600,
          threadId: thread.id,
        }),
      ).not.toBeNull();
    });
  });
});
