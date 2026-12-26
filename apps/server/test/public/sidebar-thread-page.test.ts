import {
  createPendingInteraction,
  createThread,
  createThreadSection,
  getOwnerUserId,
  threads,
} from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  sidebarBootstrapResponseSchema,
  sidebarThreadPageResponseSchema,
  sidebarThreadSubtreeResponseSchema,
} from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { withTestHarness } from "../helpers/test-app.js";

it("loads one page of visible roots plus all pinned trees without cutting apart a tree", async () => {
  await withTestHarness(async ({ app, db, deps }) => {
    const section = createThreadSection(db, deps.hub, {
      name: "Later",
    }).section;
    function seed(
      input: Omit<
        Parameters<typeof createThread>[2],
        "projectId" | "providerId" | "createdByUserId"
      > = {},
    ) {
      const thread = createThread(db, deps.hub, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        status: "idle",
        createdByUserId: getOwnerUserId(db),
        ...input,
      });
      db.update(threads)
        .set({
          createdAt: 1000,
          latestAttentionAt: 1000,
          lastReadAt: 1000,
        })
        .where(eq(threads.id, thread.id))
        .run();
      return thread;
    }
    const tied = Array.from({ length: 54 }, () =>
      seed({ sectionId: section.id }),
    )
      .map(({ id }) => id)
      .sort();
    const active = seed({ status: "active" });
    const late = tied.at(-1)!;
    const lateChild = seed({ parentThreadId: late });
    const lateGrandchild = seed({ parentThreadId: lateChild.id });
    const pinned = seed({ pinned: true, parentThreadId: late });
    const pinnedChild = seed({ parentThreadId: pinned.id });
    const hidden = seed({ visibility: "hidden" });
    const visibleOrphan = seed({ parentThreadId: hidden.id, status: "active" });
    const archived = seed();
    db.update(threads)
      .set({ archivedAt: 1000 })
      .where(eq(threads.id, archived.id))
      .run();
    db.update(threads)
      .set({ lastReadAt: null })
      .where(eq(threads.id, late))
      .run();
    const olderUnreadId = tied.at(-2)!;
    db.update(threads)
      .set({ lastReadAt: null })
      .where(eq(threads.id, olderUnreadId))
      .run();
    createPendingInteraction(db, {
      payload: "{}",
      providerId: "codex",
      providerRequestId: "test-sidebar-request",
      providerThreadId: "test-sidebar-provider-thread",
      threadId: late,
      turnId: "test-sidebar-turn",
    });

    const bootstrap = await app.request(
      "/api/v1/sidebar-bootstrap?view=compact",
    );
    expect(bootstrap.status).toBe(200);
    const first = sidebarBootstrapResponseSchema.parse(await bootstrap.json());
    expect(first.sections).toContainEqual(section);
    expect(first.page).toEqual({
      nextCursor: expect.any(String),
      hasUnread: true,
      pendingCount: 1,
    });
    const expectedFirstIds = [
      active.id,
      visibleOrphan.id,
      pinned.id,
      pinnedChild.id,
      ...tied.slice(0, 48),
    ];
    expect(new Set(first.personalProject.threads.map(({ id }) => id))).toEqual(
      new Set(expectedFirstIds),
    );

    const desktopBootstrap = await app.request(
      "/api/v1/sidebar-bootstrap?view=compact&attention=ids",
    );
    expect(desktopBootstrap.status).toBe(200);
    const desktop = sidebarBootstrapResponseSchema.parse(
      await desktopBootstrap.json(),
    );
    expect(desktop.page?.attention).toEqual({
      pendingThreadIds: [late],
      unreadThreadIds: [olderUnreadId],
    });
    expect(desktop.page?.pendingCount).toBe(1);
    expect(desktop.page?.hasUnread).toBe(true);
    expect(desktop.personalProject.threads.map(({ id }) => id)).not.toContain(
      olderUnreadId,
    );
    expect(
      (await app.request("/api/v1/sidebar-bootstrap?attention=ids")).status,
    ).toBe(400);

    const page = await app.request(
      "/api/v1/threads/sidebar-page?" +
        new URLSearchParams({
          cursor: first.page!.nextCursor!,
        }),
    );
    expect(page.status).toBe(200);
    const rest = sidebarThreadPageResponseSchema.parse(await page.json());
    expect(rest.nextCursor).toBeNull();
    expect(new Set(rest.threads.map(({ id }) => id))).toEqual(
      new Set([...tied.slice(48), lateChild.id, lateGrandchild.id]),
    );
    expect(
      rest.threads.find(({ id }) => id === lateGrandchild.id)?.parentThreadId,
    ).toBe(lateChild.id);
    expect(
      rest.threads.find(({ id }) => id === late)?.hasPendingInteraction,
    ).toBe(true);

    const smallBootstrap = await app.request(
      "/api/v1/sidebar-bootstrap?view=compact&limit=2",
    );
    expect(smallBootstrap.status).toBe(200);
    const small = sidebarBootstrapResponseSchema.parse(
      await smallBootstrap.json(),
    );
    expect(new Set(small.personalProject.threads.map(({ id }) => id))).toEqual(
      new Set([active.id, visibleOrphan.id, pinned.id, pinnedChild.id]),
    );
    const smallNext = await app.request(
      "/api/v1/threads/sidebar-page?" +
        new URLSearchParams({ cursor: small.page!.nextCursor!, limit: "2" }),
    );
    expect(smallNext.status).toBe(200);
    const smallRest = sidebarThreadPageResponseSchema.parse(
      await smallNext.json(),
    );
    expect(new Set(smallRest.threads.map(({ id }) => id))).toEqual(
      new Set(tied.slice(0, 2)),
    );
    expect(smallRest.nextCursor).not.toBeNull();
    expect(
      (await app.request("/api/v1/sidebar-bootstrap?limit=2")).status,
    ).toBe(400);
    expect(
      (await app.request("/api/v1/sidebar-bootstrap?view=compact&limit=0"))
        .status,
    ).toBe(400);

    const full = await app.request("/api/v1/sidebar-bootstrap");
    expect(full.status).toBe(200);
    const fullData = sidebarBootstrapResponseSchema.parse(await full.json());
    expect(fullData.page).toBeUndefined();
    expect(fullData.personalProject.threads.some(({ id }) => id === late)).toBe(
      true,
    );
    expect((await app.request("/api/v1/threads/" + late)).status).toBe(200);

    const sectionParams = new URLSearchParams({
      sectionId: section.id,
      limit: "2",
    });
    async function readSection() {
      const response = await app.request(
        "/api/v1/threads/sidebar-page?" + sectionParams,
      );
      expect(response.status).toBe(200);
      return sidebarThreadPageResponseSchema.parse(await response.json());
    }
    const sectionFirst = await readSection();
    expect(new Set(sectionFirst.threads.map(({ id }) => id))).toEqual(
      new Set(tied.slice(0, 2)),
    );
    sectionParams.set("cursor", sectionFirst.nextCursor!);
    expect(new Set((await readSection()).threads.map(({ id }) => id))).toEqual(
      new Set(tied.slice(2, 4)),
    );
    expect(
      (
        await app.request(
          "/api/v1/threads/sidebar-page?cursor=" + sectionFirst.nextCursor,
        )
      ).status,
    ).toBe(400);
    expect(
      (await app.request("/api/v1/threads/sidebar-page?cursor=invalid")).status,
    ).toBe(400);
    expect(
      (await app.request("/api/v1/threads/sidebar-page?limit=0")).status,
    ).toBe(400);
  });
});

it("serves lazy child summary bootstrap, compact summary pages, and subtree expansion", async () => {
  await withTestHarness(async ({ app, db, deps }) => {
    function seed(
      input: Omit<
        Parameters<typeof createThread>[2],
        "projectId" | "providerId" | "createdByUserId"
      > = {},
      ts = 1000,
    ) {
      const thread = createThread(db, deps.hub, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        status: "idle",
        createdByUserId: getOwnerUserId(db),
        ...input,
      });
      db.update(threads)
        .set({ createdAt: ts, latestAttentionAt: ts, lastReadAt: ts })
        .where(eq(threads.id, thread.id))
        .run();
      return thread;
    }

    const root1 = seed({}, 3000);
    const idleChild = seed({ parentThreadId: root1.id }, 2900);
    const idleGrandchild = seed({ parentThreadId: idleChild.id }, 2800);
    const activeChild = seed(
      { parentThreadId: root1.id, status: "active" },
      2700,
    );
    const root2 = seed({}, 2000);
    const root2IdleChild = seed({ parentThreadId: root2.id }, 1900);
    const pinned = seed({ pinned: true }, 1500);
    const pinnedIdleChild = seed({ parentThreadId: pinned.id }, 1400);

    const summaryRes = await app.request(
      "/api/v1/sidebar-bootstrap?children=summary",
    );
    expect(summaryRes.status).toBe(200);
    const summary = sidebarBootstrapResponseSchema.parse(
      await summaryRes.json(),
    );
    const summaryIds = new Set(
      summary.personalProject.threads.map((thread) => thread.id),
    );
    expect(summaryIds).toEqual(
      new Set([root1.id, activeChild.id, root2.id, pinned.id]),
    );
    expect(summary.childCounts).toEqual({
      [root1.id]: 3,
      [root2.id]: 1,
      [pinned.id]: 1,
    });

    const expandedRes = await app.request(
      `/api/v1/sidebar-bootstrap?children=summary&expanded=${root1.id}`,
    );
    expect(expandedRes.status).toBe(200);
    const expanded = sidebarBootstrapResponseSchema.parse(
      await expandedRes.json(),
    );
    const expandedIds = new Set(
      expanded.personalProject.threads.map((thread) => thread.id),
    );
    expect(expandedIds.has(idleChild.id)).toBe(true);
    expect(expandedIds.has(idleGrandchild.id)).toBe(true);
    expect(expandedIds.has(root2IdleChild.id)).toBe(false);

    expect(
      (await app.request(`/api/v1/sidebar-bootstrap?expanded=${root1.id}`))
        .status,
    ).toBe(400);
    expect(
      (
        await app.request(
          `/api/v1/sidebar-bootstrap?includeThreadIds=${idleGrandchild.id}`,
        )
      ).status,
    ).toBe(400);

    const withIncludedRes = await app.request(
      `/api/v1/sidebar-bootstrap?children=summary&includeThreadIds=${idleGrandchild.id}`,
    );
    expect(withIncludedRes.status).toBe(200);
    const withIncluded = sidebarBootstrapResponseSchema.parse(
      await withIncludedRes.json(),
    );
    const withIncludedIds = new Set(
      withIncluded.personalProject.threads.map((thread) => thread.id),
    );
    expect(withIncludedIds.has(root1.id)).toBe(true);
    expect(withIncludedIds.has(idleChild.id)).toBe(true);
    expect(withIncludedIds.has(idleGrandchild.id)).toBe(true);
    expect(withIncludedIds.has(root2IdleChild.id)).toBe(false);
    expect(withIncluded.childCounts?.[root1.id]).toBe(3);

    const compactWithIncludedRes = await app.request(
      `/api/v1/sidebar-bootstrap?view=compact&children=summary&limit=1&includeThreadIds=${idleGrandchild.id},${root2IdleChild.id}`,
    );
    expect(compactWithIncludedRes.status).toBe(200);
    const compactWithIncluded = sidebarBootstrapResponseSchema.parse(
      await compactWithIncludedRes.json(),
    );
    expect(
      new Set(compactWithIncluded.personalProject.threads.map((t) => t.id)),
    ).toEqual(
      new Set([
        root1.id,
        idleChild.id,
        idleGrandchild.id,
        activeChild.id,
        pinned.id,
      ]),
    );

    const compactSummaryRes = await app.request(
      "/api/v1/sidebar-bootstrap?view=compact&children=summary&limit=1",
    );
    expect(compactSummaryRes.status).toBe(200);
    const compactSummary = sidebarBootstrapResponseSchema.parse(
      await compactSummaryRes.json(),
    );
    expect(
      new Set(compactSummary.personalProject.threads.map((t) => t.id)),
    ).toEqual(new Set([root1.id, activeChild.id, pinned.id]));
    expect(compactSummary.childCounts).toEqual({
      [root1.id]: 3,
      [pinned.id]: 1,
    });
    expect(compactSummary.page?.nextCursor).not.toBeNull();

    const pageRes = await app.request(
      "/api/v1/threads/sidebar-page?" +
        new URLSearchParams({
          cursor: compactSummary.page!.nextCursor!,
          limit: "1",
          children: "summary",
        }),
    );
    expect(pageRes.status).toBe(200);
    const page = sidebarThreadPageResponseSchema.parse(await pageRes.json());
    expect(page.threads.map((t) => t.id)).toEqual([root2.id]);
    expect(page.childCounts).toEqual({ [root2.id]: 1 });
    expect(page.nextCursor).toBeNull();

    const subtreeRes = await app.request(
      `/api/v1/threads/${root1.id}/sidebar-subtree`,
    );
    expect(subtreeRes.status).toBe(200);
    const subtree = sidebarThreadSubtreeResponseSchema.parse(
      await subtreeRes.json(),
    );
    expect(subtree.rootThreadId).toBe(root1.id);
    expect(new Set(subtree.threads.map((t) => t.id))).toEqual(
      new Set([root1.id, idleChild.id, idleGrandchild.id, activeChild.id]),
    );

    const ancestorSubtreeRes = await app.request(
      `/api/v1/threads/${idleGrandchild.id}/sidebar-subtree?ancestors=true`,
    );
    expect(ancestorSubtreeRes.status).toBe(200);
    const ancestorSubtree = sidebarThreadSubtreeResponseSchema.parse(
      await ancestorSubtreeRes.json(),
    );
    expect(ancestorSubtree.rootThreadId).toBe(root1.id);
    expect(new Set(ancestorSubtree.threads.map((t) => t.id))).toEqual(
      new Set([root1.id, idleChild.id, idleGrandchild.id, activeChild.id]),
    );

    const pinnedSubtreeRes = await app.request(
      `/api/v1/threads/${pinnedIdleChild.id}/sidebar-subtree?ancestors=true`,
    );
    expect(pinnedSubtreeRes.status).toBe(200);
    const pinnedSubtree = sidebarThreadSubtreeResponseSchema.parse(
      await pinnedSubtreeRes.json(),
    );
    expect(pinnedSubtree.rootThreadId).toBe(pinned.id);
    expect(new Set(pinnedSubtree.threads.map((t) => t.id))).toEqual(
      new Set([pinned.id, pinnedIdleChild.id]),
    );

    expect(
      (await app.request("/api/v1/threads/thr_missing/sidebar-subtree")).status,
    ).toBe(404);
  });
});
