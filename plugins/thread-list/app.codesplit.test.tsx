// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { BootThreadList } from "./app/BootThreadList.js";
import { makePluginProject, makeSidebarThread } from "./app/model/fixtures.js";
import {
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
  parsePreferenceValue,
  parseStoredPreferenceValue,
  preferencesChangedSignalSchema,
  type OrganizationMode,
} from "./shared/preferences.js";

installTestPluginRuntime();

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
    id: "thr_loose",
    projectId: PERSONAL_PROJECT_ID,
    title: "Loose thread",
    createdAt: 10,
    updatedAt: 10,
    latestAttentionAt: 10,
  }),
];

afterEach(() => {
  cleanup();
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
  onNavigate = vi.fn(),
  onDataReadyForUpgrade = vi.fn(),
}: {
  mode?: OrganizationMode;
  ready?: boolean;
  showEmptyProjects?: boolean;
  activeThreadId?: string | null;
  onNavigate?: () => void;
  onDataReadyForUpgrade?: () => void;
} = {}) {
  const store = createStore();
  store.set(preferencesReadyAtom(), ready);
  store.set(sidebarOrganizationModeAtom, mode);
  store.set(sidebarShowEmptyProjectsAtom, showEmptyProjects);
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
          />
        ),
      },
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: SECTIONS,
          threads: THREADS,
        },
      },
    ),
    onNavigate,
    onDataReadyForUpgrade,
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
    const { inspection, onNavigate, onDataReadyForUpgrade } = renderBootList({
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
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(inspection.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_section",
      options: undefined,
    });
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
