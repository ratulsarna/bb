import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendStoredThreadEvent,
  createPendingInteraction,
  createThread,
  getOwnerUserId,
  listSidebarBootstrapSummaryThreads,
  listSidebarCompactSummaryPage,
  listSidebarThreadSubtree,
  noopNotifier,
  threads,
} from "../../src/index.js";
import { createMigratedConnection } from "../../src/testing.js";

const connections: ReturnType<typeof createMigratedConnection>[] = [];

afterEach(() => {
  for (const db of connections.splice(0)) db.$client.close();
});

function createDb() {
  const db = createMigratedConnection();
  connections.push(db);
  return db;
}

describe("sidebar summary and subtree queries", () => {
  it("omits idle children, preserves active/pending/pinned/background children with ancestors, and computes exact childCounts", () => {
    const db = createDb();
    const ownerUserId = getOwnerUserId(db);
    const seed = (
      input: Omit<
        Parameters<typeof createThread>[2],
        "projectId" | "providerId" | "createdByUserId"
      > = {},
    ) =>
      createThread(db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        status: "idle",
        createdByUserId: ownerUserId,
        ...input,
      });

    const rootIdle = seed();
    const idleChild1 = seed({ parentThreadId: rootIdle.id });
    const idleChild2 = seed({ parentThreadId: rootIdle.id });
    const idleGrandchild = seed({ parentThreadId: idleChild1.id });
    const archivedChild = seed({ parentThreadId: rootIdle.id });
    db.update(threads)
      .set({ archivedAt: 1000 })
      .where(eq(threads.id, archivedChild.id))
      .run();

    const rootWithActive = seed();
    const middleIdle = seed({ parentThreadId: rootWithActive.id });
    const activeGrandchild = seed({
      parentThreadId: middleIdle.id,
      status: "active",
    });
    const siblingIdle = seed({ parentThreadId: rootWithActive.id });

    const rootWithPending = seed();
    const pendingChild = seed({ parentThreadId: rootWithPending.id });
    createPendingInteraction(db, {
      payload: "{}",
      providerId: "codex",
      providerRequestId: "req-1",
      providerThreadId: "pt-1",
      threadId: pendingChild.id,
      turnId: "turn-1",
    });

    const rootWithBgTask = seed();
    const bgChild = seed({ parentThreadId: rootWithBgTask.id });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: bgChild.id,
      scope: { kind: "turn", turnId: "turn-bg" },
      type: "item/started",
      data: {
        providerThreadId: "pt-bg",
        item: {
          id: "bg-1",
          type: "backgroundTask",
          taskType: "local_workflow",
          description: "bg task",
          status: "pending",
          taskStatus: "running",
          skipTranscript: false,
          foreground: false,
        },
      },
    });

    const rootWithPinnedChild = seed();
    const pinnedChild = seed({
      parentThreadId: rootWithPinnedChild.id,
      pinned: true,
    });
    const pinnedGrandchild = seed({ parentThreadId: pinnedChild.id });

    const summary = listSidebarBootstrapSummaryThreads(db);
    const ids = new Set(summary.threads.map((t) => t.id));

    expect(ids.has(rootIdle.id)).toBe(true);
    expect(ids.has(idleChild1.id)).toBe(false);
    expect(ids.has(idleChild2.id)).toBe(false);
    expect(ids.has(idleGrandchild.id)).toBe(false);
    expect(summary.childCounts[rootIdle.id]).toBe(3);

    expect(ids.has(rootWithActive.id)).toBe(true);
    expect(ids.has(middleIdle.id)).toBe(true);
    expect(ids.has(activeGrandchild.id)).toBe(true);
    expect(ids.has(siblingIdle.id)).toBe(false);
    expect(summary.childCounts[rootWithActive.id]).toBe(3);
    expect(summary.childCounts[middleIdle.id]).toBe(1);

    expect(ids.has(rootWithPending.id)).toBe(true);
    expect(ids.has(pendingChild.id)).toBe(true);
    expect(summary.childCounts[rootWithPending.id]).toBe(1);

    expect(ids.has(rootWithBgTask.id)).toBe(true);
    expect(ids.has(bgChild.id)).toBe(true);
    expect(summary.childCounts[rootWithBgTask.id]).toBe(1);

    expect(ids.has(rootWithPinnedChild.id)).toBe(true);
    expect(ids.has(pinnedChild.id)).toBe(true);
    expect(ids.has(pinnedGrandchild.id)).toBe(false);
    expect(summary.childCounts[rootWithPinnedChild.id]).toBeUndefined();
    expect(summary.childCounts[pinnedChild.id]).toBe(1);

    const expanded = listSidebarBootstrapSummaryThreads(db, {
      expandedThreadIds: [rootIdle.id],
    });
    const expandedIds = new Set(expanded.threads.map((t) => t.id));
    expect(expandedIds.has(idleChild1.id)).toBe(true);
    expect(expandedIds.has(idleChild2.id)).toBe(true);
    expect(expandedIds.has(idleGrandchild.id)).toBe(true);
    expect(expandedIds.has(archivedChild.id)).toBe(false);

    const withIncludedDraft = listSidebarBootstrapSummaryThreads(db, {
      includeThreadIds: [idleGrandchild.id],
    });
    const withIncludedIds = new Set(withIncludedDraft.threads.map((t) => t.id));
    expect(withIncludedIds.has(rootIdle.id)).toBe(true);
    expect(withIncludedIds.has(idleChild1.id)).toBe(true);
    expect(withIncludedIds.has(idleGrandchild.id)).toBe(true);
    expect(withIncludedIds.has(idleChild2.id)).toBe(false);
    expect(withIncludedDraft.childCounts[rootIdle.id]).toBe(3);
  });

  it("paginates compact summary roots without expanding idle subtrees and loads subtrees with ancestors", () => {
    const db = createDb();
    const ownerUserId = getOwnerUserId(db);
    const seed = (
      input: Omit<
        Parameters<typeof createThread>[2],
        "projectId" | "providerId" | "createdByUserId"
      > = {},
      ts = 1000,
    ) => {
      const thread = createThread(db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        status: "idle",
        createdByUserId: ownerUserId,
        ...input,
      });
      db.update(threads)
        .set({ createdAt: ts, latestAttentionAt: ts, lastReadAt: ts })
        .where(eq(threads.id, thread.id))
        .run();
      return thread;
    };

    const root1 = seed({}, 3000);
    const child1a = seed({ parentThreadId: root1.id }, 2900);
    const grandchild1a = seed({ parentThreadId: child1a.id }, 2800);
    const root2 = seed({}, 2000);
    const child2a = seed({ parentThreadId: root2.id }, 1900);
    const pinnedRoot = seed({ pinned: true }, 1000);
    const pinnedIdleChild = seed({ parentThreadId: pinnedRoot.id }, 900);

    const page1 = listSidebarCompactSummaryPage(db, {
      cursor: null,
      limit: 1,
      includePinnedRoots: true,
    });
    expect(page1.nextCursor).not.toBeNull();
    expect(new Set(page1.threads.map((t) => t.id))).toEqual(
      new Set([root1.id, pinnedRoot.id]),
    );
    expect(page1.childCounts).toEqual({
      [root1.id]: 2,
      [pinnedRoot.id]: 1,
    });

    const page1WithIncluded = listSidebarCompactSummaryPage(db, {
      cursor: null,
      limit: 1,
      includePinnedRoots: true,
      includeThreadIds: [grandchild1a.id, child2a.id],
    });
    expect(new Set(page1WithIncluded.threads.map((t) => t.id))).toEqual(
      new Set([root1.id, child1a.id, grandchild1a.id, pinnedRoot.id]),
    );

    const page2 = listSidebarCompactSummaryPage(db, {
      cursor: page1.nextCursor,
      limit: 1,
      includePinnedRoots: false,
    });
    expect(page2.nextCursor).toBeNull();
    expect(new Set(page2.threads.map((t) => t.id))).toEqual(
      new Set([root2.id]),
    );
    expect(page2.childCounts).toEqual({ [root2.id]: 1 });

    const directSubtree = listSidebarThreadSubtree(db, { threadId: root1.id });
    expect(directSubtree?.rootThreadId).toBe(root1.id);
    expect(new Set(directSubtree?.threads.map((t) => t.id))).toEqual(
      new Set([root1.id, child1a.id, grandchild1a.id]),
    );

    const fromGrandchild = listSidebarThreadSubtree(db, {
      threadId: grandchild1a.id,
      includeAncestors: true,
    });
    expect(fromGrandchild?.rootThreadId).toBe(root1.id);
    expect(new Set(fromGrandchild?.threads.map((t) => t.id))).toEqual(
      new Set([root1.id, child1a.id, grandchild1a.id]),
    );

    const fromPinnedChild = listSidebarThreadSubtree(db, {
      threadId: pinnedIdleChild.id,
      includeAncestors: true,
    });
    expect(fromPinnedChild?.rootThreadId).toBe(pinnedRoot.id);
    expect(new Set(fromPinnedChild?.threads.map((t) => t.id))).toEqual(
      new Set([pinnedRoot.id, pinnedIdleChild.id]),
    );

    expect(
      listSidebarThreadSubtree(db, { threadId: "thr_missing" }),
    ).toBeNull();
    expect(child2a.parentThreadId).toBe(root2.id);
  });
});
