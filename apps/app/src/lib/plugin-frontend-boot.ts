import * as react from "react";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";
import * as jsxDevRuntime from "react/jsx-dev-runtime";
import * as radixContextMenu from "@radix-ui/react-context-menu";
import * as radixDropdownMenu from "@radix-ui/react-dropdown-menu";
import * as radixPopover from "@radix-ui/react-popover";
import * as radixTooltip from "@radix-ui/react-tooltip";
import * as clsx from "clsx";
import * as tailwindMerge from "tailwind-merge";
import * as classVarianceAuthority from "class-variance-authority";
import * as sharedUiIcon from "@bb/shared-ui/icon";
import { Icon } from "@bb/shared-ui/icon";
import { setPluginAssetIcons } from "@bb/shared-ui/icon-registry";
import { isCancelledError, type QueryClient } from "@tanstack/react-query";
import {
  experimental_PluginRpcCallError,
  experimental_THREAD_ACTION_GROUPS,
  experimental_MESSAGE_ACTION_GROUPS,
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
  experimental_threadDisplayTitle,
  experimental_machineIconName,
  experimental_matchFileName,
  type PluginEnvironmentProvider,
  type PluginEnvironmentProvidersState,
  type PluginRpcClient,
  type PluginRpcContract,
  type PluginSdkApp,
} from "@get-bb/plugin-sdk";
import { experimental_resolveThreadStatus } from "@get-bb/plugin-sdk/internal/thread-status";
import { pluginShellSummaryQueryOptions } from "@/hooks/queries/plugin-shell-summary-queries";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import { isPluginAccessDenied } from "@/lib/plugin-shell-access";
import { toast as pluginToast } from "@/lib/plugin-sonner";
import { isOfficialPlugin } from "@/lib/official-plugins";
import { appQueryClient } from "./app-query-client";
import { setServerPluginsStarting } from "./plugin-frontend-boot-state";
import { applyPluginCss, prefetchPluginCss } from "./plugin-css";
import { expectedSurfaceProviderIds } from "./plugin-surface-providers";
import { prefetchPluginModule } from "./plugin-module-preload";
import {
  collectPluginAppRegistrations,
  definePluginApp,
  isPluginAppDefinition,
} from "./plugin-app-definition";
import { setPluginLogoUrls, type PluginLogoUrls } from "./plugin-logos";
import {
  hasLazyRuntimeGroup,
  pluginRuntimeGroupsFor,
  warmPluginRuntimeGroups,
} from "./plugin-runtime-groups";
import { queueSplitPreload } from "./split-prefetch";
import { lazyComponent } from "./lazy-component";
import { useBbContext } from "./plugin-bb-context";
import { useBbNavigate, useSdk } from "./plugin-navigation-hooks";
import { useProviders } from "./provider-directory-state";
import { useThreadRequests } from "./thread-requests";
import {
  useSidebarThreadActions,
  useSidebarThreadDraft,
  useSidebarThreadDraftIds,
  useSidebarThreadRowStatus,
  useSidebarThreadRowStatuses,
  useSidebarThreadShortcut,
  useSidebarThreads,
} from "./plugin-sidebar-hooks";
import { useSidebarSplitLayout } from "./plugin-split-layout";
import { useSidebarThreadSplit } from "./plugin-sidebar-split";
import {
  useSidebarNavigation,
  useSidebarNavigationSplit,
} from "./plugin-sidebar-navigation";
import { wsManager } from "./ws";
import { usePluginId } from "@/components/plugin/plugin-context";
import { ProviderIcon } from "@/components/plugin/ProviderIcon";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import { PluginThreadTitle } from "@/components/plugin/PluginThreadTitle";
import { ThreadStatusGlyph } from "@/components/thread/ThreadStatusGlyph";
import { SidebarNavigationIcon } from "@/components/sidebar/SidebarNavigationModel";
import { useThreadActions } from "@/components/thread/ThreadActionsProvider";
import {
  useThreadActionEntries,
  useThreadActionRegistrationInfos,
} from "./thread-actions/thread-action-registry";
import { resetCrashedPluginSlots } from "@/components/plugin/PluginSlotMount";
import {
  beginPluginSlotBatch,
  setBuiltinPluginIds,
  setLoadingPluginFrontends,
  setOfficialMarketplacePluginIds,
  setPluginSlotRegistrations,
  settleLoadingPluginFrontend,
} from "./plugin-slots";

export interface PrebootedPluginFrontendEntry {
  pluginId: string;
  hash: string;
  module: Record<string, unknown>;
}

export interface BootPrioritySidebarPluginsResult {
  adopted: PrebootedPluginFrontendEntry[];
  fetchFailed: boolean;
}

interface BootRuntimeObject {
  __bbBootOnly?: boolean;
  react: unknown;
  reactDom: unknown;
  reactDomClient: unknown;
  jsxRuntime: unknown;
  jsxDevRuntime: unknown;
  pluginSdkApp: unknown;
  radixContextMenu: unknown;
  radixDropdownMenu: unknown;
  radixPopover: unknown;
  radixTooltip: unknown;
  sonner: unknown;
  clsx: unknown;
  tailwindMerge: unknown;
  classVarianceAuthority: unknown;
  sharedUiIcon: unknown;
  loadRuntimeSlot: (slot: string) => Promise<void>;
  [slot: string]: unknown;
}

type BootRuntimeHost = typeof globalThis & {
  __bbPluginRuntime?: BootRuntimeObject;
};

const BOOT_PROVIDED_SLOTS = new Set([
  "react",
  "reactDom",
  "reactDomClient",
  "jsxRuntime",
  "jsxDevRuntime",
  "pluginSdkApp",
  "radixContextMenu",
  "radixDropdownMenu",
  "radixPopover",
  "radixTooltip",
  "sonner",
  "clsx",
  "tailwindMerge",
  "classVarianceAuthority",
  "sharedUiIcon",
]);

const DEFAULT_CSS_READY_TIMEOUT_MS = 15_000;
const PLUGIN_SLOT_BATCH_MAX_HOLD_MS = 150;
const COMPOSER_PLUGIN_ID = "bb--composer";

let hydratedFullSdkApp: Record<string, unknown> | null = null;
const sdkHydrationListeners = new Set<() => void>();
let fullRuntimeRequester: (() => Promise<void>) | null = null;
const lazyForwarders = new Map<string, unknown>();

function subscribeSdkHydration(listener: () => void): () => void {
  sdkHydrationListeners.add(listener);
  return () => {
    sdkHydrationListeners.delete(listener);
  };
}

function getHydratedSdkApp(): Record<string, unknown> | null {
  return hydratedFullSdkApp;
}

export function hydrateBootPluginSdkApp(
  fullSdkApp: Record<string, unknown>,
): void {
  hydratedFullSdkApp = fullSdkApp;
  for (const listener of sdkHydrationListeners) listener();
}

export function resetBootPluginRuntimeStateForTest(): void {
  hydratedFullSdkApp = null;
  fullRuntimeRequester = null;
  lazyForwarders.clear();
  sdkHydrationListeners.clear();
}

function isLikelyComponentMember(name: string): boolean {
  const base = name.startsWith("experimental_")
    ? name.slice("experimental_".length)
    : name;
  return base.length > 0 && base[0] >= "A" && base[0] <= "Z";
}

function requestFullRuntime(): void {
  if (fullRuntimeRequester !== null) {
    void fullRuntimeRequester().catch(() => {});
  }
}

function getLazySdkMemberForwarder(name: string): unknown {
  const existing = lazyForwarders.get(name);
  if (existing !== undefined) return existing;
  if (isLikelyComponentMember(name)) {
    function LazySdkComponent(props: Record<string, unknown>) {
      const fullSdk = react.useSyncExternalStore(
        subscribeSdkHydration,
        getHydratedSdkApp,
        getHydratedSdkApp,
      );
      react.useEffect(() => {
        if (fullSdk === null) requestFullRuntime();
      }, [fullSdk]);
      if (fullSdk === null) return null;
      const Component = fullSdk[name] as react.ComponentType<
        Record<string, unknown>
      >;
      if (Component === undefined) return null;
      return react.createElement(Component, props);
    }
    LazySdkComponent.displayName = `LazySdk(${name})`;
    lazyForwarders.set(name, LazySdkComponent);
    return LazySdkComponent;
  }
  const forwarder = (...args: unknown[]) => {
    if (hydratedFullSdkApp !== null) {
      const target = hydratedFullSdkApp[name];
      if (typeof target === "function") {
        return (target as (...innerArgs: unknown[]) => unknown)(...args);
      }
      return target;
    }
    requestFullRuntime();
    throw new Error(
      `@get-bb/plugin-sdk/app: ${name} needs the full plugin runtime.`,
    );
  };
  lazyForwarders.set(name, forwarder);
  return forwarder;
}

async function callBootPluginRpc(
  pluginId: string,
  method: string,
  input?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  try {
    let serializedInput: string;
    try {
      serializedInput = JSON.stringify(input ?? null);
    } catch (error) {
      throw experimental_PluginRpcCallError.from(error, "invalid_input");
    }
    const response = await fetch(
      `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/${encodeURIComponent(method)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: serializedInput,
        signal,
      },
    );
    const body = (await response.json().catch(() => null)) as {
      ok?: unknown;
      result?: unknown;
      error?: unknown;
    } | null;
    if (!response.ok || body?.ok !== true) {
      const structured =
        typeof body?.error === "object" && body.error !== null
          ? body.error
          : null;
      const message =
        structured !== null &&
        typeof Reflect.get(structured, "message") === "string"
          ? String(Reflect.get(structured, "message"))
          : typeof body?.error === "string"
            ? body.error
            : `rpc "${method}" failed (HTTP ${response.status})`;
      const error = new Error(message);
      Reflect.set(error, "status", response.status);
      if (structured !== null) {
        const code = Reflect.get(structured, "code");
        const issues = Reflect.get(structured, "issues");
        if (typeof code === "string") Reflect.set(error, "code", code);
        if (Array.isArray(issues)) Reflect.set(error, "issues", issues);
      }
      throw experimental_PluginRpcCallError.from(
        error,
        response.ok ? "invalid_response" : "handler_error",
      );
    }
    return body.result;
  } catch (error) {
    throw experimental_PluginRpcCallError.from(error);
  }
}

function useBootRpc<
  Contract extends PluginRpcContract = PluginRpcContract,
>(): PluginRpcClient<Contract> {
  const pluginId = usePluginId();
  const client = react.useMemo(
    () => ({
      call: (method: string, input?: unknown) =>
        callBootPluginRpc(pluginId, method, input),
    }),
    [pluginId],
  );
  return client as PluginRpcClient<Contract>;
}

function useBootRealtime(
  channel: string,
  handler: (payload: unknown) => void,
): void {
  const pluginId = usePluginId();
  const handlerRef = react.useRef(handler);
  react.useEffect(() => {
    handlerRef.current = handler;
  });
  react.useEffect(
    () =>
      wsManager.onPluginSignal((signal) => {
        if (signal.pluginId !== pluginId || signal.channel !== channel) return;
        handlerRef.current(signal.payload);
      }),
    [pluginId, channel],
  );
}

const EMPTY_ENVIRONMENT_PROVIDERS: readonly PluginEnvironmentProvider[] = [];

function useBootEnvironmentProviders(): PluginEnvironmentProvidersState {
  const { providers } = useSystemEnvironmentProviders();
  return react.useMemo<PluginEnvironmentProvidersState>(
    () =>
      providers === undefined
        ? { status: "loading", providers: EMPTY_ENVIRONMENT_PROVIDERS }
        : {
            status: "ready",
            providers: providers.map((provider) => ({
              id: provider.id,
              displayName: provider.displayName,
              description: provider.description,
              icon: provider.icon,
              logoUrl: provider.logoUrl,
              pluginId: provider.pluginId,
              machineProviderId: provider.machineProviderId,
            })),
          },
    [providers],
  );
}

function useBootArchiveEnvironmentThreads(): (
  environmentId: string,
) => Promise<void> {
  return useThreadActions().archiveEnvironmentThreads;
}

function createBootPassthroughComponent(
  sdkName: string,
  fallbackProp: "children" | "trigger",
) {
  return function BootPassthroughComponent(props: Record<string, unknown>) {
    const fullSdk = react.useSyncExternalStore(
      subscribeSdkHydration,
      getHydratedSdkApp,
      getHydratedSdkApp,
    );
    if (fullSdk !== null) {
      const Real = fullSdk[sdkName] as
        | react.ComponentType<Record<string, unknown>>
        | undefined;
      if (Real !== undefined) {
        return react.createElement(Real, props);
      }
    }
    return react.createElement(
      react.Fragment,
      null,
      (props[fallbackProp] as react.ReactNode) ?? null,
    );
  };
}

const BootThreadActionsContextMenu = createBootPassthroughComponent(
  "experimental_ThreadActionsContextMenu",
  "children",
);
const BootThreadActionsMenu = createBootPassthroughComponent(
  "experimental_ThreadActionsMenu",
  "trigger",
);

const bootSdkMembers: Record<string, unknown> = {
  definePluginApp,
  experimental_Icon: Icon,
  experimental_ProviderIcon: ProviderIcon,
  experimental_PluginIcon: PluginIcon,
  experimental_lazy: lazyComponent,
  useBbContext,
  experimental_usePluginId: usePluginId,
  useBbNavigate,
  useSdk,
  useRpc: useBootRpc,
  useRealtime: useBootRealtime,
  useEnvironmentProviders: useBootEnvironmentProviders,
  experimental_useProviders: useProviders,
  experimental_useThreadRequests: useThreadRequests,
  experimental_useSidebarThreads: useSidebarThreads,
  experimental_useSidebarThreadActions: useSidebarThreadActions,
  experimental_useSidebarThreadSplit: useSidebarThreadSplit,
  useSidebarThreadDraft,
  useSidebarThreadDraftIds,
  useSidebarThreadRowStatus,
  useSidebarThreadRowStatuses,
  useSidebarSplitLayout,
  useSidebarThreadShortcut,
  ThreadTitle: PluginThreadTitle,
  experimental_ThreadStatusGlyph: ThreadStatusGlyph,
  experimental_resolveThreadStatus,
  experimental_useThreadActions: useThreadActionEntries,
  experimental_useArchiveEnvironmentThreads: useBootArchiveEnvironmentThreads,
  experimental_useThreadActionRegistrations: useThreadActionRegistrationInfos,
  experimental_ThreadActionsMenu: BootThreadActionsMenu,
  experimental_ThreadActionsContextMenu: BootThreadActionsContextMenu,
  experimental_useSidebarNavigation: useSidebarNavigation,
  experimental_useSidebarNavigationSplit: useSidebarNavigationSplit,
  experimental_SidebarNavigationIcon: SidebarNavigationIcon,
  experimental_PluginRpcCallError,
  experimental_THREAD_ACTION_GROUPS,
  experimental_MESSAGE_ACTION_GROUPS,
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
  experimental_threadDisplayTitle,
  experimental_machineIconName,
  experimental_matchFileName,
};

function createBootPluginSdkAppProxy(): PluginSdkApp {
  return new Proxy(bootSdkMembers, {
    get(target, property) {
      if (typeof property === "symbol") {
        return Reflect.get(target, property);
      }
      if (property === "default") return undefined;
      if (hydratedFullSdkApp !== null) {
        return hydratedFullSdkApp[property];
      }
      if (Object.prototype.hasOwnProperty.call(target, property)) {
        return target[property];
      }
      return getLazySdkMemberForwarder(property);
    },
    has(target, property) {
      if (property === "default") return false;
      if (hydratedFullSdkApp !== null) {
        return property in hydratedFullSdkApp;
      }
      return property in target;
    },
  }) as unknown as PluginSdkApp;
}

export function installBootPluginRuntime(
  onRequestFullRuntime?: () => Promise<void>,
): BootRuntimeObject {
  if (onRequestFullRuntime !== undefined) {
    fullRuntimeRequester = onRequestFullRuntime;
  }
  const host = globalThis as BootRuntimeHost;
  host.__bbPluginRuntime ??= {
    __bbBootOnly: true,
    react,
    reactDom,
    reactDomClient,
    jsxRuntime,
    jsxDevRuntime,
    pluginSdkApp: createBootPluginSdkAppProxy(),
    radixContextMenu,
    radixDropdownMenu,
    radixPopover,
    radixTooltip,
    sonner: { toast: pluginToast },
    clsx,
    tailwindMerge,
    classVarianceAuthority,
    sharedUiIcon,
    loadRuntimeSlot: async (slot: string) => {
      const groups = pluginRuntimeGroupsFor([slot]);
      if (groups.length > 0) {
        for (const group of groups) {
          Object.assign(installBootPluginRuntime(), await group.load());
        }
        return;
      }
      if (fullRuntimeRequester !== null) {
        await fullRuntimeRequester();
      }
    },
  };
  return host.__bbPluginRuntime;
}

export function canSatisfyBootRuntimeSlots(
  runtimeSlots: readonly string[],
): boolean {
  return runtimeSlots.every(
    (slot) => BOOT_PROVIDED_SLOTS.has(slot) || hasLazyRuntimeGroup(slot),
  );
}

async function fetchShellPluginSummary(queryClient: QueryClient) {
  const options = pluginShellSummaryQueryOptions();
  for (;;) {
    try {
      return await queryClient.ensureQueryData(options);
    } catch (error) {
      if (!isCancelledError(error)) throw error;
    }
  }
}

async function applyCssWithTimeout(
  pluginId: string,
  url: string | null,
): Promise<void> {
  const applied = Promise.resolve(applyPluginCss(pluginId, url));
  if (url === null) {
    await applied;
    return;
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timeoutId = setTimeout(() => {
      console.warn(
        `[plugin:${pluginId}] stylesheet ${url} timed out after ${DEFAULT_CSS_READY_TIMEOUT_MS}ms`,
      );
      resolve();
    }, DEFAULT_CSS_READY_TIMEOUT_MS);
  });
  try {
    await Promise.race([applied, timedOut]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

export async function bootPrioritySidebarPlugins(options?: {
  requestFullRuntime?: () => Promise<void>;
  importModule?: (url: string) => Promise<unknown>;
  onPrimarySidebarModuleImported?: () => void;
}): Promise<BootPrioritySidebarPluginsResult> {
  installBootPluginRuntime(options?.requestFullRuntime);
  let plugins;
  try {
    plugins = await fetchShellPluginSummary(appQueryClient);
  } catch (error) {
    setServerPluginsStarting(false);
    if (isPluginAccessDenied(error)) {
      return { adopted: [], fetchFailed: false };
    }
    return { adopted: [], fetchFailed: true };
  }
  const startingPluginIds = plugins.flatMap((plugin) =>
    plugin.enabled && plugin.status === "starting" ? [plugin.id] : [],
  );
  setServerPluginsStarting(startingPluginIds.length > 0);
  const candidates: Array<{
    pluginId: string;
    bundle: NonNullable<(typeof plugins)[number]["app"]["bundle"]>;
  }> = [];
  const logoUrls = new Map<string, PluginLogoUrls>();
  const assetIcons = new Map<string, string>();
  for (const plugin of plugins) {
    for (const [name, url] of Object.entries(plugin.icons)) {
      assetIcons.set(`${plugin.id}/${name}`, url);
    }
    logoUrls.set(plugin.id, {
      displayName: plugin.name,
      icon: plugin.icon,
      compactIconUrl: plugin.iconUrl,
      logoUrl: plugin.logoUrl,
      logoDarkUrl: plugin.logoDarkUrl,
      icons: new Map(Object.entries(plugin.icons)),
    });
    if (
      plugin.status !== "running" &&
      plugin.status !== "needs-configuration" &&
      plugin.status !== "degraded"
    ) {
      continue;
    }
    const bundle = plugin.app.bundle;
    if (bundle === null) continue;
    candidates.push({ pluginId: plugin.id, bundle });
  }
  setPluginLogoUrls(logoUrls);
  setPluginAssetIcons(assetIcons);
  setBuiltinPluginIds(
    plugins.flatMap((plugin) =>
      plugin.provenance === "builtin" ? [plugin.id] : [],
    ),
  );
  setOfficialMarketplacePluginIds(
    plugins.flatMap((plugin) => (isOfficialPlugin(plugin) ? [plugin.id] : [])),
  );
  setLoadingPluginFrontends([
    ...startingPluginIds,
    ...candidates.map((candidate) => candidate.pluginId),
  ]);

  const sidebarPriorityIds = new Set(
    expectedSurfaceProviderIds().filter((id) => id !== COMPOSER_PLUGIN_ID),
  );
  const bootCandidates = candidates.filter(
    (candidate) =>
      sidebarPriorityIds.has(candidate.pluginId) &&
      candidate.bundle.compatible &&
      canSatisfyBootRuntimeSlots(candidate.bundle.runtimeSlots),
  );
  if (bootCandidates.length === 0) {
    return { adopted: [], fetchFailed: false };
  }

  const importModule =
    options?.importModule ?? ((url: string) => import(/* @vite-ignore */ url));
  const hasThreadList = bootCandidates.some(
    (c) => c.pluginId === "thread-list",
  );
  let primaryNotified = false;
  const adopted: PrebootedPluginFrontendEntry[] = [];
  const closeSlotBatch = beginPluginSlotBatch({
    maxHoldMs: PLUGIN_SLOT_BATCH_MAX_HOLD_MS,
  });
  try {
    await Promise.all(
      bootCandidates.map(async ({ pluginId, bundle }) => {
        try {
          resetCrashedPluginSlots(pluginId);
          if (bundle.cssUrl !== null) prefetchPluginCss(bundle.cssUrl);
          for (const url of bundle.staticChunkUrls) prefetchPluginModule(url);
          const runtimeGroups = pluginRuntimeGroupsFor(bundle.runtimeSlots);
          if (runtimeGroups.length > 0) {
            const slotsProvided = Promise.all(
              runtimeGroups.map(async (group) => {
                const slots = await group.load();
                Object.assign(installBootPluginRuntime(), slots);
              }),
            );
            prefetchPluginModule(bundle.jsUrl);
            await slotsProvided;
          }
          const mod = await importModule(bundle.jsUrl);
          if (
            !primaryNotified &&
            (!hasThreadList || pluginId === "thread-list")
          ) {
            primaryNotified = true;
            options?.onPrimarySidebarModuleImported?.();
          }
          if (typeof mod !== "object" || mod === null) return;
          const record = mod as Record<string, unknown>;
          const definition = record.default;
          if (!isPluginAppDefinition(definition)) return;
          const collected = collectPluginAppRegistrations(
            definition,
            (message) => {
              console.warn(`[plugin:${pluginId}] ${message}`);
            },
          );
          if (collected.contentScripts.length > 0) return;
          await applyCssWithTimeout(pluginId, bundle.cssUrl);
          setPluginSlotRegistrations(pluginId, collected);
          settleLoadingPluginFrontend(pluginId);
          adopted.push({
            pluginId,
            hash: bundle.hash,
            module: record,
          });
          if (
            bundle.lazyChunkUrls.length > 0 ||
            bundle.lazyRuntimeSlots.length > 0
          ) {
            queueSplitPreload(async () => {
              for (const url of bundle.lazyChunkUrls) prefetchPluginModule(url);
              warmPluginRuntimeGroups(bundle.lazyRuntimeSlots);
            });
          }
        } catch (error) {
          console.warn(
            `[plugin:${pluginId}] boot load deferred: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }),
    );
  } finally {
    closeSlotBatch();
  }
  return { adopted, fetchFailed: false };
}
