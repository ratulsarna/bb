// @vitest-environment jsdom

import { act, cleanup, waitFor } from "@testing-library/react";
import { experimental_makeActionContext } from "@get-bb/plugin-sdk/testing";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BbNavigate,
  PluginBrowserBbSdk,
  PluginThreadAction,
  PluginThreadActionTarget,
} from "@get-bb/plugin-sdk/app";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { makePluginProject, sdkResult } from "../model/fixtures.js";
import {
  preferenceValueAtom,
  resetPreferencesSyncForTest,
} from "../preferences/preferences-sync.js";
import {
  resetSidebarDataCacheForTest,
  useSidebarData,
} from "../model/use-sidebar-data.js";
import {
  sidebarManualSectionOrderAtom,
  sidebarOrganizationModeAtom,
} from "../preferences/atoms.js";

installTestPluginRuntime();
const { experimental_useAppPanel, useBbNavigate, useSdk } =
  await import("@get-bb/plugin-sdk/app");
const { moveThreadAction } = await import("./moveThreadAction.js");

afterEach(() => {
  cleanup();
  resetPreferencesSyncForTest();
  resetSidebarDataCacheForTest();
  vi.restoreAllMocks();
});

function makeSection(id: string, name: string) {
  return { id, name, createdAt: 1, updatedAt: 1 };
}

function makeTarget(
  overrides: Partial<PluginThreadActionTarget> = {},
): PluginThreadActionTarget {
  return {
    id: "thr_move",
    projectId: "proj_test",
    parentThreadId: null,
    parentNotifications: "auto",
    archivedAt: null,
    pinnedAt: null,
    sectionId: "sec_a",
    isUnread: false,
    isHidden: false,
    status: "idle",
    environment: null,
    ...overrides,
  };
}

interface Collected {
  item(thread: PluginThreadActionTarget): PluginThreadAction | null;
  bulkItem(
    threads: readonly PluginThreadActionTarget[],
  ): PluginThreadAction | null;
}

function Probe({ collected }: { collected: { current: Collected | null } }) {
  const useData = moveThreadAction.useData;
  if (useData === undefined) throw new Error("Move reads its destinations");
  const data = useData({ threadIds: [], experimental_threads: [] });
  const sdk: PluginBrowserBbSdk = useSdk();
  const navigate: BbNavigate = useBbNavigate();
  const panel = experimental_useAppPanel();
  collected.current = {
    item: (thread) =>
      moveThreadAction.item({
        thread,
        data,
        ...experimental_makeActionContext({ sdk, navigate, panel }),
      }),
    bulkItem: (threads) =>
      moveThreadAction.experimental_bulkItem?.({
        threads,
        data,
        ...experimental_makeActionContext({ sdk, navigate, panel }),
      }) ?? null,
  };
  return null;
}

function StoreHarness({
  children,
  store,
}: {
  children: ReactNode;
  store: ReturnType<typeof createStore>;
}) {
  return <Provider store={store}>{children}</Provider>;
}

function renderMove(
  organizationMode: "chronological" | "project" = "chronological",
  ancestry: Record<string, string[]> = {},
) {
  const store = createStore();
  const collected: { current: Collected | null } = { current: null };
  const unpin = vi.fn(sdkResult({ ok: true }));
  const update = vi.fn(sdkResult({ ok: true }));
  const experimental_listAncestors = vi.fn(
    ({ threadIds }: { threadIds: readonly string[] }) =>
      Promise.resolve({
        threads: threadIds.map((threadId) => ({
          threadId,
          ancestorIds: ancestry[threadId] ?? [],
        })),
      }),
  );
  const slot = renderSlot(
    { component: StoreHarness },
    { children: <Probe collected={collected} />, store },
    {
      sidebarThreads: {
        threads: [],
        projects: [makePluginProject()],
        sections: [makeSection("sec_a", "Alpha"), makeSection("sec_b", "Beta")],
      },
      sdk: { threads: { unpin, update, experimental_listAncestors } },
      rpc: {
        listPreferences: () => ({
          preferences: {
            organizationMode,
            manualSectionOrder: [
              "pinned",
              "threads",
              "section:sec_b",
              "section:sec_a",
            ],
          },
        }),
      },
    },
  );
  const item = (thread: PluginThreadActionTarget) => {
    if (collected.current === null) throw new Error("Probe did not render");
    return collected.current.item(thread);
  };
  const bulkItem = (threads: readonly PluginThreadActionTarget[]) => {
    if (collected.current === null) throw new Error("Probe did not render");
    return collected.current.bulkItem(threads);
  };
  return {
    item,
    bulkItem,
    sdkCalls: slot.inspection.sdkCalls,
    hydrated: () =>
      waitFor(() =>
        expect(store.get(preferenceValueAtom("organizationMode"))).toBe(
          organizationMode,
        ),
      ),
  };
}

function run(action: PluginThreadAction | null, value: string) {
  if (action === null) throw new Error("Move is hidden");
  return action.run({ value, requestRename: () => {} });
}

describe("Move to section", () => {
  it("offers the sections in the list's order and marks the current one", async () => {
    const { item, hydrated } = renderMove();
    await hydrated();
    await waitFor(() =>
      expect(item(makeTarget())?.choices?.items).toEqual([
        { id: "threads", label: "Threads", selected: false, disabled: false },
        { id: "sec_b", label: "Beta", selected: false, disabled: false },
        { id: "sec_a", label: "Alpha", selected: true, disabled: true },
      ]),
    );
  });

  it.each([
    ["a child thread", makeTarget({ parentThreadId: "thr_parent" })],
    ["an archived thread", makeTarget({ archivedAt: 5 })],
    ["a hidden thread", makeTarget({ isHidden: true })],
  ])("is hidden for %s", async (_label, thread) => {
    const { item, hydrated } = renderMove();
    await hydrated();
    expect(item(thread)).toBeNull();
  });

  it("is hidden when the list is not organized chronologically", async () => {
    const { item, hydrated } = renderMove("project");
    await hydrated();
    await waitFor(() => expect(item(makeTarget())).toBeNull());
  });

  it("moves an unpinned thread with one update", async () => {
    const { item, sdkCalls, hydrated } = renderMove();
    await hydrated();
    await run(item(makeTarget()), "sec_b");
    await waitFor(() =>
      expect(sdkCalls).toEqual([
        {
          method: "threads.update",
          args: [{ threadId: "thr_move", sectionId: "sec_b" }],
        },
      ]),
    );
  });

  it("unpins a pinned thread before moving it, and only unpins for its own section", async () => {
    const { item, sdkCalls, hydrated } = renderMove();
    await hydrated();
    const pinned = makeTarget({ pinnedAt: 2 });
    await run(item(pinned), "threads");
    await waitFor(() =>
      expect(sdkCalls).toEqual([
        { method: "threads.unpin", args: [{ threadId: "thr_move" }] },
        {
          method: "threads.update",
          args: [{ threadId: "thr_move", sectionId: null }],
        },
      ]),
    );
    sdkCalls.length = 0;
    await run(item(pinned), "sec_a");
    await waitFor(() =>
      expect(sdkCalls).toEqual([
        { method: "threads.unpin", args: [{ threadId: "thr_move" }] },
      ]),
    );
  });
});

describe("Move to section for a selection", () => {
  it("moves selected roots while preserving descendants and detaching independently selected children", async () => {
    const { bulkItem, sdkCalls, hydrated } = renderMove("chronological", {
      child: ["parent"],
      grandchild: ["middle", "parent"],
      independent: ["other-parent"],
    });
    await hydrated();
    const action = await waitFor(() => {
      const evaluated = bulkItem([
        makeTarget({ id: "parent" }),
        makeTarget({ id: "child", parentThreadId: "parent" }),
        makeTarget({ id: "grandchild", parentThreadId: "middle" }),
        makeTarget({
          id: "independent",
          parentThreadId: "other-parent",
          pinnedAt: 1,
        }),
      ]);
      expect(evaluated).not.toBeNull();
      return evaluated;
    });
    await run(action, "sec_b");
    expect(
      sdkCalls.filter(
        (call) => call.method !== "threads.experimental_listAncestors",
      ),
    ).toEqual([
      {
        method: "threads.update",
        args: [{ threadId: "parent", sectionId: "sec_b" }],
      },
      { method: "threads.unpin", args: [{ threadId: "independent" }] },
      {
        method: "threads.update",
        args: [
          { threadId: "independent", sectionId: "sec_b", parentThreadId: null },
        ],
      },
    ]);
  });

  it("marks a section current only when every selected thread is already in it", async () => {
    const { bulkItem, hydrated } = renderMove();
    await hydrated();
    await waitFor(() =>
      expect(
        bulkItem([
          makeTarget({ id: "a" }),
          makeTarget({ id: "b", sectionId: "sec_b" }),
        ])?.choices?.items.map((choice) => choice.selected),
      ).toEqual([false, false, false]),
    );
    expect(
      bulkItem([
        makeTarget({ id: "a" }),
        makeTarget({ id: "b" }),
      ])?.choices?.items.map((choice) => choice.selected),
    ).toEqual([false, false, true]);
  });
});

describe("Move to section sidebar subscription", () => {
  interface TestPluginRuntime {
    pluginSdkApp: {
      experimental_useSidebarThreads: (options?: {
        experimental_enabled?: boolean;
        experimental_paginateActive?: boolean;
      }) => unknown;
    };
  }

  function getRuntime(): TestPluginRuntime {
    return (globalThis as unknown as { __bbPluginRuntime: TestPluginRuntime })
      .__bbPluginRuntime;
  }

  it("reads published sidebar sections without enabling a duplicate unpaginated thread subscription", async () => {
    const spy = vi.spyOn(
      getRuntime().pluginSdkApp,
      "experimental_useSidebarThreads",
    );
    const store = createStore();
    const collected: { current: Collected | null } = { current: null };

    function SidebarPublisher() {
      useSidebarData();
      return null;
    }

    function Combined({ showMove }: { showMove: boolean }) {
      return (
        <StoreHarness store={store}>
          <SidebarPublisher />
          {showMove ? <Probe collected={collected} /> : null}
        </StoreHarness>
      );
    }

    const slot = renderSlot(
      { component: Combined },
      { showMove: false },
      {
        sidebarThreads: {
          threads: [],
          projects: [makePluginProject()],
          sections: [
            makeSection("sec_a", "Alpha"),
            makeSection("sec_b", "Beta"),
          ],
        },
        rpc: {
          listPreferences: () => ({
            preferences: {
              organizationMode: "chronological",
              manualSectionOrder: [
                "pinned",
                "threads",
                "section:sec_b",
                "section:sec_a",
              ],
            },
          }),
        },
      },
    );

    await waitFor(() =>
      expect(store.get(preferenceValueAtom("organizationMode"))).toBe(
        "chronological",
      ),
    );
    spy.mockClear();

    slot.rerender(<Combined showMove />);
    await waitFor(() =>
      expect(collected.current?.item(makeTarget())?.choices?.items).toEqual([
        { id: "threads", label: "Threads", selected: false, disabled: false },
        { id: "sec_b", label: "Beta", selected: false, disabled: false },
        { id: "sec_a", label: "Alpha", selected: true, disabled: true },
      ]),
    );

    const moveCalls = spy.mock.calls.filter(
      ([options]) => options?.experimental_enabled === false,
    );
    expect(moveCalls.length).toBeGreaterThan(0);
    for (const [options] of moveCalls) {
      expect(options?.experimental_paginateActive).toBe(true);
    }
    expect(spy.mock.calls.some(([options]) => options === undefined)).toBe(
      false,
    );
  });

  it("never requests an unpaginated full subscription even without a mounted sidebar list", async () => {
    const spy = vi.spyOn(
      getRuntime().pluginSdkApp,
      "experimental_useSidebarThreads",
    );
    const { item, hydrated } = renderMove("project");
    await hydrated();
    await waitFor(() => expect(item(makeTarget())).toBeNull());

    expect(spy.mock.calls.length).toBeGreaterThan(0);
    for (const [options] of spy.mock.calls) {
      expect(options?.experimental_paginateActive).toBe(true);
    }
    expect(spy.mock.calls.at(-1)?.[0]).toMatchObject({
      experimental_enabled: false,
      experimental_paginateActive: true,
    });
  });

  it("falls back to a paginated subscription when useSidebarData unmounts", async () => {
    const spy = vi.spyOn(
      getRuntime().pluginSdkApp,
      "experimental_useSidebarThreads",
    );
    const store = createStore();
    const collected: { current: Collected | null } = { current: null };

    function SidebarPublisher() {
      useSidebarData();
      return null;
    }

    function Combined({ mountSidebar }: { mountSidebar: boolean }) {
      return (
        <StoreHarness store={store}>
          {mountSidebar ? <SidebarPublisher /> : null}
          <Probe collected={collected} />
        </StoreHarness>
      );
    }

    const slot = renderSlot(
      { component: Combined },
      { mountSidebar: true },
      {
        sidebarThreads: {
          threads: [],
          projects: [makePluginProject()],
          sections: [
            makeSection("sec_a", "Alpha"),
            makeSection("sec_b", "Beta"),
          ],
        },
        rpc: {
          listPreferences: () => ({
            preferences: {
              organizationMode: "chronological",
              manualSectionOrder: [
                "pinned",
                "threads",
                "section:sec_a",
                "section:sec_b",
              ],
            },
          }),
        },
      },
    );

    await waitFor(() =>
      expect(collected.current?.item(makeTarget())?.choices?.items).toEqual([
        { id: "threads", label: "Threads", selected: false, disabled: false },
        { id: "sec_a", label: "Alpha", selected: true, disabled: true },
        { id: "sec_b", label: "Beta", selected: false, disabled: false },
      ]),
    );
    spy.mockClear();

    slot.rerender(<Combined mountSidebar={false} />);
    await waitFor(() =>
      expect(collected.current?.item(makeTarget())?.choices?.items).toEqual([
        { id: "threads", label: "Threads", selected: false, disabled: false },
        { id: "sec_a", label: "Alpha", selected: true, disabled: true },
        { id: "sec_b", label: "Beta", selected: false, disabled: false },
      ]),
    );

    expect(spy.mock.calls.length).toBeGreaterThan(0);
    for (const [options] of spy.mock.calls) {
      expect(options?.experimental_paginateActive).toBe(true);
    }
    expect(spy.mock.calls.at(-1)?.[0]).toMatchObject({
      experimental_enabled: true,
      experimental_paginateActive: true,
    });
  });

  it("reflects renamed, added, deleted, and reordered sections immediately while mounted", async () => {
    const store = createStore();
    const collected: { current: Collected | null } = { current: null };
    let currentSections = [
      makeSection("sec_a", "Alpha"),
      makeSection("sec_b", "Beta"),
    ];
    const baseHook = getRuntime().pluginSdkApp.experimental_useSidebarThreads;
    vi.spyOn(
      getRuntime().pluginSdkApp,
      "experimental_useSidebarThreads",
    ).mockImplementation((options) => {
      const state = baseHook(options) as Record<string, unknown>;
      return { ...state, sections: currentSections };
    });

    function SidebarPublisher({ version }: { version: number }) {
      void version;
      useSidebarData();
      return null;
    }

    function Combined({ version }: { version: number }) {
      return (
        <StoreHarness store={store}>
          <SidebarPublisher version={version} />
          <Probe collected={collected} />
        </StoreHarness>
      );
    }

    const slot = renderSlot(
      { component: Combined },
      { version: 1 },
      {
        sidebarThreads: {
          threads: [],
          projects: [makePluginProject()],
          sections: currentSections,
        },
        rpc: {
          listPreferences: () => ({
            preferences: {
              organizationMode: "chronological",
              manualSectionOrder: [
                "pinned",
                "threads",
                "section:sec_a",
                "section:sec_b",
              ],
            },
          }),
        },
      },
    );

    await waitFor(() =>
      expect(
        collected.current
          ?.item(makeTarget())
          ?.choices?.items.map((choice) => choice.label),
      ).toEqual(["Threads", "Alpha", "Beta"]),
    );

    currentSections = [
      makeSection("sec_a", "Alpha Prime"),
      makeSection("sec_c", "Gamma"),
    ];
    slot.rerender(<Combined version={2} />);
    await waitFor(() =>
      expect(
        collected.current
          ?.item(makeTarget())
          ?.choices?.items.map((choice) => choice.label),
      ).toEqual(["Threads", "Alpha Prime", "Gamma"]),
    );

    act(() => {
      store.set(sidebarManualSectionOrderAtom, [
        "pinned",
        "section:sec_c",
        "threads",
        "section:sec_a",
      ]);
    });
    await waitFor(() =>
      expect(
        collected.current
          ?.item(makeTarget())
          ?.choices?.items.map((choice) => choice.label),
      ).toEqual(["Gamma", "Threads", "Alpha Prime"]),
    );
  });

  it("toggles destinations cleanly when switching between chronological, project, and machine modes", async () => {
    const store = createStore();
    const collected: { current: Collected | null } = { current: null };
    const spy = vi.spyOn(
      getRuntime().pluginSdkApp,
      "experimental_useSidebarThreads",
    );

    renderSlot(
      { component: StoreHarness },
      { children: <Probe collected={collected} />, store },
      {
        sidebarThreads: {
          threads: [],
          projects: [makePluginProject()],
          sections: [makeSection("sec_a", "Alpha")],
        },
        rpc: {
          listPreferences: () => ({
            preferences: {
              organizationMode: "chronological",
              manualSectionOrder: ["pinned", "threads", "section:sec_a"],
            },
          }),
        },
      },
    );

    await waitFor(() =>
      expect(collected.current?.item(makeTarget())?.choices?.items).toEqual([
        { id: "threads", label: "Threads", selected: false, disabled: false },
        { id: "sec_a", label: "Alpha", selected: true, disabled: true },
      ]),
    );

    act(() => {
      store.set(sidebarOrganizationModeAtom, "project");
    });
    await waitFor(() =>
      expect(collected.current?.item(makeTarget())).toBeNull(),
    );
    expect(spy.mock.calls.at(-1)?.[0]).toMatchObject({
      experimental_enabled: false,
      experimental_paginateActive: true,
    });

    act(() => {
      store.set(sidebarOrganizationModeAtom, "machine");
    });
    await waitFor(() =>
      expect(collected.current?.item(makeTarget())).toBeNull(),
    );

    act(() => {
      store.set(sidebarOrganizationModeAtom, "chronological");
    });
    await waitFor(() =>
      expect(collected.current?.item(makeTarget())?.choices?.items).toEqual([
        { id: "threads", label: "Threads", selected: false, disabled: false },
        { id: "sec_a", label: "Alpha", selected: true, disabled: true },
      ]),
    );
  });
});
