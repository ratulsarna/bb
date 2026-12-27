// @vitest-environment jsdom

import { cleanup, render, renderHook } from "@testing-library/react";
import type { EnvironmentPullRequest, PullRequest } from "../contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEnvironmentPullRequest, usePullRequestActions } from "./queries";
import {
  DEFAULT_REFRESH_ON_SHOW_COOLDOWN_MS,
  resetRefreshOnShowCooldownsForTest,
} from "./refetch-on-show";

const keyedQuery = vi.hoisted(() => ({
  data: {} as Record<string, EnvironmentPullRequest>,
  refetch: vi.fn(async (_keys: readonly string[]) => {}),
  refresh: vi.fn(async (_input: { environmentId: string }) => ({
    ok: true as const,
  })),
  markReady: vi.fn(async (_input: { environmentId: string }) => ({
    message: "Ready",
  })),
}));

vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useRpcKeyedQuery: (options: { keys: readonly string[] }) => ({
    data: keyedQuery.data,
    error: null,
    isLoading: false,
    isFetching: false,
    refetch: () => keyedQuery.refetch(options.keys),
  }),
  experimental_useRpcMutation: (options: { method: string }) => ({
    mutate:
      options.method === "refresh"
        ? (input: { environmentId: string }) => keyedQuery.refresh(input)
        : options.method === "markReady"
          ? (input: { environmentId: string }) => keyedQuery.markReady(input)
          : vi.fn(async () => ({ message: "Done" })),
    isPending: false,
  }),
}));

function row(state: PullRequest["state"]): EnvironmentPullRequest {
  return {
    outcome: "available",
    pullRequest: {
      number: 7,
      title: "Ship it",
      state,
      url: "https://github.com/acme/bb/pull/7",
      baseRefName: "main",
      headRefName: "bb/ship",
      updatedAt: "2026-10-22T00:00:00Z",
      autoMerge: false,
      inMergeQueue: false,
      checks: {
        state: "passing",
        totalCount: 1,
        passedCount: 1,
        failedCount: 0,
        pendingCount: 0,
      },
      review: { state: "none", reviewRequestCount: 0 },
      mergeability: {
        state: "mergeable",
        mergeStateStatus: "CLEAN",
        mergeable: "MERGEABLE",
      },
      attention: "ready_to_merge",
    },
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function showPage(): Promise<void> {
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
}

afterEach(() => {
  cleanup();
  resetRefreshOnShowCooldownsForTest();
  vi.restoreAllMocks();
  keyedQuery.refetch.mockClear();
  keyedQuery.refresh.mockClear();
  keyedQuery.markReady.mockClear();
  keyedQuery.data = {};
});

describe("useEnvironmentPullRequest refreshes", () => {
  it("re-checks GitHub when a thread's PR first shows, before its row has loaded", async () => {
    renderHook(() => useEnvironmentPullRequest("env-new"));
    await settle();
    expect(keyedQuery.refresh.mock.calls).toEqual([
      [{ environmentId: "env-new" }],
    ]);
    expect(keyedQuery.refetch).not.toHaveBeenCalled();
  });

  it("re-checks GitHub when a cached row shows again, then refetches each time the page shows", async () => {
    keyedQuery.data = { "env-open": row("open") };
    renderHook(() => useEnvironmentPullRequest("env-open"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);
    expect(keyedQuery.refetch).not.toHaveBeenCalled();

    await showPage();
    await showPage();
    expect(keyedQuery.refetch.mock.calls).toEqual([
      [["env-open"]],
      [["env-open"]],
    ]);
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refetch while the page is hidden", async () => {
    keyedQuery.data = { "env-hidden": row("open") };
    renderHook(() => useEnvironmentPullRequest("env-hidden"));
    await settle();
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    try {
      await showPage();
      expect(keyedQuery.refetch).not.toHaveBeenCalled();
    } finally {
      visibility.mockRestore();
    }
  });

  it("re-checks only when an environment starts showing, throttles rapid revisits within TTL, and refreshes again after TTL", async () => {
    let now = 100_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    keyedQuery.data = { "env-shared": row("open") };
    const banner = renderHook(() => useEnvironmentPullRequest("env-shared"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);

    const infoRow = renderHook(() => useEnvironmentPullRequest("env-shared"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);

    banner.unmount();
    infoRow.unmount();
    await settle();

    now += 1_000;
    const revisitSoon = renderHook(() =>
      useEnvironmentPullRequest("env-shared"),
    );
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);
    revisitSoon.unmount();
    await settle();

    now += DEFAULT_REFRESH_ON_SHOW_COOLDOWN_MS;
    renderHook(() => useEnvironmentPullRequest("env-shared"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(2);
  });

  it("refreshes a different environment immediately during another environment's cooldown", async () => {
    let now = 200_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const first = renderHook(() => useEnvironmentPullRequest("env-a"));
    await settle();
    first.unmount();
    await settle();

    now += 1_000;
    const second = renderHook(() => useEnvironmentPullRequest("env-b"));
    await settle();
    second.unmount();
    await settle();

    now += 1_000;
    renderHook(() => useEnvironmentPullRequest("env-a"));
    await settle();

    expect(keyedQuery.refresh.mock.calls).toEqual([
      [{ environmentId: "env-a" }],
      [{ environmentId: "env-b" }],
    ]);
  });

  it("bypasses the cooldown after a pull request mutation for that environment", async () => {
    let now = 300_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const first = renderHook(() => useEnvironmentPullRequest("env-mutated"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);

    const actions = renderHook(() => usePullRequestActions("env-mutated"));
    await actions.result.current.markReady();

    first.unmount();
    actions.unmount();
    await settle();

    now += 500;
    renderHook(() => useEnvironmentPullRequest("env-mutated"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(2);
  });

  it("refreshes on rapid A -> B -> A revisit after an in-flight PR mutation settles", async () => {
    let now = 350_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const pendingMutation: {
      resolve: ((value: { message: string }) => void) | null;
    } = { resolve: null };
    keyedQuery.markReady.mockImplementationOnce(
      () =>
        new Promise<{ message: string }>((resolve) => {
          pendingMutation.resolve = resolve;
        }),
    );

    const viewA = renderHook(() => useEnvironmentPullRequest("env-a"));
    const actionsA = renderHook(() => usePullRequestActions("env-a"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);

    const pending = actionsA.result.current.markReady();
    viewA.unmount();
    actionsA.unmount();
    await settle();

    now += 500;
    const viewB = renderHook(() => useEnvironmentPullRequest("env-b"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(2);

    pendingMutation.resolve?.({ message: "Ready" });
    await pending;

    viewB.unmount();
    await settle();

    now += 500;
    renderHook(() => useEnvironmentPullRequest("env-a"));
    await settle();
    expect(keyedQuery.refresh.mock.calls).toEqual([
      [{ environmentId: "env-a" }],
      [{ environmentId: "env-b" }],
      [{ environmentId: "env-a" }],
    ]);
  });

  it("clears the cooldown when refresh rejects so rapid revisits retry immediately", async () => {
    let now = 400_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    keyedQuery.refresh.mockRejectedValueOnce(new Error("daemon offline"));

    const first = renderHook(() => useEnvironmentPullRequest("env-flaky"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(1);

    first.unmount();
    await settle();

    now += 500;
    renderHook(() => useEnvironmentPullRequest("env-flaky"));
    await settle();
    expect(keyedQuery.refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps an environment shown when its view remounts in one commit", async () => {
    keyedQuery.data = { "env-remount": row("open") };
    function View() {
      useEnvironmentPullRequest("env-remount");
      return null;
    }
    const { rerender } = render(<View key="thr_a" />);
    await settle();
    keyedQuery.refresh.mockClear();

    rerender(<View key="thr_b" />);
    await settle();
    expect(keyedQuery.refresh).not.toHaveBeenCalled();
  });
});
