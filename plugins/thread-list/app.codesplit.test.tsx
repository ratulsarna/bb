// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import {
  installTestPluginRuntime,
  loadPluginApp,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { BootThreadList } from "./app/BootThreadList.js";
import { makePluginProject, makeSidebarThread } from "./app/model/fixtures.js";
import {
  collapsedThreadIdsAtom,
  sidebarOrganizationModeAtom,
  sidebarShowEmptyProjectsAtom,
} from "./app/preferences/atoms.js";
import {
  preferencesReadyAtom,
  resetPreferencesSyncForTest,
  setPreferencesMirrorStorageForTest,
} from "./app/preferences/preferences-sync.js";
import { SidebarScrollAreaProvider } from "./app/ui/sidebar-core.js";
import {
  defaultPreferences,
  parsePreferenceValue,
  parseStoredPreferenceValue,
  preferencesChangedSignalSchema,
  type OrganizationMode,
  type PreferenceValues,
} from "./shared/preferences.js";

installTestPluginRuntime();

const appModule = await import("./app.js");
const pluginApp = await loadPluginApp(() => Promise.resolve(appModule));
const threadListSlot = pluginApp.threadLists[0];
if (!threadListSlot) throw new Error("thread-list slot not registered");

const PERSONAL_PROJECT_ID = "proj_personal";

const PROJECTS = [
  makePluginProject({
    id: PERSONAL_PROJECT_ID,
    name: "Personal",
    isPersonal: true,
  }),
  makePluginProject({ id: "proj_app", name: "App" }),
  makePluginProject({ id: "proj_empty", name: "Empty" }),
];

const SECTIONS = [
  { id: "sec_focus", name: "Focus", createdAt: 1, updatedAt: 1 },
];

const THREADS = [
  makeSidebarThread({
    id: "thr_pinned",
    projectId: "proj_app",
    title: "Pinned item",
    isPinned: true,
    pinnedAt: 20,
    pinSortKey: "a",
    createdAt: 20,
    updatedAt: 20,
    latestAttentionAt: 20,
  }),
  makeSidebarThread({
    id: "thr_section",
    projectId: "proj_app",
    title: "Focused thread",
    sectionId: "sec_focus",
    createdAt: 15,
    updatedAt: 15,
    latestAttentionAt: 15,
    host: {
      id: "host_box",
      name: "Workbox",
      experimental_icon: "machine:unknown",
    },
  }),
  makeSidebarThread({
    id: "thr_child",
    projectId: "proj_app",
    title: "Nested child",
    parentThreadId: "thr_section",
    sectionId: "sec_focus",
    createdAt: 14,
    updatedAt: 14,
    latestAttentionAt: 14,
  }),
  makeSidebarThread({
    id: "thr_loose",
    projectId: PERSONAL_PROJECT_ID,
    title: "Loose thread",
    createdAt: 10,
    updatedAt: 10,
    latestAttentionAt: 10,
  }),
];

let restoreIdleStubs: (() => void) | null = null;

function installIdleStubs() {
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;
  const originalRic = window.requestIdleCallback;
  const originalCancelRic = window.cancelIdleCallback;

  let nextId = 1;
  const idleCallbacks = new Map<
    number,
    { callback: IdleRequestCallback; options?: IdleRequestOptions }
  >();
  const cancelledIdleIds: number[] = [];

  window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    callback(0);
    return nextId++;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = vi.fn();
  window.requestIdleCallback = ((
    callback: IdleRequestCallback,
    options?: IdleRequestOptions,
  ) => {
    const id = nextId++;
    idleCallbacks.set(id, { callback, options });
    return id;
  }) as typeof window.requestIdleCallback;
  window.cancelIdleCallback = ((id: number) => {
    cancelledIdleIds.push(id);
    idleCallbacks.delete(id);
  }) as typeof window.cancelIdleCallback;

  restoreIdleStubs = () => {
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    window.requestIdleCallback = originalRic;
    window.cancelIdleCallback = originalCancelRic;
    restoreIdleStubs = null;
  };

  return {
    idleCallbacks,
    cancelledIdleIds,
    flushIdle() {
      for (const [id, entry] of [...idleCallbacks.entries()]) {
        idleCallbacks.delete(id);
        entry.callback({
          didTimeout: false,
          timeRemaining: () => 50,
        });
      }
    },
  };
}

afterEach(() => {
  restoreIdleStubs?.();
  cleanup();
  appModule.resetThreadListForTest();
  resetPreferencesSyncForTest();
  setPreferencesMirrorStorageForTest(undefined);
});

function BootHarness({
  children,
  store,
  scrollElement,
}: {
  children: ReactNode;
  store: ReturnType<typeof createStore>;
  scrollElement: HTMLElement;
}) {
  return (
    <Provider store={store}>
      <SidebarScrollAreaProvider scrollElement={scrollElement}>
        {children}
      </SidebarScrollAreaProvider>
    </Provider>
  );
}

function renderBootList({
  mode = "chronological",
  ready = true,
  showEmptyProjects = true,
  activeThreadId = null,
  collapsedThreads = [],
  threads = THREADS,
  onNavigate = vi.fn(),
  onDataReadyForUpgrade = vi.fn(),
  onRequestImmediateUpgrade = vi.fn(),
}: {
  mode?: OrganizationMode;
  ready?: boolean;
  showEmptyProjects?: boolean;
  activeThreadId?: string | null;
  collapsedThreads?: string[];
  threads?: typeof THREADS;
  onNavigate?: () => void;
  onDataReadyForUpgrade?: () => void;
  onRequestImmediateUpgrade?: () => void;
} = {}) {
  const store = createStore();
  store.set(preferencesReadyAtom(), ready);
  store.set(sidebarOrganizationModeAtom, mode);
  store.set(sidebarShowEmptyProjectsAtom, showEmptyProjects);
  store.set(collapsedThreadIdsAtom, collapsedThreads);
  const scrollElement = document.createElement("div");
  return {
    ...renderSlot(
      { component: BootHarness },
      {
        store,
        scrollElement,
        children: (
          <BootThreadList
            activeThreadId={activeThreadId}
            onNavigate={onNavigate}
            onDataReadyForUpgrade={onDataReadyForUpgrade}
            onRequestImmediateUpgrade={onRequestImmediateUpgrade}
          />
        ),
      },
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: SECTIONS,
          threads,
        },
      },
    ),
    store,
    onNavigate,
    onDataReadyForUpgrade,
    onRequestImmediateUpgrade,
  };
}

function renderAppSlot({
  activeThreadId = null,
  preferences = {},
  scrollElement = document.createElement("div"),
}: {
  activeThreadId?: string | null;
  preferences?: Partial<PreferenceValues>;
  scrollElement?: HTMLElement;
} = {}) {
  setPreferencesMirrorStorageForTest(null);
  const props: PluginThreadListProps = {
    activeThreadId,
    activeProjectId: null,
    isCompactViewport: false,
    experimental_scrollElement: scrollElement,
    onNavigate: vi.fn(),
  };
  return {
    ...renderSlot(threadListSlot, props, {
      sidebarThreads: {
        projects: PROJECTS,
        sections: SECTIONS,
        threads: THREADS,
      },
      rpc: {
        listPreferences: () => ({
          preferences: { ...defaultPreferences(), ...preferences },
        }),
        setPreference: (input: unknown) => input,
      },
    }),
    scrollElement,
  };
}

describe("BootThreadList", () => {
  it("renders loading skeleton and holds upgrade until preferences are ready", () => {
    const { onDataReadyForUpgrade } = renderBootList({ ready: false });
    expect(screen.getByLabelText("Loading sidebar navigation")).toBeTruthy();
    expect(document.querySelectorAll("[data-sidebar-thread-id]")).toHaveLength(
      0,
    );
    expect(onDataReadyForUpgrade).not.toHaveBeenCalled();
  });

  it("renders chronological sections, triggers upgrade, and navigates immediately on click", () => {
    const {
      inspection,
      onNavigate,
      onDataReadyForUpgrade,
      onRequestImmediateUpgrade,
    } = renderBootList({
      activeThreadId: "thr_section",
    });
    expect(onDataReadyForUpgrade).toHaveBeenCalledTimes(1);
    const headers = Array.from(
      document.querySelectorAll('[data-sidebar-sticky-tier="label"] [title]'),
      (element) => element.getAttribute("title"),
    );
    expect(headers).toEqual(["Pinned", "Focus", "Threads"]);
    const link = screen.getByRole("link", { name: "Open Focused thread" });
    expect(link.getAttribute("aria-current")).toBe("page");
    fireEvent.click(link);
    expect(onRequestImmediateUpgrade).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(inspection.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_section",
      options: undefined,
    });
  });

  it("renders collapsed-parent expand chevron and toggles parent while requesting upgrade", () => {
    const { store, onRequestImmediateUpgrade } = renderBootList({
      collapsedThreads: ["thr_section"],
    });
    expect(
      screen.queryByRole("link", { name: "Open Nested child" }),
    ).toBeNull();
    const toggle = screen.getByRole("button", {
      name: "Expand Focused thread threads",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(onRequestImmediateUpgrade).toHaveBeenCalledTimes(1);
    expect(store.get(collapsedThreadIdsAtom)).toEqual([]);
    expect(
      screen.getByRole("link", { name: "Open Nested child" }),
    ).toBeTruthy();
  });

  it("renders parent chevron when thread carries a childCount or hasChildren hint", () => {
    const hintedThreads = [
      {
        ...makeSidebarThread({
          id: "thr_hinted_count",
          projectId: PERSONAL_PROJECT_ID,
          title: "Hinted parent count",
          createdAt: 20,
          updatedAt: 20,
          latestAttentionAt: 20,
        }),
        childCount: 2,
      },
      {
        ...makeSidebarThread({
          id: "thr_hinted_flag",
          projectId: PERSONAL_PROJECT_ID,
          title: "Hinted parent flag",
          createdAt: 10,
          updatedAt: 10,
          latestAttentionAt: 10,
        }),
        hasChildren: true,
      },
    ];
    renderBootList({
      threads: hintedThreads,
      collapsedThreads: ["thr_hinted_count", "thr_hinted_flag"],
    });
    expect(
      screen.getByRole("button", {
        name: "Expand Hinted parent count threads",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Expand Hinted parent flag threads",
      }),
    ).toBeTruthy();
  });

  it("supports project and machine modes on boot", () => {
    renderBootList({ mode: "project", showEmptyProjects: false });
    expect(
      Array.from(
        document.querySelectorAll('[data-sidebar-sticky-tier="label"] [title]'),
        (element) => element.getAttribute("title"),
      ),
    ).toEqual(["Pinned", "App", "Threads"]);
    cleanup();

    renderBootList({ mode: "machine" });
    expect(
      Array.from(
        document.querySelectorAll('[data-sidebar-sticky-tier="label"] [title]'),
        (element) => element.getAttribute("title"),
      ),
    ).toEqual(["Pinned", "Workbox", "No machine"]);
  });
});

describe("BootThreadList to FullThreadList handoff", () => {
  it.each(["pointerenter", "focus", "contextmenu"] as const)(
    "defers idle upgrade via requestIdleCallback and upgrades immediately on %s",
    async (triggerEvent) => {
      const idle = installIdleStubs();
      const { rpcCalls } = renderAppSlot({ activeThreadId: "thr_section" });

      await screen.findByRole("link", { name: "Open Focused thread" });
      expect(
        document.querySelector("[data-sidebar-boot-shell]"),
      ).not.toBeNull();
      expect(idle.idleCallbacks.size).toBe(1);
      const [entry] = idle.idleCallbacks.values();
      expect(entry?.options).toEqual({ timeout: 1_500 });

      const link = screen.getByRole("link", { name: "Open Focused thread" });
      if (triggerEvent === "pointerenter") {
        fireEvent.pointerEnter(link);
      } else if (triggerEvent === "focus") {
        fireEvent.focus(link);
      } else {
        fireEvent.contextMenu(link);
      }

      expect(idle.cancelledIdleIds.length).toBe(1);
      await waitFor(() => {
        expect(document.querySelector("[data-sidebar-boot-shell]")).toBeNull();
      });
      expect(
        screen.getByRole("button", { name: "Pinned actions" }),
      ).toBeTruthy();
      expect(rpcCalls.map((call) => call.method)).toEqual(["listPreferences"]);
    },
  );

  it("preserves keyboard focus, active selection, and scroll position across boot-to-full swap", async () => {
    installIdleStubs();
    const scrollElement = document.createElement("div");
    scrollElement.scrollTop = 180;
    const { rpcCalls } = renderAppSlot({
      activeThreadId: "thr_section",
      scrollElement,
    });

    const firstLink = await screen.findByRole("link", {
      name: "Open Pinned item",
    });
    expect(document.querySelector("[data-sidebar-boot-shell]")).not.toBeNull();
    firstLink.focus();
    fireEvent.keyDown(firstLink, { key: "ArrowDown" });

    await waitFor(() => {
      expect(document.querySelector("[data-sidebar-boot-shell]")).toBeNull();
    });
    const activeLink = document.querySelector<HTMLElement>(
      'a[data-sidebar-thread-id="thr_section"]',
    );
    expect(activeLink).not.toBeNull();
    expect(document.activeElement).toBe(activeLink);
    expect(activeLink?.closest(".bb-sidebar-selected-row")).not.toBeNull();
    expect(scrollElement.scrollTop).toBe(180);
    expect(rpcCalls.map((call) => call.method)).toEqual(["listPreferences"]);
  });

  it("upgrades via requestIdleCallback without user interaction and runs listPreferences once", async () => {
    const idle = installIdleStubs();
    const { rpcCalls } = renderAppSlot({
      preferences: { collapsedThreads: ["thr_section"] },
    });

    await screen.findByRole("button", {
      name: "Expand Focused thread threads",
    });
    expect(document.querySelector("[data-sidebar-boot-shell]")).not.toBeNull();
    expect(idle.idleCallbacks.size).toBe(1);

    act(() => {
      idle.flushIdle();
    });

    await waitFor(() => {
      expect(document.querySelector("[data-sidebar-boot-shell]")).toBeNull();
    });
    expect(
      screen.getByRole("button", { name: "Expand Focused thread threads" }),
    ).toBeTruthy();
    expect(rpcCalls.map((call) => call.method)).toEqual(["listPreferences"]);
  });
});

describe("zero-zod shared preferences validation", () => {
  it("validates and normalizes preference values without zod", () => {
    expect(parsePreferenceValue("showProviderIcons", true)).toEqual({
      success: true,
      value: true,
    });
    expect(parsePreferenceValue("showProviderIcons", "true").success).toBe(
      false,
    );
    expect(parsePreferenceValue("environmentGrouping", "auto")).toEqual({
      success: true,
      value: "auto",
    });
    expect(parsePreferenceValue("environmentGrouping", "never").success).toBe(
      false,
    );
    expect(
      parsePreferenceValue("threadLifecycles", ["active", "active"]).success,
    ).toBe(false);
    expect(
      parsePreferenceValue("hiddenGroups", [
        "threads",
        "project:a",
        "project:a",
      ]),
    ).toEqual({
      success: true,
      value: ["threads", "project:a"],
    });
    expect(
      parseStoredPreferenceValue("rowActions", [
        "pin",
        "bad-key",
        "core/archive",
        "bb--core/pin",
      ]),
    ).toEqual({
      success: true,
      value: ["bb--core/pin", "bb--core/archive"],
    });
  });

  it("enforces strict shape on preferencesChangedSignalSchema", () => {
    expect(
      preferencesChangedSignalSchema.safeParse({
        key: "organizationMode",
        value: "project",
        origin: null,
      }),
    ).toEqual({
      success: true,
      data: { key: "organizationMode", value: "project", origin: null },
    });
    expect(
      preferencesChangedSignalSchema.safeParse({
        key: "organizationMode",
        value: "project",
        origin: "tab-1",
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      preferencesChangedSignalSchema.safeParse({
        key: "unknown",
        value: 1,
        origin: null,
      }).success,
    ).toBe(false);
    expect(
      preferencesChangedSignalSchema.safeParse({
        key: "organizationMode",
        value: "project",
        origin: 123,
      }).success,
    ).toBe(false);
  });
});
