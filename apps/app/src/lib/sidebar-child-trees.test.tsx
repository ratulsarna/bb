// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { request } from "@/lib/api";
import { apiClient } from "@/lib/api-server";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { sidebarNavigationQueryKey } from "@/hooks/queries/query-keys";
import { useChildThreads } from "@/hooks/queries/thread-queries";
import {
  collectSavedPromptDraftThreadIds,
  getExpandedSidebarThreadIds,
  isSidebarSubtreeLoaded,
  loadSidebarThreadSubtree,
  useSidebarChildTrees,
} from "./sidebar-child-trees";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, request: vi.fn() };
});

vi.mock("@/lib/api-server", () => ({
  apiClient: {
    "sidebar-bootstrap": { $get: vi.fn(() => ({})) },
    threads: {
      ":id": {
        "sidebar-subtree": { $get: vi.fn(() => ({})) },
      },
    },
  },
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useEnvironmentListRealtimeSubscription: vi.fn(),
  useHostListRealtimeSubscription: vi.fn(),
  useProjectListRealtimeSubscription: vi.fn(),
  useThreadListRealtimeSubscription: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("sidebar-child-trees", () => {
  it("loads a parent subtree, merges into sidebar cache, and marks expanded roots", async () => {
    const parent = makeThreadListEntry({
      id: "thr_parent",
      projectId: "proj_app",
    });
    const child = makeThreadListEntry({
      id: "thr_child",
      projectId: "proj_app",
      parentThreadId: "thr_parent",
    });
    const harness = createQueryClientTestHarness();
    harness.queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        childCounts: { thr_parent: 1 },
        projects: [
          makeProjectWithThreadsResponse({
            id: "proj_app",
            name: "App",
            threads: [parent],
          }),
        ],
      }),
    );

    vi.mocked(request).mockResolvedValue({
      rootThreadId: "thr_parent",
      threads: [parent, child],
    });

    const { result } = renderHook(() => useSidebarChildTrees(), {
      wrapper: harness.wrapper,
    });
    expect(result.current.childCounts).toEqual({ thr_parent: 1 });
    expect(result.current.loadedRootIds.has("thr_parent")).toBe(false);

    let rootId: string | null = null;
    await act(async () => {
      rootId = await loadSidebarThreadSubtree(
        harness.queryClient,
        "thr_parent",
      );
    });
    expect(rootId).toBe("thr_parent");
    expect(
      apiClient.threads[":id"]["sidebar-subtree"].$get,
    ).toHaveBeenCalledWith({
      param: { id: "thr_parent" },
      query: {},
    });
    expect(isSidebarSubtreeLoaded(harness.queryClient, "thr_parent")).toBe(
      true,
    );
    expect(getExpandedSidebarThreadIds(harness.queryClient)).toEqual([
      "thr_parent",
    ]);
    await waitFor(() =>
      expect(result.current.loadedRootIds.has("thr_parent")).toBe(true),
    );
    const updated = harness.queryClient.getQueryData(
      sidebarNavigationQueryKey(),
    ) as { projects: Array<{ threads: Array<{ id: string }> }> };
    expect(updated.projects[0]?.threads.map((t) => t.id)).toEqual([
      "thr_parent",
      "thr_child",
    ]);
  });

  it("falls back in useChildThreads when sidebar summary omits idle children", async () => {
    const parent = makeThreadListEntry({
      id: "thr_parent",
      projectId: "proj_app",
    });
    const child = makeThreadListEntry({
      id: "thr_child",
      projectId: "proj_app",
      parentThreadId: "thr_parent",
    });
    const harness = createQueryClientTestHarness();
    harness.queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        childCounts: { thr_parent: 1 },
        projects: [
          makeProjectWithThreadsResponse({
            id: "proj_app",
            name: "App",
            threads: [parent],
          }),
        ],
      }),
    );

    const listSpy = vi.spyOn(sdk.threads, "list").mockResolvedValue([child]);
    const { result } = renderHook(
      () => useChildThreads({ enabled: true, parentThreadId: "thr_parent" }),
      { wrapper: harness.wrapper },
    );
    await waitFor(() => expect(result.current.data).toEqual([child]));
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it("collects non-empty saved thread draft ids from localStorage and skips empty or non-thread keys", () => {
    window.localStorage.setItem(
      "bb.promptbox.contents-proj_app-thr_draft_child-3",
      JSON.stringify({
        text: "unfinished reply",
        mentions: [],
        attachments: [],
      }),
    );
    window.localStorage.setItem(
      "bb.promptbox.contents-proj_app-thr_empty_child-3",
      JSON.stringify({ text: "", mentions: [], attachments: [] }),
    );
    window.localStorage.setItem(
      "bb.promptbox.contents-proj_app-thr_corrupt_child-3",
      "not-valid-json",
    );
    window.localStorage.setItem(
      "bb.promptbox.contents-draft-3",
      JSON.stringify({
        text: "new thread draft",
        mentions: [],
        attachments: [],
      }),
    );
    window.localStorage.setItem(
      "bb.promptbox.contents-automation-edit-auto_1-3",
      JSON.stringify({ text: "auto draft", mentions: [], attachments: [] }),
    );
    window.localStorage.setItem(
      "bb.promptbox.contents-plugin-draft-mykey-3",
      JSON.stringify({ text: "plugin draft", mentions: [], attachments: [] }),
    );
    window.localStorage.setItem(
      "bb.promptbox.contents-plugin-follow-up-mykey-3",
      JSON.stringify({
        text: "plugin follow-up",
        mentions: [],
        attachments: [],
      }),
    );
    expect(collectSavedPromptDraftThreadIds()).toEqual(["thr_draft_child"]);
  });
});
