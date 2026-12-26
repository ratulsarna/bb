import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { matchPath, Navigate, useLocation } from "react-router-dom";
import "@bb/shared-ui/icon-extended";
import { defaultAppSettings } from "@bb/domain";
import { PluginSettingsPage } from "@/components/plugin/PluginSettings";
import { GeneralSettingsTab } from "@/components/settings/GeneralSettingsTab";
import { PageShell } from "@/components/ui/page-shell.js";
import {
  resolveSettingsRoute,
  useSettingsNavState,
} from "@/components/settings/settings-nav";
import type { SettingsSectionId } from "@/components/settings/settings-sections";
import {
  SettingsPage,
  settingsPageOwnsHeader,
} from "@/components/settings/SettingsPage";
import { useRevealSettingsSearchTarget } from "@/components/settings/useRevealSettingsSearchTarget";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { pluginListQueryOptions } from "@/hooks/queries/plugin-settings-queries";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { appQueryClient } from "@/lib/app-query-client";
import {
  SETTINGS_PLUGIN_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { trackCriticalLoad } from "@/lib/split-prefetch";
import { LazyPluginDetailPaneView } from "@/views/ToolsViewSplits";

function createSettingsLoader<P extends object = Record<string, never>>(
  load: () => Promise<ComponentType<P>>,
) {
  let pending: Promise<{ default: ComponentType<P> }> | null = null;
  const loadOnce = () => {
    pending ??= trackCriticalLoad(
      load().then((component) => ({ default: component })),
    ).catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
  return {
    preload: () => {
      void loadOnce().catch(() => undefined);
    },
    Component: lazy(loadOnce),
  };
}

const appearanceSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/AppearanceSettingsTab").then(
    (module) => module.AppearanceSettingsTab,
  ),
);
const filesSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/FilesSettingsTab").then(
    (module) => module.FilesSettingsTab,
  ),
);
const experimentsSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/ExperimentsSettingsTab").then(
    (module) => module.ExperimentsSettingsTab,
  ),
);
const providersSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/ProvidersSettingsSection").then(
    (module) => module.ProvidersSettingsSection,
  ),
);
const aiServicesSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/AiServicesSettingsSection").then(
    (module) => module.AiServicesSettingsSection,
  ),
);
const keyboardSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/KeyboardSettingsSection").then(
    (module) => module.KeyboardSettingsSection,
  ),
);
const browserSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/BrowserSettingsSection").then(
    (module) => module.BrowserSettingsSection,
  ),
);
const projectsSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/ProjectsSettingsSection").then(
    (module) => module.ProjectsSettingsSection,
  ),
);
const machinesSettingsLoader = createSettingsLoader(async () => {
  const [{ MachinesSettingsSection }, { MachineAccessSettings }] =
    await Promise.all([
      import("@/components/settings/MachinesSettingsSection"),
      import("@/components/settings/MachineAccessSettings"),
    ]);
  return function MachinesSettingsTab() {
    return (
      <MachinesSettingsSection>
        <MachineAccessSettings />
      </MachinesSettingsSection>
    );
  };
});
const machineEnvironmentSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/MachineEnvironmentSettings").then(
    (module) => module.MachineEnvironmentSettings,
  ),
);
const updatesSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/UpdatesSettingsSection").then(
    (module) => module.UpdatesSettingsSection,
  ),
);
const mobileAppSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/MobileAppSection").then(
    (module) => module.MobileAppSection,
  ),
);
const devicesSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/DevicesSettingsSection").then(
    (module) => module.DevicesSettingsSection,
  ),
);
const marketplacesSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/MarketplacesSettingsSection").then(
    (module) => module.MarketplacesSettingsSection,
  ),
);
const communitySettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/CommunitySettingsSection").then(
    (module) => module.CommunitySettingsSection,
  ),
);
const archivedThreadsSettingsLoader = createSettingsLoader(() =>
  import("@/components/settings/ArchivedThreadsSettingsSection").then(
    (module) => module.ArchivedThreadsSettingsSection,
  ),
);
const pluginsOverviewLoader = createSettingsLoader<{
  mode?: "installed" | "browse";
}>(() =>
  import("@/components/plugin/PluginsOverview").then(
    (module) => module.PluginsOverview,
  ),
);

const LazyAppearanceSettingsTab = appearanceSettingsLoader.Component;
const LazyFilesSettingsTab = filesSettingsLoader.Component;
const LazyExperimentsSettingsTab = experimentsSettingsLoader.Component;
const LazyProvidersSettingsSection = providersSettingsLoader.Component;
const LazyAiServicesSettingsSection = aiServicesSettingsLoader.Component;
const LazyKeyboardSettingsSection = keyboardSettingsLoader.Component;
const LazyBrowserSettingsSection = browserSettingsLoader.Component;
const LazyProjectsSettingsSection = projectsSettingsLoader.Component;
const LazyMachinesSettingsTab = machinesSettingsLoader.Component;
const LazyMachineEnvironmentSettings =
  machineEnvironmentSettingsLoader.Component;
const LazyUpdatesSettingsSection = updatesSettingsLoader.Component;
const LazyMobileAppSection = mobileAppSettingsLoader.Component;
const LazyDevicesSettingsSection = devicesSettingsLoader.Component;
const LazyMarketplacesSettingsSection = marketplacesSettingsLoader.Component;
const LazyCommunitySettingsSection = communitySettingsLoader.Component;
const LazyArchivedThreadsSettingsSection =
  archivedThreadsSettingsLoader.Component;
const LazyPluginsOverview = pluginsOverviewLoader.Component;

const SECTION_LOADERS: Partial<Record<SettingsSectionId, () => void>> = {
  appearance: appearanceSettingsLoader.preload,
  files: filesSettingsLoader.preload,
  experiments: experimentsSettingsLoader.preload,
  providers: providersSettingsLoader.preload,
  "ai-services": aiServicesSettingsLoader.preload,
  keyboard: keyboardSettingsLoader.preload,
  browser: browserSettingsLoader.preload,
  projects: projectsSettingsLoader.preload,
  machines: machinesSettingsLoader.preload,
  "environment-variables": machineEnvironmentSettingsLoader.preload,
  updates: updatesSettingsLoader.preload,
  mobile: mobileAppSettingsLoader.preload,
  devices: devicesSettingsLoader.preload,
  marketplaces: marketplacesSettingsLoader.preload,
  community: communitySettingsLoader.preload,
  archived: archivedThreadsSettingsLoader.preload,
};

function preloadInitialSettingsRoute(): void {
  if (typeof window === "undefined") return;
  const { pathname, search } = window.location;
  if (!pathname.startsWith(SETTINGS_ROUTE_PATH)) return;
  const { activePluginId, activeSection, hasUnknownSection } =
    resolveSettingsRoute({ pathname, search });
  if (hasUnknownSection) return;
  if (activeSection === "plugins") {
    void trackCriticalLoad(
      appQueryClient.prefetchQuery(pluginListQueryOptions({ enabled: true })),
    );
    const pluginId = matchPath(SETTINGS_PLUGIN_ROUTE_PATH, pathname)?.params
      .pluginId;
    if (pluginId) {
      void trackCriticalLoad(LazyPluginDetailPaneView.preload());
    } else {
      pluginsOverviewLoader.preload();
    }
    return;
  }
  if (activePluginId !== null) {
    void trackCriticalLoad(
      appQueryClient.prefetchQuery(pluginListQueryOptions({ enabled: true })),
    );
    return;
  }
  if (activeSection !== null) {
    SECTION_LOADERS[activeSection]?.();
  }
}

preloadInitialSettingsRoute();

export function SettingsView() {
  const systemConfigQuery = useSystemConfig();
  const generalSettings =
    systemConfigQuery.data?.generalSettings ?? defaultAppSettings;
  const updateGeneralSettingsMutation = useUpdateGeneralSettings();
  const location = useLocation();
  const { activePluginId, activeSection, hasUnknownSection } =
    useSettingsNavState();
  useRevealSettingsSearchTarget();
  if (hasUnknownSection) {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }
  if (
    activeSection === "devices" &&
    systemConfigQuery.data?.experiments.serverRoutes === false
  ) {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }

  if (activeSection === "plugins") {
    const pluginId = matchPath(SETTINGS_PLUGIN_ROUTE_PATH, location.pathname)
      ?.params.pluginId;
    return (
      <div className="-mx-4 -mt-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-mx-5 md:-mt-5">
        {pluginId ? (
          <LazyPluginDetailPaneView pluginId={pluginId} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col pt-4 md:pt-5">
            <Suspense fallback={null}>
              <LazyPluginsOverview mode="installed" />
            </Suspense>
          </div>
        )}
      </div>
    );
  }

  let content: ReactNode = null;
  if (activePluginId !== null) {
    content = <PluginSettingsPage pluginId={activePluginId} />;
  } else if (activeSection === "providers") {
    content = (
      <LazyProvidersSettingsSection
        disabled={systemConfigQuery.data === undefined}
        generalSettings={generalSettings}
        onGeneralSettingsChange={(next) =>
          updateGeneralSettingsMutation.mutateAsync(next).catch(() => undefined)
        }
      />
    );
  } else if (activeSection === "ai-services") {
    content = <LazyAiServicesSettingsSection />;
  } else if (activeSection === "appearance") {
    content = <LazyAppearanceSettingsTab />;
  } else if (activeSection === "keyboard") {
    content = <LazyKeyboardSettingsSection />;
  } else if (activeSection === "browser") {
    content = <LazyBrowserSettingsSection />;
  } else if (activeSection === "files") {
    content = <LazyFilesSettingsTab />;
  } else if (activeSection === "projects") {
    content = <LazyProjectsSettingsSection />;
  } else if (activeSection === "machines") {
    content = <LazyMachinesSettingsTab />;
  } else if (activeSection === "environment-variables") {
    content = <LazyMachineEnvironmentSettings />;
  } else if (activeSection === "updates") {
    content = <LazyUpdatesSettingsSection />;
  } else if (activeSection === "mobile") {
    content = <LazyMobileAppSection />;
  } else if (activeSection === "devices") {
    content = <LazyDevicesSettingsSection />;
  } else if (activeSection === "experiments") {
    content = <LazyExperimentsSettingsTab />;
  } else if (activeSection === "marketplaces") {
    content = <LazyMarketplacesSettingsSection />;
  } else if (activeSection === "community") {
    content = (
      <LazyCommunitySettingsSection
        setupGuideDisabled={systemConfigQuery.data === undefined}
        onReplaySetupGuide={() =>
          updateGeneralSettingsMutation.mutate({
            ...generalSettings,
            onboardingCompletedAt: null,
          })
        }
      />
    );
  } else if (activeSection === "archived") {
    content = <LazyArchivedThreadsSettingsSection />;
  } else {
    content = <GeneralSettingsTab />;
  }

  const body =
    activePluginId !== null || activeSection === "general" ? (
      content
    ) : (
      <Suspense fallback={null}>{content}</Suspense>
    );

  return (
    <PageShell contentClassName="pt-4 md:pt-5">
      <div className="mx-auto w-full max-w-3xl pb-10">
        {activeSection === null || settingsPageOwnsHeader(activeSection) ? (
          body
        ) : (
          <SettingsPage section={activeSection}>{body}</SettingsPage>
        )}
      </div>
    </PageShell>
  );
}
