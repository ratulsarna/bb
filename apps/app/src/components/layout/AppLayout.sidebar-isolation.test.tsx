// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { defaultAppSettings } from "@bb/domain";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import {
  sidebarNavigationQueryKey,
  systemConfigQueryKey,
} from "@/hooks/queries/query-keys";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { AppLayout } from "./AppLayout";

vi.mock("./AppLayoutSidebar", () => ({
  AppLayoutSidebar: () => <aside data-testid="sidebar" />,
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useEnvironmentListRealtimeSubscription: vi.fn(),
  useHostListRealtimeSubscription: vi.fn(),
  useProjectListRealtimeSubscription: vi.fn(),
  useSystemRealtimeSubscription: vi.fn(),
  useThreadListRealtimeSubscription: vi.fn(),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({ accessState: "unavailable" }),
}));

vi.mock("@/hooks/usePluginSafeModeCommands", () => ({
  usePluginSafeModeCommands: () => undefined,
}));

vi.mock("@/components/project/ProjectActionsProvider", () => ({
  ProjectActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/thread/ThreadActionsProvider", () => ({
  ThreadActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/dialogs/LazyProjectPathDialog", () => ({
  LazyProjectPathDialog: () => null,
}));

vi.mock("@/components/commands/CommandPalette", () => ({
  CommandPalette: () => null,
}));

vi.mock("@/components/notifications/NotificationCenter", () => ({
  NotificationCenter: () => null,
}));

vi.mock("@/components/plugin/PluginAppOverlays", () => ({
  PluginAppOverlays: () => null,
}));

vi.mock("@/components/plugin/ThreadRowMetadataCollectors", () => ({
  ThreadRowMetadataCollectors: () => null,
}));

vi.mock("@/lib/bb-desktop", () => ({
  BROWSER_SIDEBAR_TRIGGER_INSET_CLASS: "",
  CHROME_ROW_CLASS: "",
  DEFAULT_DESKTOP_WINDOW_STATE: { isFullScreen: false },
  MACOS_CHROME_CONTROL_AXIS_CLASS: "",
  MACOS_CHROME_CONTROL_NO_DRAG_CLASS: "",
  MACOS_TITLE_BAR_CONTROL_AXIS_CLASS: "",
  MACOS_TITLE_BAR_CONTROL_SIZE_CLASS: "",
  MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS: "",
  MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS: "",
  MACOS_WINDOW_DRAG_CLASS: "",
  MACOS_WINDOW_NO_DRAG_CLASS: "",
  getBbDesktopInfo: () => null,
  shouldReserveMacosTrafficLights: () => false,
  shouldUseMacosDesktopChrome: () => false,
}));

vi.mock("@/lib/favicon-color-preference", () => ({
  useFaviconBadge: vi.fn(),
}));

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    hostId: null,
    hostName: null,
    hosts: [],
    isCreating: false,
    platform: "darwin",
    projectPathDialog: { onOpenChange: vi.fn(), target: null },
    submitProjectPath: vi.fn(),
  }),
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useArchivedThreads: () => ({ data: undefined }),
  useChildThreads: () => ({ data: undefined }),
  didThreadDetailBootstrapRefreshAfterMount: () => true,
  useThread: () => ({
    data: {
      id: "thr_active",
      projectId: "proj_one",
      title: "Active Thread",
      titleFallback: "Active Thread",
      lastReadAt: 100,
      latestAttentionAt: 100,
    },
  }),
  useThreadDetailBootstrap: () => ({
    data: { projectId: "proj_one" },
    isError: false,
    isSuccess: true,
  }),
  useThreadPendingInteractions: () => ({ data: [] }),
}));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AppLayout sidebar navigation leaf isolation", () => {
  it("does not re-render layout children on background sidebar thread updates while still syncing attention", async () => {
    const setAttentionThreads = vi.fn();
    vi.stubGlobal("bbDesktop", { setAttentionThreads });
    const { queryClient, wrapper } = createQueryClientTestHarness();
    queryClient.setQueryData(
      systemConfigQueryKey(),
      makeSystemConfig({ generalSettings: defaultAppSettings }),
    );
    const baseBootstrap = makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          id: "proj_one",
          name: "Project One",
          threads: [
            makeThreadListEntry({
              id: "thr_active",
              projectId: "proj_one",
              title: "Active Thread",
              lastReadAt: 100,
              latestAttentionAt: 100,
            }),
            makeThreadListEntry({
              id: "thr_bg",
              projectId: "proj_one",
              title: "Background Thread",
              lastReadAt: 100,
              latestAttentionAt: 100,
            }),
          ],
        }),
      ],
    });
    queryClient.setQueryData(sidebarNavigationQueryKey(), baseBootstrap);

    let childRenders = 0;
    function PaneContentProbe() {
      childRenders += 1;
      return <div data-testid="pane-content-probe" />;
    }

    render(
      <MemoryRouter initialEntries={["/projects/proj_one/threads/thr_active"]}>
        <AppCommandProvider>
          <AppLayout>
            <PaneContentProbe />
          </AppLayout>
        </AppCommandProvider>
      </MemoryRouter>,
      { wrapper },
    );

    await waitFor(() => expect(document.title).toBe("Active Thread"));
    const settledChildRenders = childRenders;

    for (let tick = 1; tick <= 25; tick += 1) {
      act(() => {
        queryClient.setQueryData(sidebarNavigationQueryKey(), {
          ...baseBootstrap,
          projects: [
            {
              ...baseBootstrap.projects[0]!,
              threads: [
                baseBootstrap.projects[0]!.threads[0]!,
                makeThreadListEntry({
                  id: "thr_bg",
                  projectId: "proj_one",
                  title: "Background Thread",
                  updatedAt: tick * 1000,
                  lastReadAt: 100,
                  latestAttentionAt: 100 + tick,
                  hasPendingInteraction: tick === 25,
                }),
              ],
            },
          ],
        });
      });
    }

    await waitFor(() =>
      expect(setAttentionThreads).toHaveBeenLastCalledWith({
        pendingThreadIds: ["thr_bg"],
        unreadThreadIds: [],
      }),
    );
    expect(childRenders).toBe(settledChildRenders);
  });
});
