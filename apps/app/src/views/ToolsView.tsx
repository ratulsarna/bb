import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import "@bb/shared-ui/icon-extended";
import type { TerminalSession } from "@bb/server-contract";
import { setSecondaryPanelTabsInState } from "@bb/client-core";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { Skeleton } from "@bb/shared-ui/skeleton";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import {
  pluginDetailLocation,
  withoutPluginListing,
} from "@/components/plugin/plugin-detail-key";
import { PluginDetailTabContent } from "@/components/plugin/plugin-detail-navigation";
import { PluginsOverview } from "@/components/plugin/PluginsOverview";
import {
  PLUGINS_BROWSE_PANEL_STATE_ID,
  takeLegacyPluginWorkspaceTabs,
} from "@/components/plugin/plugin-workspace-state";
import { LazyThreadSecondaryPanel } from "@/components/secondary-panel/lazySecondaryPanelComponents";
import {
  SecondaryPanelLayout,
  type SecondaryPanelRenderArgs,
} from "@/components/secondary-panel/SecondaryPanelLayout";
import type { SecondaryPanelRenderableTab } from "@/components/secondary-panel/secondaryPanelTab";
import type { SecondaryPanelFixedTab } from "@/components/secondary-panel/ThreadSecondaryPanel";
import { secondaryPanelWidthPercentAtom } from "@/components/secondary-panel/threadSecondaryPanelAtoms";
import {
  NO_WORKSPACE_TAGS,
  usePanelTabPresenter,
} from "@/components/secondary-panel/usePanelTabPresenter";
import { useThreadFileTabs } from "@/components/secondary-panel/useThreadFileTabs";
import { ResourceScrollPage } from "@/components/tools/ResourceScrollPage";
import {
  useAppPanelController,
  type AppFixedTabDestination,
} from "@/lib/app-fixed-tab-navigation";
import { AppNavigationSurfaceProvider } from "@/lib/app-navigation-host";
import { AppPanelTabsPublisher } from "@/lib/app-panel-tabs";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import {
  useFixedPanelTabsState,
  useGetFixedPanelTabsState,
  useUpdateFixedPanelTabsState,
} from "@/lib/fixed-panel-tabs";
import {
  createPluginDetailFixedPanelTab,
  type PluginDetailFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { getPluginsRoutePath } from "@/lib/route-paths";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";

function ResourceBodyFallback() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-4 pb-4 pt-2 md:px-5">
        <div className="space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-24 w-full rounded-md" />
          <Skeleton className="h-24 w-full rounded-md" />
        </div>
      </div>
    </div>
  );
}

function PluginsToolView({
  onOpenPlugin,
}: {
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <ResourceScrollPage fillViewport>
      <PluginsOverview onOpenPlugin={onOpenPlugin} />
    </ResourceScrollPage>
  );
}

const NO_TERMINALS: ReadonlyMap<string, TerminalSession> = new Map();
const NO_PANEL_DESTINATIONS: readonly AppFixedTabDestination[] = [];
const BROWSE_TAB_CONTEXT = { kind: "thread" } as const;
const NO_FIXED_TABS: readonly SecondaryPanelFixedTab[] = [];

export function PluginsView({ detailKey }: { detailKey?: string } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const focusReturnRef = useRef<HTMLButtonElement | null>(null);
  const [isPluginDetailFullPage, setIsPluginDetailFullPage] = useState(false);
  const isCompact = useIsCompactViewport();
  const panelState = useFixedPanelTabsState(
    PLUGINS_BROWSE_PANEL_STATE_ID,
    null,
  );
  const updatePanelState = useUpdateFixedPanelTabsState(
    PLUGINS_BROWSE_PANEL_STATE_ID,
    null,
  );
  const getPanelState = useGetFixedPanelTabsState(
    PLUGINS_BROWSE_PANEL_STATE_ID,
  );
  const {
    closeTab: closePanelTab,
    openPluginDetail,
    orderedSecondaryFileTabs,
    renamePluginDetailTab,
    reorderTab,
  } = useThreadFileTabs({
    panelStateId: PLUGINS_BROWSE_PANEL_STATE_ID,
    syncThreadId: null,
    environmentId: null,
    fileOwnerThreadId: null,
    preserveWorkspaceTabsAcrossContexts: true,
    storageFiles: undefined,
    terminalSessions: undefined,
  });
  const detailTabs = useMemo(
    () =>
      orderedSecondaryFileTabs.filter(
        (tab): tab is PluginDetailFixedPanelTab => tab.kind === "plugin-detail",
      ),
    [orderedSecondaryFileTabs],
  );
  const storedActiveDetailKey = panelState.secondary.isOpen
    ? (detailTabs.find((tab) => tab.id === panelState.secondary.activeTabId)
        ?.detailKey ?? null)
    : null;
  const activePluginId = detailKey ?? storedActiveDetailKey;
  const isPanelOpen =
    activePluginId !== null && (!isCompact || detailKey !== undefined);

  useEffect(() => {
    const legacy = takeLegacyPluginWorkspaceTabs();
    if (legacy === null) return;
    updatePanelState((state) => {
      const openIds = new Set(state.secondary.tabs.map((tab) => tab.id));
      const legacyTabs = legacy.detailKeys
        .map((key) =>
          createPluginDetailFixedPanelTab({ detailKey: key, title: key }),
        )
        .filter((tab) => !openIds.has(tab.id));
      const activeTab =
        legacy.activeDetailKey === null
          ? null
          : createPluginDetailFixedPanelTab({
              detailKey: legacy.activeDetailKey,
              title: legacy.activeDetailKey,
            });
      return setSecondaryPanelTabsInState({
        state,
        tabs: [...state.secondary.tabs, ...legacyTabs],
        activeTabId: activeTab?.id ?? state.secondary.activeTabId,
        isOpen: activeTab !== null || state.secondary.isOpen,
      });
    });
  }, [updatePanelState]);

  useEffect(() => {
    if (detailKey === undefined) return;
    openPluginDetail({ detailKey, title: detailKey });
  }, [detailKey, openPluginDetail]);

  const selectPlugin = useCallback(
    (nextDetailKey: string) => {
      openPluginDetail({ detailKey: nextDetailKey, title: nextDetailKey });
      const params = new URLSearchParams(location.search);
      params.delete("configure");
      void navigate(pluginDetailLocation(nextDetailKey, params.toString()));
    },
    [location.search, navigate, openPluginDetail],
  );
  const openPlugin = useCallback(
    (nextDetailKey: string, trigger: HTMLButtonElement) => {
      focusReturnRef.current = trigger;
      selectPlugin(nextDetailKey);
    },
    [selectPlugin],
  );
  const restoreFocus = useCallback(() => {
    const target = focusReturnRef.current;
    window.requestAnimationFrame(() => {
      if (target?.isConnected) target.focus({ preventScroll: true });
    });
  }, []);
  const closePanel = useCallback(() => {
    setIsPluginDetailFullPage(false);
    updatePanelState((state) => ({
      ...state,
      secondary: { ...state.secondary, isOpen: false },
    }));
    const params = new URLSearchParams(withoutPluginListing(location.search));
    params.delete("configure");
    void navigate({
      pathname: getPluginsRoutePath(),
      search: params.toString(),
    });
    restoreFocus();
  }, [location.search, navigate, restoreFocus, updatePanelState]);
  const closeTab = useCallback(
    (closedDetailKey: string) => {
      const openDetailTabs = () =>
        getPanelState().secondary.tabs.filter(
          (tab): tab is PluginDetailFixedPanelTab =>
            tab.kind === "plugin-detail",
        );
      const before = openDetailTabs();
      const closedIndex = before.findIndex(
        (tab) => tab.detailKey === closedDetailKey,
      );
      const closedTab = before[closedIndex];
      if (closedTab === undefined) return;
      closePanelTab(closedTab.id);
      if (activePluginId !== closedDetailKey) return;
      const remaining = openDetailTabs();
      const next =
        remaining[Math.min(closedIndex, remaining.length - 1)] ?? null;
      if (next !== null) selectPlugin(next.detailKey);
      else closePanel();
    },
    [activePluginId, closePanel, closePanelTab, getPanelState, selectPlugin],
  );
  const closeActiveTab = useCallback(() => {
    if (!isPanelOpen || activePluginId === null) return false;
    closeTab(activePluginId);
    return true;
  }, [activePluginId, closeTab, isPanelOpen]);
  useAppCommandHandler("panel.close", closeActiveTab);
  useEffect(() => {
    return getBbDesktopInfo()?.onCloseWindowRequest?.(closeActiveTab);
  }, [closeActiveTab]);
  const presentPanelTab = usePanelTabPresenter({
    tabs: detailTabs,
    terminalsById: NO_TERMINALS,
    pluginActions: [],
    workspaceTags: NO_WORKSPACE_TAGS,
    onPluginDetailTitleResolved: renamePluginDetailTab,
  });
  const panelTabs = useMemo<readonly SecondaryPanelRenderableTab[]>(
    () =>
      detailTabs.map((tab) => ({
        ...presentPanelTab(tab),
        tab,
        renderContent: () => (
          <PluginDetailTabContent detailKey={tab.detailKey} />
        ),
        onSelect: () => selectPlugin(tab.detailKey),
        onClose: () => closeTab(tab.detailKey),
      })),
    [closeTab, detailTabs, presentPanelTab, selectPlugin],
  );
  const activeTab =
    detailTabs.find((tab) => tab.detailKey === activePluginId) ?? null;
  const paneContext = useOptionalPaneContext();
  const panelController = useAppPanelController({
    activeTabId: isPanelOpen ? (activeTab?.id ?? null) : null,
    close: closePanel,
    destinations: NO_PANEL_DESTINATIONS,
  });
  const navigationCapabilities = useMemo(
    () => ({ panel: panelController }),
    [panelController],
  );
  const mainContent = (
    <div className="min-h-0 flex-1 overflow-hidden">
      <Suspense fallback={<ResourceBodyFallback />}>
        <PluginsToolView onOpenPlugin={openPlugin} />
      </Suspense>
    </div>
  );
  const renderPanel = useCallback(
    ({
      presentation,
      isMainCollapsed,
      onToggleMainCollapse,
      resizablePanelId,
    }: SecondaryPanelRenderArgs) => (
      <LazyThreadSecondaryPanel
        activeTab={activeTab}
        tabs={panelTabs}
        fixedTabs={[]}
        onTabReorder={reorderTab}
        isOpen={isPanelOpen}
        showConversationCollapseControl
        showNewTabButton={false}
        onPanelFocus={() => undefined}
        onCollapse={closePanel}
        onClose={closePanel}
        onOpenNewTab={() => undefined}
        isConversationCollapsed={isMainCollapsed}
        onToggleConversationCollapse={onToggleMainCollapse}
        renderAsDrawer={presentation === "drawer"}
        resizablePanelId={resizablePanelId}
        drawerFallback={<ResourceBodyFallback />}
        threadInfo={null}
      />
    ),
    [activeTab, closePanel, isPanelOpen, panelTabs, reorderTab],
  );

  return (
    <AppNavigationSurfaceProvider
      capabilities={navigationCapabilities}
      isFocused={paneContext?.isFocused ?? true}
    >
      <AppPanelTabsPublisher
        publish={panelController.publishTabs}
        activeTabId={activeTab?.id ?? null}
        actionContext={BROWSE_TAB_CONTEXT}
        fixedTabs={NO_FIXED_TABS}
        isOpen={isPanelOpen}
        tabs={panelTabs}
      />
      <div className="-mx-4 -mb-4 -mt-4 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:-mx-5 md:-mb-5 md:-mt-5">
        <SecondaryPanelLayout
          open={isPanelOpen}
          onToggle={isPanelOpen ? closePanel : () => undefined}
          onClose={closePanel}
          panelGroupKey="extensions-plugin-details"
          resetKey="extensions-plugin-details"
          contentKey={activePluginId ?? "extensions-plugins"}
          drawerLabel="Plugin details"
          drawerFallback={<ResourceBodyFallback />}
          mainPanelId="extensions-main-panel"
          main={mainContent}
          collapse={{
            active: isPluginDetailFullPage,
            onToggle: () => setIsPluginDetailFullPage((current) => !current),
          }}
          renderPanel={renderPanel}
          composerHost={null}
          widthPercentAtom={secondaryPanelWidthPercentAtom}
        />
      </div>
    </AppNavigationSurfaceProvider>
  );
}
