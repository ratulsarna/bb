import { lazy, Suspense, type ReactNode } from "react";
import { matchPath, Navigate, useLocation } from "react-router-dom";
import "@bb/shared-ui/icon-extended";
import { defaultAppSettings } from "@bb/domain";
import { PageShell } from "@/components/ui/page-shell.js";
import { useSettingsNavState } from "@/components/settings/settings-nav";
import {
  SettingsPage,
  settingsPageOwnsHeader,
} from "@/components/settings/SettingsPage";
import { useRevealSettingsSearchTarget } from "@/components/settings/useRevealSettingsSearchTarget";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  SETTINGS_PLUGIN_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { LazyPluginDetailPaneView } from "@/views/ToolsViewSplits";

const LazyGeneralSettingsTab = lazy(() =>
  import("@/components/settings/GeneralSettingsTab").then((module) => ({
    default: module.GeneralSettingsTab,
  })),
);
const LazyAppearanceSettingsTab = lazy(() =>
  import("@/components/settings/AppearanceSettingsTab").then((module) => ({
    default: module.AppearanceSettingsTab,
  })),
);
const LazyFilesSettingsTab = lazy(() =>
  import("@/components/settings/FilesSettingsTab").then((module) => ({
    default: module.FilesSettingsTab,
  })),
);
const LazyExperimentsSettingsTab = lazy(() =>
  import("@/components/settings/ExperimentsSettingsTab").then((module) => ({
    default: module.ExperimentsSettingsTab,
  })),
);
const LazyProvidersSettingsSection = lazy(() =>
  import("@/components/settings/ProvidersSettingsSection").then((module) => ({
    default: module.ProvidersSettingsSection,
  })),
);
const LazyAiServicesSettingsSection = lazy(() =>
  import("@/components/settings/AiServicesSettingsSection").then((module) => ({
    default: module.AiServicesSettingsSection,
  })),
);
const LazyKeyboardSettingsSection = lazy(() =>
  import("@/components/settings/KeyboardSettingsSection").then((module) => ({
    default: module.KeyboardSettingsSection,
  })),
);
const LazyBrowserSettingsSection = lazy(() =>
  import("@/components/settings/BrowserSettingsSection").then((module) => ({
    default: module.BrowserSettingsSection,
  })),
);
const LazyProjectsSettingsSection = lazy(() =>
  import("@/components/settings/ProjectsSettingsSection").then((module) => ({
    default: module.ProjectsSettingsSection,
  })),
);
const LazyMachinesSettingsTab = lazy(async () => {
  const [{ MachinesSettingsSection }, { MachineAccessSettings }] =
    await Promise.all([
      import("@/components/settings/MachinesSettingsSection"),
      import("@/components/settings/MachineAccessSettings"),
    ]);
  return {
    default: function MachinesSettingsTab() {
      return (
        <MachinesSettingsSection>
          <MachineAccessSettings />
        </MachinesSettingsSection>
      );
    },
  };
});
const LazyMachineEnvironmentSettings = lazy(() =>
  import("@/components/settings/MachineEnvironmentSettings").then((module) => ({
    default: module.MachineEnvironmentSettings,
  })),
);
const LazyUpdatesSettingsSection = lazy(() =>
  import("@/components/settings/UpdatesSettingsSection").then((module) => ({
    default: module.UpdatesSettingsSection,
  })),
);
const LazyMobileAppSection = lazy(() =>
  import("@/components/settings/MobileAppSection").then((module) => ({
    default: module.MobileAppSection,
  })),
);
const LazyDevicesSettingsSection = lazy(() =>
  import("@/components/settings/DevicesSettingsSection").then((module) => ({
    default: module.DevicesSettingsSection,
  })),
);
const LazyMarketplacesSettingsSection = lazy(() =>
  import("@/components/settings/MarketplacesSettingsSection").then(
    (module) => ({
      default: module.MarketplacesSettingsSection,
    }),
  ),
);
const LazyCommunitySettingsSection = lazy(() =>
  import("@/components/settings/CommunitySettingsSection").then((module) => ({
    default: module.CommunitySettingsSection,
  })),
);
const LazyArchivedThreadsSettingsSection = lazy(() =>
  import("@/components/settings/ArchivedThreadsSettingsSection").then(
    (module) => ({
      default: module.ArchivedThreadsSettingsSection,
    }),
  ),
);
const LazyPluginsOverview = lazy(() =>
  import("@/components/plugin/PluginsOverview").then((module) => ({
    default: module.PluginsOverview,
  })),
);
const LazyPluginSettingsPage = lazy(() =>
  import("@/components/plugin/PluginSettings").then((module) => ({
    default: module.PluginSettingsPage,
  })),
);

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
    content = <LazyPluginSettingsPage pluginId={activePluginId} />;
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
    content = <LazyGeneralSettingsTab />;
  }

  return (
    <PageShell contentClassName="pt-4 md:pt-5">
      <div className="mx-auto w-full max-w-3xl pb-10">
        {activeSection === null || settingsPageOwnsHeader(activeSection) ? (
          <Suspense fallback={null}>{content}</Suspense>
        ) : (
          <SettingsPage section={activeSection}>
            <Suspense fallback={null}>{content}</Suspense>
          </SettingsPage>
        )}
      </div>
    </PageShell>
  );
}
