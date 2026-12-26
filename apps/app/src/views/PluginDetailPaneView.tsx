import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import "@bb/shared-ui/icon-extended";
import { useMutation } from "@tanstack/react-query";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb/shared-ui/confirm-delete-dialog";
import { ResourceListState } from "@bb/shared-ui/resource-list";
import { PluginDetailLoading } from "@/components/plugin/PluginDetailLoading";
import { resolvePluginDetailKey } from "@/components/plugin/management/installed-plugin-catalog";
import {
  parsePluginDetailKey,
  pluginDetailKeyFromRoute,
  pluginDetailLocation,
} from "@/components/plugin/plugin-detail-key";
import { pluginToast } from "@/components/plugin/PluginNotificationDescription";
import { useSetPluginEnabled } from "@/components/plugin/useSetPluginEnabled";
import { getSettingsTargetPath } from "@/components/settings/settings-sections";
import {
  CatalogPluginDetail,
  CatalogPluginDetailBanner,
  PluginDetail,
  PluginDetailBanners,
  pluginIsLocalSource,
  pluginRemovalDescription,
  pluginRemovalLabel,
} from "@/components/tools/PluginDetail";
import { ResourceScrollPage } from "@/components/tools/ResourceScrollPage";
import { getInstalledPluginsCollectionRoutePath } from "@/components/tools/tools-navigation";
import { appToast } from "@/components/ui/app-toast";
import {
  usePluginCatalogSearch,
  type PluginCatalogSearchEntry,
} from "@/hooks/queries/plugin-catalog-queries";
import { removePlugin } from "@/hooks/queries/plugin-management-queries";
import {
  usePluginList,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import { useLocalOpenTargets } from "@/hooks/useLocalOpenTargets";
import { useOpenNewThread } from "@/hooks/useOpenNewThread";
import { initialPromptSeedFromComposer } from "@/lib/initial-prompt-seed";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import { buildPluginEditThreadPrompt } from "@/lib/resource-edit-prompt";
import { getPluginDetailRoutePath } from "@/lib/route-paths";

const LazyPluginSettingsPage = lazy(() =>
  import("@/components/plugin/PluginSettings").then((module) => ({
    default: module.PluginSettingsPage,
  })),
);

const LazyAddPluginDialog = lazy(() =>
  import("@/components/plugin/management/AddPluginDialog").then((module) => ({
    default: module.AddPluginDialog,
  })),
);

function PluginDetailToolView({ detailKey }: { detailKey: string }) {
  const navigate = useNavigate();
  const openNewThread = useOpenNewThread();
  const location = useLocation();
  const { pluginId: detailPluginId } = parsePluginDetailKey(detailKey);
  const routeOwnsDetail =
    pluginDetailKeyFromRoute(detailPluginId, location.search) === detailKey &&
    (location.pathname ===
      getPluginDetailRoutePath({ pluginId: detailPluginId }) ||
      location.pathname ===
        getSettingsTargetPath({ pluginId: detailPluginId }));
  const [locallyConfiguredDetailKey, setLocallyConfiguredDetailKey] = useState<
    string | null
  >(null);
  const configurationOpen = routeOwnsDetail
    ? new URLSearchParams(location.search).get("configure") === detailKey
    : locallyConfiguredDetailKey === detailKey;
  const setConfigurationOpen = (open: boolean) => {
    if (!routeOwnsDetail) {
      setLocallyConfiguredDetailKey(open ? detailKey : null);
      return;
    }
    const params = new URLSearchParams(location.search);
    if (open) params.set("configure", detailKey);
    else params.delete("configure");
    void navigate({ pathname: location.pathname, search: params.toString() });
  };
  const configurationParams = new URLSearchParams(location.search);
  configurationParams.set("configure", detailKey);
  const configurationPath = routeOwnsDetail
    ? `${location.pathname}?${configurationParams.toString()}`
    : undefined;
  useEffect(() => {
    if (!routeOwnsDetail || location.hash !== "#configuration") return;
    const params = new URLSearchParams(location.search);
    params.set("configure", detailKey);
    void navigate(
      { pathname: location.pathname, search: params.toString() },
      { replace: true },
    );
  }, [
    location.hash,
    location.pathname,
    location.search,
    navigate,
    detailKey,
    routeOwnsDetail,
  ]);
  const [deleteTarget, setDeleteTarget] = useState<PluginListItem | null>(null);
  const [installTarget, setInstallTarget] =
    useState<PluginCatalogSearchEntry | null>(null);
  const listQuery = usePluginList({ enabled: true });
  const catalogQuery = usePluginCatalogSearch("", { enabled: true });
  const plugins = useMemo(
    () => listQuery.data?.plugins ?? [],
    [listQuery.data],
  );
  const {
    canOpenPreferredDirectoryTarget,
    openPathInPreferredDirectoryTarget,
  } = useLocalOpenTargets({
    enabled: plugins.some(
      (plugin) => pluginIsLocalSource(plugin) && plugin.rootDir !== null,
    ),
  });
  const setEnabled = useSetPluginEnabled();
  const pluginToggle = useMutation({
    meta: { showErrorToast: false },
    mutationFn: async (plugin: PluginListItem) => {
      const action = plugin.enabled ? "disable" : "enable";
      try {
        await setEnabled(plugin.id, !plugin.enabled);
      } catch {
        throw new Error(`Failed to ${action} plugin`);
      }
    },
    onSuccess: () => listQuery.refetch(),
    onError: (error) => {
      appToast.error(error instanceof Error ? error.message : String(error));
    },
  });
  const pluginDelete = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (plugin: PluginListItem) => removePlugin(fetch, plugin.id),
    onSuccess: (_data, deletedPlugin) => {
      const isLocal = pluginIsLocalSource(deletedPlugin);
      pluginToast.success(
        isLocal ? "Plugin removed from bb" : "Plugin uninstalled",
        deletedPlugin,
        "catalog",
      );
      setDeleteTarget(null);
      void navigate(getInstalledPluginsCollectionRoutePath());
      return listQuery.refetch();
    },
    onError: (error, plugin) => {
      const isLocal = pluginIsLocalSource(plugin);
      pluginToast.error(
        isLocal ? "Plugin removal failed" : "Plugin uninstall failed",
        plugin,
        "installed",
        pluginAdminErrorMessage(error),
      );
    },
  });
  const isLoading = listQuery.isFetching && listQuery.data === undefined;
  const { plugin: selectedPlugin, entry: selectedCatalogEntry } =
    resolvePluginDetailKey(
      detailKey,
      plugins,
      catalogQuery.data?.entries ?? [],
      { allowSourceFallback: false },
    );
  const pendingPluginId =
    pluginToggle.isPending && pluginToggle.variables
      ? pluginToggle.variables.id
      : pluginDelete.isPending && pluginDelete.variables
        ? pluginDelete.variables.id
        : null;
  const handleEditPlugin = useCallback(
    (plugin: PluginListItem) => {
      openNewThread({
        focusPrompt: true,
        initialPrompt: initialPromptSeedFromComposer(
          buildPluginEditThreadPrompt({
            name: plugin.name ?? plugin.id,
            path: plugin.rootDir,
          }),
          null,
        ),
        replaceInitialPrompt: true,
      });
    },
    [openNewThread],
  );
  const handleOpenPluginSource = useCallback(
    (plugin: PluginListItem) => {
      if (!canOpenPreferredDirectoryTarget) return;
      void openPathInPreferredDirectoryTarget({
        path: plugin.rootDir,
        lineNumber: null,
      });
    },
    [canOpenPreferredDirectoryTarget, openPathInPreferredDirectoryTarget],
  );
  const handleOpenCatalogPlugin = useCallback(
    (nextDetailKey: string) => {
      void navigate(pluginDetailLocation(nextDetailKey, location.search));
    },
    [location.search, navigate],
  );

  let detailContent: ReactNode;
  if (listQuery.isError) {
    detailContent = (
      <ResourceListState
        state="error"
        message="Couldn't load plugin."
        layout="detail"
        maxWidthClassName="max-w-5xl"
        onRetry={() => void listQuery.refetch()}
      />
    );
  } else if (isLoading) {
    detailContent = <PluginDetailLoading />;
  } else if (selectedPlugin !== null && configurationOpen) {
    detailContent = (
      <Suspense fallback={<PluginDetailLoading />}>
        <LazyPluginSettingsPage
          pluginId={selectedPlugin.id}
          onBackToDetails={() => setConfigurationOpen(false)}
        />
      </Suspense>
    );
  } else if (selectedPlugin !== null) {
    detailContent = (
      <PluginDetail
        isLoading={false}
        plugin={selectedPlugin}
        pending={pendingPluginId === selectedPlugin.id}
        openSourceDisabled={!canOpenPreferredDirectoryTarget}
        onToggle={(target) => pluginToggle.mutate(target)}
        onEdit={handleEditPlugin}
        onOpenSource={handleOpenPluginSource}
        onDelete={setDeleteTarget}
        onConfigure={() => setConfigurationOpen(true)}
        configurationPath={configurationPath}
        catalogEntry={selectedCatalogEntry ?? undefined}
        catalogEntries={catalogQuery.data?.entries ?? []}
        onOpenPlugin={handleOpenCatalogPlugin}
      />
    );
  } else if (selectedCatalogEntry !== null && !selectedCatalogEntry.installed) {
    detailContent = (
      <CatalogPluginDetail
        entry={selectedCatalogEntry}
        onInstall={setInstallTarget}
        catalogEntries={catalogQuery.data?.entries ?? []}
        onOpenPlugin={handleOpenCatalogPlugin}
      />
    );
  } else if (catalogQuery.isError) {
    detailContent = (
      <ResourceListState
        state="error"
        message="Couldn't load plugin."
        layout="detail"
        maxWidthClassName="max-w-5xl"
        onRetry={() => void catalogQuery.refetch()}
      />
    );
  } else if (catalogQuery.isFetching && catalogQuery.data === undefined) {
    detailContent = <PluginDetailLoading />;
  } else if (selectedCatalogEntry?.installed) {
    detailContent = (
      <ResourceListState
        state="error"
        message="Couldn't load the installed plugin."
        layout="detail"
        maxWidthClassName="max-w-5xl"
        onRetry={() => void listQuery.refetch()}
      />
    );
  } else {
    detailContent = (
      <ResourceListState
        state="empty"
        message="Plugin not found."
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {selectedPlugin !== null ? (
        <PluginDetailBanners
          plugin={selectedPlugin}
          configurationPath={configurationPath}
          catalogEntry={selectedCatalogEntry}
          catalogEntries={catalogQuery.data?.entries ?? []}
          onOpenPlugin={handleOpenCatalogPlugin}
        />
      ) : selectedCatalogEntry !== null && !selectedCatalogEntry.installed ? (
        <CatalogPluginDetailBanner
          entry={selectedCatalogEntry}
          onOpenPlugin={handleOpenCatalogPlugin}
        />
      ) : null}
      <div className="min-h-0 flex-1">
        <ResourceScrollPage>
          {detailContent}
          <ConfirmDeleteDialog
            open={deleteTarget !== null}
            onOpenChange={(open) => {
              if (!open && !pluginDelete.isPending) setDeleteTarget(null);
            }}
          >
            {deleteTarget ? (
              <ConfirmDeleteDialogContent
                title={
                  pluginIsLocalSource(deleteTarget)
                    ? "Remove plugin from bb?"
                    : "Uninstall plugin?"
                }
                description={pluginRemovalDescription(deleteTarget)}
                confirmLabel={pluginRemovalLabel(deleteTarget)}
                pending={pluginDelete.isPending}
                onConfirm={() => pluginDelete.mutate(deleteTarget)}
                onCancel={() => setDeleteTarget(null)}
              />
            ) : null}
          </ConfirmDeleteDialog>
          {installTarget !== null ? (
            <Suspense fallback={null}>
              <LazyAddPluginDialog
                open
                initial={installTarget}
                onOpenChange={(open) => {
                  if (!open) setInstallTarget(null);
                }}
              />
            </Suspense>
          ) : null}
        </ResourceScrollPage>
      </div>
    </div>
  );
}

export function PluginDetailPaneView({ pluginId }: { pluginId: string }) {
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-hidden">
        <Suspense fallback={<PluginDetailLoading />}>
          <PluginDetailToolView detailKey={pluginId} />
        </Suspense>
      </div>
    </div>
  );
}
