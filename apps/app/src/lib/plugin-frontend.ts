import * as voiceInputTextarea from "@bb/shared-ui/voice-input-textarea";
import * as react from "react";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";
import * as jsxDevRuntime from "react/jsx-dev-runtime";
import * as radixAlertDialog from "@radix-ui/react-alert-dialog";
import * as radixContextMenu from "@radix-ui/react-context-menu";
import * as radixDialog from "@radix-ui/react-dialog";
import * as radixDropdownMenu from "@radix-ui/react-dropdown-menu";
import * as radixHoverCard from "@radix-ui/react-hover-card";
import * as radixMenubar from "@radix-ui/react-menubar";
import * as radixNavigationMenu from "@radix-ui/react-navigation-menu";
import * as radixPopover from "@radix-ui/react-popover";
import * as radixSelect from "@radix-ui/react-select";
import * as radixTooltip from "@radix-ui/react-tooltip";
import * as sonner from "sonner";
import * as vaul from "vaul";
import * as clsx from "clsx";
import * as tailwindMerge from "tailwind-merge";
import * as classVarianceAuthority from "class-variance-authority";
import * as sharedUiIcon from "@bb/shared-ui/icon";
import { createDebouncedCallbackScheduler } from "@bb/domain";
import { isCancelledError, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { markPluginShellSummaryStale } from "@/hooks/cache-owners/plugin-cache-owner";
import { pluginShellSummaryQueryOptions } from "@/hooks/queries/plugin-shell-summary-queries";
import { isPluginAccessDenied } from "@/lib/plugin-shell-access";
import { toast as pluginToast } from "@/lib/plugin-sonner";
import { isOfficialPlugin } from "@/lib/official-plugins";
import { appQueryClient } from "./app-query-client";
import { createLastKnownCache } from "./last-known-cache";
import {
  setServerPluginsStarting,
  setPluginFrontendReconcilePending,
  setPluginFrontendLoadFailed,
} from "./plugin-frontend-boot-state";
import { requestBrowserIdle } from "./plugin-frontend-boot-schedule";
import type {
  PluginContentScriptDisposer,
  PluginContentScriptRegistration,
  PluginSdkApp,
} from "@get-bb/plugin-sdk";
import { getCollectedSidebarFooterItems } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { normalizePluginThreadRowStatus } from "@get-bb/plugin-sdk/internal/composer-customization-validation";
import { resetCrashedPluginSlots } from "@/components/plugin/PluginSlotMount";
import { runWithPluginDomIsolationAsync } from "./foreign-dom-mutation-guard";
import {
  applyPluginCss,
  prefetchPluginCss,
  preloadRegisteredPluginCss,
  retainPluginCss,
  type ApplyPluginCssOptions,
} from "./plugin-css";
import { readLastKnownPluginNavPanelChrome } from "./plugin-nav-panel-chrome";
import {
  expectedComposerProviderId,
  frontendPriorityPluginIds,
  isComposerPriorityPathname,
} from "./plugin-surface-providers";
import {
  getRouteOwnerPluginId,
  getThreadRouteThreadId,
  SETTINGS_ROUTE_PATH,
} from "./route-paths";
import { prefetchPluginModule } from "./plugin-module-preload";
import {
  collectPluginAppRegistrations,
  isPluginAppDefinition,
} from "./plugin-app-definition";
import { setPluginAssetIcons } from "@bb/shared-ui/icon-registry";
import { setPluginLogoUrls, type PluginLogoUrls } from "./plugin-logos";
import {
  pluginRuntimeGroupsFor,
  warmPluginRuntimeGroups,
} from "./plugin-runtime-groups";
import { queueSplitPreload } from "./split-prefetch";
import { loadLazyComponents, ORDERED_REVEAL_BOUND_MS } from "./lazy-parts";
import { startRestoredCoreContributionParts } from "./core-contribution-parts";
import {
  holdsPage,
  namesPlugin,
  restoredLazyParts,
  restoredPartComponents,
  type RestoredLazyPart,
} from "./restored-lazy-parts";
import { readStoredPanelTabs } from "./fixed-panel-tabs-state";
import { whenScreenPainted } from "./screen-paint";
import {
  pluginSdkAppImplementation,
  retiredPluginSdkAppMembers,
} from "./plugin-sdk-app-impl";
import {
  beginPluginSlotBatch,
  flushPluginSlotChanges,
  removePluginSlotRegistrations,
  setBuiltinPluginIds,
  setOfficialMarketplacePluginIds,
  setLoadingPluginFrontends,
  setPluginSlotRegistrations,
  settleLoadingPluginFrontend,
  type PluginRegistrationSet,
} from "./plugin-slots";
import {
  clearPluginThreadRowStatuses,
  clearPluginThreadRowStatusesByOwner,
  setPluginThreadRowStatus,
} from "./plugin-thread-row-status";

interface PluginFrontendBundle {
  jsUrl: string;
  cssUrl: string | null;
  jsBytes: number;
  hash: string;
  sdkMajor: number;
  sdkVersion: string;
  compatible: boolean;
  runtimeSlots: string[];
  staticChunkUrls: string[];
  lazyChunkUrls: string[];
  lazyRuntimeSlots: string[];
}

export interface PluginFrontendCandidate {
  pluginId: string;
  bundle: PluginFrontendBundle;
}

interface PluginFrontendCandidateMeta {
  provenance: "builtin" | "direct" | "catalog";
  hasSettings: boolean;
}

const pluginCandidateMetaById = new Map<string, PluginFrontendCandidateMeta>();

export interface PluginFrontendCandidates {
  candidates: PluginFrontendCandidate[];
  startingPluginIds: string[];
}

type PluginFrontendRecord =
  | {
      pluginId: string;
      status: "loaded";
      module: Record<string, unknown>;
    }
  | { pluginId: string; status: "failed"; error: string }
  | {
      pluginId: string;
      status: "needs-update";
      sdkMajor: number;
      sdkVersion: string;
    };

interface PluginFrontendFailure {
  phase: "load" | "setup" | "mount" | "dispose";
  message: string;
  scriptId: string | null;
}

interface PluginFrontendActiveGenerationDiagnostic {
  generation: number;
  hash: string;
  contentScriptIds: readonly string[];
}

export type PluginFrontendDiagnostic =
  | {
      pluginId: string;
      status: "active";
      active: PluginFrontendActiveGenerationDiagnostic;
      lastFailure: PluginFrontendFailure | null;
    }
  | {
      pluginId: string;
      status: "failed";
      active: PluginFrontendActiveGenerationDiagnostic | null;
      lastFailure: PluginFrontendFailure;
    }
  | {
      pluginId: string;
      status: "needs-update";
      active: PluginFrontendActiveGenerationDiagnostic | null;
      sdkMajor: number;
      sdkVersion: string;
      lastFailure: null;
    };

interface PluginFrontendLoaderDeps {
  importModule: (url: string) => Promise<unknown>;
  prefetchModule: (url: string) => void;
  warn: (message: string) => void;
}

export async function loadPluginFrontend(
  { pluginId, bundle }: PluginFrontendCandidate,
  deps: PluginFrontendLoaderDeps,
): Promise<PluginFrontendRecord> {
  if (!bundle.compatible) {
    deps.warn(
      `[plugin:${pluginId}] frontend bundle was built against plugin SDK ${bundle.sdkVersion} (incompatible major) — skipping until the plugin is updated`,
    );
    return {
      pluginId,
      status: "needs-update",
      sdkMajor: bundle.sdkMajor,
      sdkVersion: bundle.sdkVersion,
    };
  }
  try {
    for (const url of bundle.staticChunkUrls) deps.prefetchModule(url);
    const runtimeGroups = pluginRuntimeGroupsFor(bundle.runtimeSlots);
    if (runtimeGroups.length > 0) {
      const slotsProvided = Promise.all(
        runtimeGroups.map(async (group) => {
          const slots = await group.load();
          Object.assign(installPluginRuntime(), slots);
        }),
      );
      deps.prefetchModule(bundle.jsUrl);
      await slotsProvided;
    }
    const mod = await deps.importModule(bundle.jsUrl);
    if (typeof mod !== "object" || mod === null) {
      throw new Error("bundle did not evaluate to a module namespace");
    }
    if (bundle.lazyChunkUrls.length > 0 || bundle.lazyRuntimeSlots.length > 0) {
      queueSplitPreload(async () => {
        for (const url of bundle.lazyChunkUrls) deps.prefetchModule(url);
        warmPluginRuntimeGroups(bundle.lazyRuntimeSlots);
      });
    }
    return {
      pluginId,
      status: "loaded",
      module: mod as Record<string, unknown>,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.warn(
      `[plugin:${pluginId}] frontend bundle failed to load: ${message}`,
    );
    return { pluginId, status: "failed", error: message };
  }
}

export interface BbPluginRuntime {
  react: unknown;
  reactDom: unknown;
  reactDomClient: unknown;
  jsxRuntime: unknown;
  jsxDevRuntime: unknown;
  pluginSdkApp: PluginSdkApp & typeof retiredPluginSdkAppMembers;
  radixAlertDialog: unknown;
  radixContextMenu: unknown;
  radixDialog: unknown;
  radixDropdownMenu: unknown;
  radixHoverCard: unknown;
  radixMenubar: unknown;
  radixNavigationMenu: unknown;
  radixPopover: unknown;
  radixSelect: unknown;
  radixTooltip: unknown;
  sonner: unknown;
  vaul: unknown;
  pierreDiffs?: unknown;
  pierreDiffsReact?: unknown;
  zod?: unknown;
  clsx: unknown;
  tailwindMerge: unknown;
  classVarianceAuthority: unknown;
  sharedUiIcon: unknown;
  voiceInputTextarea: typeof voiceInputTextarea;
  loadRuntimeSlot: (slot: string) => Promise<void>;
}

type RuntimeHost = typeof globalThis & { __bbPluginRuntime?: BbPluginRuntime };

export function installPluginRuntime(): BbPluginRuntime {
  const host = globalThis as RuntimeHost;
  host.__bbPluginRuntime ??= {
    react,
    reactDom,
    reactDomClient,
    jsxRuntime,
    jsxDevRuntime,
    pluginSdkApp: {
      ...pluginSdkAppImplementation,
      ...retiredPluginSdkAppMembers,
    },
    radixAlertDialog,
    radixContextMenu,
    radixDialog,
    radixDropdownMenu,
    radixHoverCard,
    radixMenubar,
    radixNavigationMenu,
    radixPopover,
    radixSelect,
    radixTooltip,
    sonner: { ...sonner, toast: pluginToast },
    vaul,
    clsx,
    tailwindMerge,
    classVarianceAuthority,
    sharedUiIcon,
    voiceInputTextarea,
    loadRuntimeSlot: async (slot) => {
      for (const group of pluginRuntimeGroupsFor([slot])) {
        Object.assign(installPluginRuntime(), await group.load());
      }
    },
  };
  return host.__bbPluginRuntime;
}

type PluginListFreshness = "await-refresh" | "reuse-cached";

async function fetchShellPluginSummary(
  queryClient: QueryClient,
  freshness: PluginListFreshness,
) {
  const options = pluginShellSummaryQueryOptions();
  for (;;) {
    try {
      return freshness === "reuse-cached"
        ? await queryClient.ensureQueryData(options)
        : await queryClient.fetchQuery(options);
    } catch (error) {
      if (!isCancelledError(error)) throw error;
    }
  }
}

export async function fetchFrontendCandidates(
  queryClient: QueryClient,
  freshness: PluginListFreshness,
): Promise<PluginFrontendCandidates> {
  let plugins;
  try {
    plugins = await fetchShellPluginSummary(queryClient, freshness);
  } catch (error) {
    setServerPluginsStarting(false);
    if (isPluginAccessDenied(error)) {
      return { candidates: [], startingPluginIds: [] };
    }
    throw error;
  }
  const startingPluginIds = plugins.flatMap((plugin) =>
    plugin.enabled && plugin.status === "starting" ? [plugin.id] : [],
  );
  setServerPluginsStarting(startingPluginIds.length > 0);
  const candidates: PluginFrontendCandidate[] = [];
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
    pluginCandidateMetaById.set(plugin.id, {
      provenance: plugin.provenance,
      hasSettings: plugin.hasSettings,
    });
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
  return { candidates, startingPluginIds };
}

export { applyPluginCss } from "./plugin-css";

const PLUGIN_FRONTEND_LOAD_CONCURRENCY = 3;
const PLUGIN_FRONTEND_DOWNLOAD_AHEAD = 3;

const BUILTIN_DEFERRED_PLUGIN_IDS = new Set([
  "account-pool",
  "agent-annotations",
  "ask-user-question",
  "bb-account",
  "bb-guide",
  "bb--git",
  "bb--github-star",
  "bb--harness",
  "bb--mcp-gateway",
  "bb--prompt-library",
  "bb--tailscale",
  "browser-automation",
  "bulk-reply",
  "concurrency-limit",
  "connect",
  "drafts",
  "inline-vis",
  "keep-awake",
  "memory",
  "monaco-editor",
  "pdf-preview",
  "push-notifications",
  "scheduled-send",
  "secrets",
  "side-chat",
  "workflows",
]);

const pluginBootTierCache = createLastKnownCache({
  prefix: "bb.plugin-boot-tiers",
  version: "1",
  schema: z.object({
    chrome: z.array(z.string()),
    deferred: z.array(z.string()),
  }),
});
const BOOT_TIER_CACHE_KEY = pluginBootTierCache.key("all");

function isSettingsPathname(pathname: string): boolean {
  return (
    pathname === SETTINGS_ROUTE_PATH ||
    pathname.startsWith(`${SETTINGS_ROUTE_PATH}/`)
  );
}

function hasSidebarFooterRegistrations(
  collected: PluginRegistrationSet,
): boolean {
  return (
    (getCollectedSidebarFooterItems(collected)?.length ?? 0) > 0 ||
    collected.sidebarFooterActions.length > 0 ||
    (collected.experimentalSidebarFooterItems?.length ?? 0) > 0
  );
}

export function hasShellChromeRegistrations(
  collected: PluginRegistrationSet,
): boolean {
  return (
    collected.navPanels.some(
      (panel) => panel.experimental_hideFromNavigation !== true,
    ) ||
    hasSidebarFooterRegistrations(collected) ||
    collected.homepageSections.length > 0 ||
    (collected.threadLists?.length ?? 0) > 0 ||
    (collected.experimentalSidebarNavigations?.length ?? 0) > 0 ||
    (collected.composers?.length ?? 0) > 0 ||
    (collected.threadRowMetadata?.length ?? 0) > 0 ||
    (collected.composerCustomizations?.length ?? 0) > 0
  );
}

function hasImmediateCssRegistrations(
  collected: ReturnType<typeof collectPluginAppRegistrations>,
): boolean {
  return (
    collected.contentScripts.length > 0 ||
    collected.homepageSections.length > 0 ||
    hasSidebarFooterRegistrations(collected) ||
    (collected.threadLists?.length ?? 0) > 0 ||
    (collected.experimentalSidebarNavigations?.length ?? 0) > 0 ||
    (collected.composers?.length ?? 0) > 0 ||
    (collected.threadRowMetadata?.length ?? 0) > 0
  );
}

function rememberPluginBootTier(
  pluginId: string,
  hasShellChrome: boolean,
): void {
  const existing = pluginBootTierCache.read(BOOT_TIER_CACHE_KEY) ?? {
    chrome: [],
    deferred: [],
  };
  const chrome = new Set(existing.chrome);
  const deferred = new Set(existing.deferred);
  const prevChrome = chrome.has(pluginId);
  const prevDeferred = deferred.has(pluginId);
  if (hasShellChrome) {
    chrome.add(pluginId);
    deferred.delete(pluginId);
  } else {
    deferred.add(pluginId);
    chrome.delete(pluginId);
  }
  if (
    chrome.has(pluginId) === prevChrome &&
    deferred.has(pluginId) === prevDeferred
  ) {
    return;
  }
  pluginBootTierCache.write(BOOT_TIER_CACHE_KEY, {
    chrome: [...chrome].sort(),
    deferred: [...deferred].sort(),
  });
}

export function isDeferredPluginFrontendCandidate(
  candidate: PluginFrontendCandidate,
  pathname: string,
  meta:
    | Partial<PluginFrontendCandidateMeta>
    | undefined = pluginCandidateMetaById.get(candidate.pluginId),
): boolean {
  const { pluginId } = candidate;
  if (frontendPriorityPluginIds(pathname).includes(pluginId)) return false;
  if (
    restoredLazyParts(pathname, readStoredPanelTabs).some((part) =>
      namesPlugin(part, pluginId),
    )
  ) {
    return false;
  }
  const composerProviderId = expectedComposerProviderId();
  if (
    composerProviderId !== null &&
    pluginId === composerProviderId &&
    !isComposerPriorityPathname(pathname)
  ) {
    return true;
  }
  if (isSettingsPathname(pathname) && meta?.hasSettings === true) {
    return false;
  }
  if (
    readLastKnownPluginNavPanelChrome().some(
      (entry) => entry.pluginId === pluginId,
    )
  ) {
    return false;
  }
  const cached = pluginBootTierCache.read(BOOT_TIER_CACHE_KEY);
  if (cached !== null) {
    if (cached.chrome.includes(pluginId)) return false;
    if (cached.deferred.includes(pluginId)) return true;
  }
  if (pluginId.startsWith("provider-") || pluginId.startsWith("environment-")) {
    return true;
  }
  if (
    meta?.provenance === "builtin" &&
    BUILTIN_DEFERRED_PLUGIN_IDS.has(pluginId)
  ) {
    return true;
  }
  return false;
}

export function orderPluginFrontendCandidates(
  candidates: readonly PluginFrontendCandidate[],
  priorityPluginIds: readonly string[],
): PluginFrontendCandidate[] {
  const rank = (pluginId: string) => {
    const index = priorityPluginIds.indexOf(pluginId);
    return index === -1 ? priorityPluginIds.length : index;
  };
  return [...candidates].sort(
    (left, right) =>
      rank(left.pluginId) - rank(right.pluginId) ||
      left.bundle.jsBytes - right.bundle.jsBytes,
  );
}

async function runWithConcurrencyLimit<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      await worker(items[index]!, index);
    }
  };
  const lanes = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    () => lane(),
  );
  await Promise.all(lanes);
}

function appendPluginImportRetry(url: string, retryCount: number): string {
  return `${url}${url.includes("?") ? "&" : "?"}bb_retry=${retryCount}`;
}

interface DeferredPluginQueueState {
  pending: PluginFrontendCandidate[];
  urgentIds: Set<string>;
  flushAll: boolean;
  wake: (() => void) | null;
}

interface PluginFrontendReconcileState {
  records: Map<string, PluginFrontendRecord>;
  appliedHashes: Map<string, string>;
  failedImportAttempts: Map<string, { hash: string; count: number }>;
  activeGenerations: Map<string, ActivePluginFrontendGeneration>;
  generationByPluginId: Map<string, number>;
  pendingControllers: Map<string, AbortController>;
  pendingStatusOwners: Map<string, symbol>;
  diagnostics: Map<string, PluginFrontendDiagnostic>;
  deferredQueue: DeferredPluginQueueState | null;
  discarded: boolean;
}

export function createPluginFrontendReconcileState(): PluginFrontendReconcileState {
  return {
    records: new Map(),
    appliedHashes: new Map(),
    failedImportAttempts: new Map(),
    activeGenerations: new Map(),
    generationByPluginId: new Map(),
    pendingControllers: new Map(),
    pendingStatusOwners: new Map(),
    diagnostics: new Map(),
    deferredQueue: null,
    discarded: false,
  };
}

export function promoteDeferredPluginFrontends(
  reconcileState: PluginFrontendReconcileState,
  options: {
    pluginIds?: readonly string[];
    promoteSettings?: boolean;
    promoteAll?: boolean;
    preloadRegisteredCss?: (pluginId: string) => void;
  },
): void {
  const {
    pluginIds = [],
    promoteSettings = false,
    promoteAll = false,
  } = options;
  for (const pluginId of pluginIds) {
    options.preloadRegisteredCss?.(pluginId);
  }
  const queue = reconcileState.deferredQueue;
  if (queue === null) return;
  let woke = false;
  if (promoteAll) {
    queue.flushAll = true;
    woke = true;
  }
  const toFront = new Set<string>(pluginIds);
  if (promoteSettings) {
    for (const candidate of queue.pending) {
      if (
        pluginCandidateMetaById.get(candidate.pluginId)?.hasSettings === true
      ) {
        toFront.add(candidate.pluginId);
      }
    }
  }
  if (toFront.size > 0) {
    const promoted: PluginFrontendCandidate[] = [];
    const remaining: PluginFrontendCandidate[] = [];
    for (const candidate of queue.pending) {
      if (toFront.has(candidate.pluginId)) {
        queue.urgentIds.add(candidate.pluginId);
        promoted.push(candidate);
        woke = true;
      } else {
        remaining.push(candidate);
      }
    }
    if (promoted.length > 0) {
      queue.pending = [...promoted, ...remaining];
    }
  }
  if (woke) queue.wake?.();
}

export interface PluginFrontendReconcileDeps {
  fetchCandidates: () => Promise<PluginFrontendCandidates>;
  importModule: (url: string) => Promise<unknown>;
  importRetryDelaysMs: readonly number[];
  applyCss: (
    pluginId: string,
    url: string | null,
    options?: ApplyPluginCssOptions,
  ) => void | Promise<void>;
  prefetchCss: (url: string) => void;
  prefetchModule: (url: string) => void;
  retainCss: (pluginId: string) => () => void;
  resetCrashedSlots: (pluginId: string) => void;
  setRegistrations: (
    pluginId: string,
    registrations: PluginRegistrationSet,
  ) => void;
  removeRegistrations: (pluginId: string) => void;
  setLoadingPlugins: (pluginIds: readonly string[]) => void;
  settlePluginLoad: (pluginId: string) => void;
  beginSlotBatch: () => () => void;
  flushSlotBatch: () => void;
  warn: (message: string) => void;
  priorityPluginIds: () => readonly string[];
  restoredLazyParts: () => readonly RestoredLazyPart[];
  whenScreenPainted: () => Promise<void>;
  isDeferredCandidate?: (candidate: PluginFrontendCandidate) => boolean;
  scheduleDeferred?: (callback: () => void, isFirstTurn: boolean) => () => void;
  onPluginRegistered?: (
    pluginId: string,
    registrations: PluginRegistrationSet,
  ) => void;
  preloadRegisteredCss?: (pluginId: string, speculative?: boolean) => void;
  mountTimeoutMs?: number;
  cssReadyTimeoutMs?: number;
  diagnosticsChanged?: () => void;
}

interface MountedContentScript {
  id: string;
  dispose: PluginContentScriptDisposer | null;
}

interface ActivePluginFrontendGeneration {
  generation: number;
  hash: string;
  controller: AbortController;
  statusOwner: symbol;
  scripts: MountedContentScript[];
  cssRelease: (() => void) | null;
  disposed: boolean;
}

const DEFAULT_CONTENT_SCRIPT_MOUNT_TIMEOUT_MS = 10_000;
const DEFAULT_CSS_READY_TIMEOUT_MS = 15_000;

class ContentScriptMountError extends Error {
  constructor(
    readonly scriptId: string,
    message: string,
  ) {
    super(message);
    this.name = "ContentScriptMountError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function publishDiagnostic(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  diagnostic: PluginFrontendDiagnostic,
): void {
  state.diagnostics.set(diagnostic.pluginId, diagnostic);
  deps.diagnosticsChanged?.();
}

async function callDisposer(
  pluginId: string,
  scriptId: string,
  disposer: PluginContentScriptDisposer,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure | null> {
  try {
    await runWithPluginDomIsolationAsync(() => disposer(), pluginId);
    return null;
  } catch (error) {
    const message = errorMessage(error);
    deps.warn(
      `[plugin:${pluginId}] content script "${scriptId}" cleanup failed: ${message}`,
    );
    return { phase: "dispose", message, scriptId };
  }
}

async function runContentScriptDisposers(
  pluginId: string,
  activation: ActivePluginFrontendGeneration,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure[]> {
  activation.disposed = true;
  activation.controller.abort();
  const failures: PluginFrontendFailure[] = [];
  for (const script of [...activation.scripts].reverse()) {
    if (script.dispose === null) continue;
    const failure = await callDisposer(
      pluginId,
      script.id,
      script.dispose,
      deps,
    );
    if (failure !== null) failures.push(failure);
  }
  return failures;
}

async function disposeGeneration(
  pluginId: string,
  activation: ActivePluginFrontendGeneration,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure[]> {
  if (activation.disposed) return [];
  const failures = await runContentScriptDisposers(pluginId, activation, deps);
  activation.cssRelease?.();
  activation.cssRelease = null;
  clearPluginThreadRowStatusesByOwner(activation.statusOwner);
  return failures;
}

async function deactivateCommittedGeneration(
  pluginId: string,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  removePublishedUi = true,
): Promise<PluginFrontendFailure[]> {
  const active = state.activeGenerations.get(pluginId);
  if (active === undefined) {
    clearPluginThreadRowStatuses(pluginId);
    return [];
  }
  const failures = await disposeGeneration(pluginId, active, deps);
  clearPluginThreadRowStatuses(pluginId);
  state.activeGenerations.delete(pluginId);
  state.appliedHashes.delete(pluginId);
  if (removePublishedUi) {
    deps.removeRegistrations(pluginId);
    void deps.applyCss(pluginId, null);
  }
  return failures;
}

async function mountWithTimeout(
  pluginId: string,
  registration: PluginContentScriptRegistration,
  generation: number,
  controller: AbortController,
  statusOwner: symbol,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginContentScriptDisposer | null> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const mountPromise = Promise.resolve().then(() =>
    runWithPluginDomIsolationAsync(
      () =>
        registration.mount({
          pluginId,
          generation,
          signal: controller.signal,
          experimental_setThreadRowStatus: (
            threadId: unknown,
            status: unknown,
          ) => {
            if (controller.signal.aborted) return;
            if (typeof threadId !== "string") {
              deps.warn(
                `bb plugin "${pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
              );
              return;
            }
            const normalizedThreadId = threadId.trim();
            if (normalizedThreadId.length === 0) {
              deps.warn(
                `bb plugin "${pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
              );
              return;
            }
            const normalizedStatus = normalizePluginThreadRowStatus(
              status,
              (reason) => deps.warn(`bb plugin "${pluginId}": ${reason}`),
            );
            if (normalizedStatus === undefined) return;
            setPluginThreadRowStatus(
              normalizedThreadId,
              pluginId,
              normalizedStatus,
              statusOwner,
            );
          },
        }),
      pluginId,
      controller.signal,
    ),
  );
  const timeoutMs =
    deps.mountTimeoutMs ?? DEFAULT_CONTENT_SCRIPT_MOUNT_TIMEOUT_MS;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        new ContentScriptMountError(
          registration.id,
          `mount timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);
  });
  try {
    const disposer = await Promise.race([mountPromise, timeoutPromise]);
    if (disposer !== undefined && typeof disposer !== "function") {
      throw new ContentScriptMountError(
        registration.id,
        "mount must return a cleanup function, a promise of one, or nothing",
      );
    }
    return disposer ?? null;
  } catch (error) {
    if (error instanceof ContentScriptMountError) throw error;
    throw new ContentScriptMountError(registration.id, errorMessage(error));
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (timedOut) {
      void mountPromise
        .then(async (lateDisposer) => {
          if (typeof lateDisposer === "function") {
            await callDisposer(pluginId, registration.id, lateDisposer, deps);
          }
        })
        .catch(() => {});
    }
  }
}

async function applyCssBeforePublish(
  pluginId: string,
  url: string | null,
  deps: PluginFrontendReconcileDeps,
  preload = true,
): Promise<void> {
  const applied = Promise.resolve(
    url === null || preload
      ? deps.applyCss(pluginId, url)
      : deps.applyCss(pluginId, url, { preload: false }),
  );
  if (url === null || !preload) {
    await applied;
    return;
  }
  const timeoutMs = deps.cssReadyTimeoutMs ?? DEFAULT_CSS_READY_TIMEOUT_MS;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timeoutId = setTimeout(() => {
      deps.warn(
        `[plugin:${pluginId}] stylesheet ${url} did not load within ${timeoutMs}ms; publishing the frontend without it`,
      );
      resolve();
    }, timeoutMs);
  });
  try {
    await Promise.race([applied, timedOut]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

async function activateContentScripts(
  pluginId: string,
  hash: string,
  generation: number,
  registrations: readonly PluginContentScriptRegistration[],
  controller: AbortController,
  statusOwner: symbol,
  cssRelease: (() => void) | null,
  deps: PluginFrontendReconcileDeps,
): Promise<
  | { ok: true; activation: ActivePluginFrontendGeneration }
  | { ok: false; failure: PluginFrontendFailure }
> {
  const activation: ActivePluginFrontendGeneration = {
    generation,
    hash,
    controller,
    statusOwner,
    scripts: [],
    cssRelease,
    disposed: false,
  };
  try {
    for (const registration of registrations) {
      const dispose = await mountWithTimeout(
        pluginId,
        registration,
        generation,
        controller,
        statusOwner,
        deps,
      );
      activation.scripts.push({ id: registration.id, dispose });
    }
    return { ok: true, activation };
  } catch (error) {
    controller.abort();
    await disposeGeneration(pluginId, activation, deps);
    const scriptId =
      error instanceof ContentScriptMountError ? error.scriptId : null;
    const message = errorMessage(error);
    deps.warn(
      `[plugin:${pluginId}] content script${scriptId === null ? "" : ` "${scriptId}"`} mount failed: ${message}`,
    );
    return {
      ok: false,
      failure: { phase: "mount", message, scriptId },
    };
  }
}

export async function reconcilePluginFrontends(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  onChanges?: () => void,
): Promise<void> {
  if (state.discarded) return;
  const { candidates, startingPluginIds } = await deps.fetchCandidates();
  if (state.discarded) return;
  const candidateIds = new Set(candidates.map((c) => c.pluginId));
  if (
    [...state.records.keys()].some((pluginId) => !candidateIds.has(pluginId)) ||
    candidates.some((candidate) => !isCandidateApplied(candidate, state))
  ) {
    onChanges?.();
  }
  deps.setLoadingPlugins([
    ...startingPluginIds,
    ...candidates
      .filter((candidate) => !isCandidateApplied(candidate, state))
      .map((candidate) => candidate.pluginId),
  ]);
  for (const pluginId of [...state.records.keys()]) {
    if (candidateIds.has(pluginId)) continue;
    state.pendingControllers.get(pluginId)?.abort();
    state.pendingControllers.delete(pluginId);
    await deactivateCommittedGeneration(pluginId, state, deps);
    state.records.delete(pluginId);
    state.appliedHashes.delete(pluginId);
    state.diagnostics.delete(pluginId);
    deps.diagnosticsChanged?.();
  }
  let closeSlotBatch = deps.beginSlotBatch();
  try {
    await reconcileCandidates(candidates, state, deps, () => {
      closeSlotBatch();
      closeSlotBatch = deps.beginSlotBatch();
    });
  } finally {
    closeSlotBatch();
  }
}

function waitForDeferredTurn(
  queue: DeferredPluginQueueState,
  scheduleDeferred:
    | ((callback: () => void, isFirstTurn: boolean) => () => void)
    | undefined,
  isFirstTurn: boolean,
): Promise<void> {
  if (scheduleDeferred === undefined) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let cancel: (() => void) | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (queue.wake === finish) queue.wake = null;
      cancel?.();
      cancel = null;
      resolve();
    };
    queue.wake = finish;
    cancel = scheduleDeferred(finish, isFirstTurn);
  });
}

async function reconcileCandidates(
  candidates: readonly PluginFrontendCandidate[],
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  priorityLoaded: () => void,
): Promise<void> {
  const priorityPluginIds = deps.priorityPluginIds();
  const isDeferred = deps.isDeferredCandidate;
  const eagerCandidates: PluginFrontendCandidate[] = [];
  const deferredCandidates: PluginFrontendCandidate[] = [];
  for (const candidate of candidates) {
    if (
      isDeferred !== undefined &&
      !priorityPluginIds.includes(candidate.pluginId) &&
      !isCandidateApplied(candidate, state) &&
      isDeferred(candidate)
    ) {
      deferredCandidates.push(candidate);
    } else {
      eagerCandidates.push(candidate);
    }
  }
  const ordered = orderPluginFrontendCandidates(
    eagerCandidates,
    priorityPluginIds,
  );
  let pendingPriority = ordered.filter((candidate) =>
    priorityPluginIds.includes(candidate.pluginId),
  ).length;
  let untaken = 0;
  const prefetched = new Set<string>();
  const prefetchAhead = () => {
    if (pendingPriority > 0) return;
    for (const candidate of ordered.slice(
      untaken,
      untaken + PLUGIN_FRONTEND_DOWNLOAD_AHEAD,
    )) {
      if (
        prefetched.has(candidate.pluginId) ||
        !candidate.bundle.compatible ||
        isCandidateApplied(candidate, state)
      ) {
        continue;
      }
      prefetched.add(candidate.pluginId);
      deps.prefetchModule(candidate.bundle.jsUrl);
      for (const url of candidate.bundle.staticChunkUrls) {
        deps.prefetchModule(url);
      }
    }
  };
  if (pendingPriority === 0) priorityLoaded();
  if (ordered.length > 0) {
    await runWithConcurrencyLimit(
      ordered,
      PLUGIN_FRONTEND_LOAD_CONCURRENCY,
      async (candidate, index) => {
        if (!priorityPluginIds.includes(candidate.pluginId)) {
          await deps.whenScreenPainted();
        }
        untaken = index + 1;
        prefetchAhead();
        try {
          await reconcileCandidate(candidate, state, deps);
        } finally {
          deps.settlePluginLoad(candidate.pluginId);
          if (priorityPluginIds.includes(candidate.pluginId)) {
            pendingPriority -= 1;
            if (pendingPriority === 0) priorityLoaded();
          }
        }
      },
    );
  }
  if (deferredCandidates.length === 0 || state.discarded) {
    if (!state.discarded && deps.preloadRegisteredCss !== undefined) {
      for (const candidate of ordered) {
        if (
          !priorityPluginIds.includes(candidate.pluginId) &&
          candidate.bundle.cssUrl !== null
        ) {
          deps.preloadRegisteredCss(candidate.pluginId, true);
        }
      }
    }
    return;
  }
  priorityLoaded();
  await deps.whenScreenPainted();
  if (state.discarded) return;
  const queue: DeferredPluginQueueState = {
    pending: [...deferredCandidates].sort(
      (left, right) => left.bundle.jsBytes - right.bundle.jsBytes,
    ),
    urgentIds: new Set(),
    flushAll: false,
    wake: null,
  };
  state.deferredQueue = queue;
  let isFirstDeferredTurn = true;
  let warmedEagerNavCss = false;
  const warmEagerNavCss = () => {
    if (warmedEagerNavCss || deps.preloadRegisteredCss === undefined) return;
    warmedEagerNavCss = true;
    for (const candidate of ordered) {
      if (
        !priorityPluginIds.includes(candidate.pluginId) &&
        candidate.bundle.cssUrl !== null
      ) {
        deps.preloadRegisteredCss(candidate.pluginId, true);
      }
    }
  };
  try {
    while (queue.pending.length > 0 && !state.discarded) {
      const next = queue.pending[0]!;
      const isUrgent =
        queue.flushAll ||
        queue.urgentIds.has(next.pluginId) ||
        deps.priorityPluginIds().includes(next.pluginId);
      if (!isUrgent) {
        await waitForDeferredTurn(
          queue,
          deps.scheduleDeferred,
          isFirstDeferredTurn,
        );
        isFirstDeferredTurn = false;
        if (state.discarded) break;
        warmEagerNavCss();
      } else {
        isFirstDeferredTurn = false;
      }
      const candidate = queue.pending.shift();
      if (candidate === undefined) break;
      const promoted =
        queue.urgentIds.delete(candidate.pluginId) ||
        deps.priorityPluginIds().includes(candidate.pluginId);
      try {
        await reconcileCandidate(candidate, state, deps, promoted);
      } finally {
        deps.settlePluginLoad(candidate.pluginId);
        if (promoted) deps.flushSlotBatch();
      }
    }
  } finally {
    queue.wake = null;
    if (state.deferredQueue === queue) state.deferredQueue = null;
  }
}

function isCandidateApplied(
  candidate: PluginFrontendCandidate,
  state: PluginFrontendReconcileState,
): boolean {
  const previous = state.records.get(candidate.pluginId);
  return (
    previous !== undefined &&
    previous.status !== "failed" &&
    state.appliedHashes.get(candidate.pluginId) === candidate.bundle.hash
  );
}

function startRestoredLazyParts(
  parts: readonly RestoredLazyPart[],
  pluginId: string,
  registrations: ReturnType<typeof collectPluginAppRegistrations>,
): Promise<void> | null {
  const pageComponents: unknown[] = [];
  const shownComponents: unknown[] = [];
  for (const part of parts) {
    const components = restoredPartComponents(part, pluginId, registrations);
    (holdsPage(part) ? pageComponents : shownComponents).push(...components);
  }
  void loadLazyComponents(shownComponents);
  const loading = loadLazyComponents(pageComponents);
  if (loading === null) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    loading,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ORDERED_REVEAL_BOUND_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function reconcileCandidate(
  candidate: PluginFrontendCandidate,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  promoted = false,
): Promise<void> {
  const pluginId = candidate.pluginId;
  if (isCandidateApplied(candidate, state)) return;
  const previous = state.records.get(pluginId);
  deps.resetCrashedSlots(pluginId);
  const previousAttempt = state.failedImportAttempts.get(pluginId);
  let retryCount =
    previous?.status === "failed" &&
    previousAttempt?.hash === candidate.bundle.hash
      ? previousAttempt.count + 1
      : 0;
  const importAttempt = () =>
    loadPluginFrontend(
      {
        ...candidate,
        bundle: {
          ...candidate.bundle,
          jsUrl:
            retryCount === 0
              ? candidate.bundle.jsUrl
              : appendPluginImportRetry(candidate.bundle.jsUrl, retryCount),
        },
      },
      {
        importModule: deps.importModule,
        prefetchModule: deps.prefetchModule,
        warn: deps.warn,
      },
    );
  const isPriorityAtStart =
    promoted || deps.priorityPluginIds().includes(pluginId);
  if (candidate.bundle.cssUrl !== null && isPriorityAtStart)
    deps.prefetchCss(candidate.bundle.cssUrl);
  const restoredParts = deps.restoredLazyParts();
  if (restoredParts.some((part) => namesPlugin(part, pluginId))) {
    for (const url of candidate.bundle.lazyChunkUrls) deps.prefetchModule(url);
  }
  let record = await importAttempt();
  for (const delayMs of deps.importRetryDelaysMs) {
    if (record.status !== "failed" || state.discarded) break;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    retryCount += 1;
    record = await importAttempt();
  }
  if (record.status === "failed") {
    state.failedImportAttempts.set(pluginId, {
      hash: candidate.bundle.hash,
      count: retryCount,
    });
    await deactivateCommittedGeneration(pluginId, state, deps);
    state.records.set(pluginId, record);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: {
        phase: "load",
        message: record.error,
        scriptId: null,
      },
    });
    return;
  }
  state.failedImportAttempts.delete(pluginId);
  if (record.status === "needs-update") {
    await deactivateCommittedGeneration(pluginId, state, deps);
    state.records.set(pluginId, record);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "needs-update",
      active: null,
      sdkMajor: record.sdkMajor,
      sdkVersion: record.sdkVersion,
      lastFailure: null,
    });
    return;
  }

  let collected: ReturnType<typeof collectPluginAppRegistrations>;
  try {
    const definition = record.module.default;
    if (!isPluginAppDefinition(definition)) {
      throw new Error(
        "the bundle's default export is not definePluginApp(...) from @get-bb/plugin-sdk/app",
      );
    }
    collected = collectPluginAppRegistrations(definition, (message) => {
      deps.warn(`[plugin:${pluginId}] ${message}`);
    });
  } catch (error) {
    const message = errorMessage(error);
    deps.warn(`[plugin:${pluginId}] frontend registration failed: ${message}`);
    await deactivateCommittedGeneration(pluginId, state, deps);
    const failed: PluginFrontendRecord = {
      pluginId,
      status: "failed",
      error: message,
    };
    state.records.set(pluginId, failed);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: { phase: "setup", message, scriptId: null },
    });
    return;
  }

  const restoredPage = startRestoredLazyParts(
    restoredParts,
    pluginId,
    collected,
  );
  const generation = (state.generationByPluginId.get(pluginId) ?? 0) + 1;
  state.generationByPluginId.set(pluginId, generation);
  const shouldPreloadCss =
    isPriorityAtStart ||
    deps.priorityPluginIds().includes(pluginId) ||
    state.activeGenerations.has(pluginId) ||
    restoredParts.some((part) => namesPlugin(part, pluginId)) ||
    hasImmediateCssRegistrations(collected);
  await applyCssBeforePublish(
    pluginId,
    candidate.bundle.cssUrl,
    deps,
    shouldPreloadCss,
  );
  if (restoredPage !== null) await restoredPage;
  const replacesActiveGeneration = state.activeGenerations.has(pluginId);
  const cssRelease =
    collected.contentScripts.length > 0 ? deps.retainCss(pluginId) : null;
  const disposeFailures = await deactivateCommittedGeneration(
    pluginId,
    state,
    deps,
    false,
  );
  const controller = new AbortController();
  const statusOwner = Symbol(
    `${pluginId}:content-script-generation:${generation}`,
  );
  state.pendingControllers.set(pluginId, controller);
  state.pendingStatusOwners.set(pluginId, statusOwner);
  const activationResult = await activateContentScripts(
    pluginId,
    candidate.bundle.hash,
    generation,
    collected.contentScripts,
    controller,
    statusOwner,
    cssRelease,
    deps,
  );
  state.pendingControllers.delete(pluginId);
  state.pendingStatusOwners.delete(pluginId);
  if (state.discarded) {
    if (activationResult.ok) {
      await runContentScriptDisposers(
        pluginId,
        activationResult.activation,
        deps,
      );
    }
    return;
  }
  if (!activationResult.ok) {
    deps.removeRegistrations(pluginId);
    void deps.applyCss(pluginId, null);
    const failed: PluginFrontendRecord = {
      pluginId,
      status: "failed",
      error: activationResult.failure.message,
    };
    state.records.set(pluginId, failed);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: activationResult.failure,
    });
    return;
  }

  state.activeGenerations.set(pluginId, activationResult.activation);
  deps.setRegistrations(pluginId, collected);
  deps.onPluginRegistered?.(pluginId, collected);
  const ownsRestoredPage = restoredParts.some(
    (part) => holdsPage(part) && namesPlugin(part, pluginId),
  );
  if (replacesActiveGeneration || ownsRestoredPage) deps.flushSlotBatch();
  state.records.set(pluginId, record);
  state.appliedHashes.set(pluginId, candidate.bundle.hash);
  publishDiagnostic(state, deps, {
    pluginId,
    status: "active",
    active: {
      generation: activationResult.activation.generation,
      hash: activationResult.activation.hash,
      contentScriptIds: activationResult.activation.scripts.map(({ id }) => id),
    },
    lastFailure: disposeFailures[0] ?? null,
  });
}

export function discardPluginFrontends(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): void {
  if (state.discarded) return;
  state.discarded = true;
  state.deferredQueue?.wake?.();
  for (const controller of state.pendingControllers.values()) {
    controller.abort();
  }
  for (const [pluginId, activation] of state.activeGenerations) {
    if (activation.disposed) continue;
    void runContentScriptDisposers(pluginId, activation, deps);
  }
}

export function createPluginFrontendReconcileScheduler(args: {
  run: () => Promise<void>;
  debounceMs?: number;
}): { schedule: () => void } {
  const debounceMs = args.debounceMs ?? 250;
  let inFlight = false;
  let queued = false;
  const execute = async (): Promise<void> => {
    if (inFlight) {
      queued = true;
      return;
    }
    inFlight = true;
    try {
      await args.run();
    } finally {
      inFlight = false;
      if (queued) {
        queued = false;
        void execute();
      }
    }
  };
  const scheduler = createDebouncedCallbackScheduler({
    debounceMs,
    maxWaitMs: debounceMs * 4,
    onFlush: () => void execute(),
  });
  return { schedule: () => scheduler.schedule() };
}

const state = createPluginFrontendReconcileState();
let bootPromise: Promise<void> | null = null;
let browserDiagnosticsSnapshot: ReadonlyMap<string, PluginFrontendDiagnostic> =
  new Map();
const browserDiagnosticsListeners = new Set<() => void>();

function publishLoadFailed(): void {
  setPluginFrontendLoadFailed(
    [...state.records.values()].some((record) => record.status !== "loaded"),
  );
}

function publishBrowserDiagnostics(): void {
  browserDiagnosticsSnapshot = new Map(state.diagnostics);
  publishLoadFailed();
  for (const listener of browserDiagnosticsListeners) listener();
}

const PLUGIN_SLOT_BATCH_MAX_HOLD_MS = 150;

const PLUGIN_FRONTEND_IMPORT_RETRY_DELAYS_MS = [500, 2_000];

const DEFERRED_INITIAL_GRACE_MS = 400;

function scheduleBrowserDeferredTurn(
  callback: () => void,
  isFirstTurn: boolean,
): () => void {
  let cancelled = false;
  let cancelIdle: (() => void) | null = null;
  let frameId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  const scheduleIdle = () => {
    if (cancelled) return;
    frameId = window.requestAnimationFrame(() => {
      frameId = null;
      if (cancelled) return;
      cancelIdle = requestBrowserIdle(() => {
        cancelIdle = null;
        if (cancelled) return;
        callback();
      });
    });
  };
  if (isFirstTurn) {
    timerId = setTimeout(() => {
      timerId = null;
      scheduleIdle();
    }, DEFERRED_INITIAL_GRACE_MS);
  } else {
    scheduleIdle();
  }
  return () => {
    cancelled = true;
    if (timerId !== null) clearTimeout(timerId);
    if (frameId !== null) window.cancelAnimationFrame(frameId);
    cancelIdle?.();
    cancelIdle = null;
  };
}

const browserReconcileDeps: PluginFrontendReconcileDeps = {
  fetchCandidates: () =>
    fetchFrontendCandidates(appQueryClient, "await-refresh"),
  importModule: (url) => import(/* @vite-ignore */ url),
  importRetryDelaysMs: PLUGIN_FRONTEND_IMPORT_RETRY_DELAYS_MS,
  applyCss: applyPluginCss,
  prefetchCss: prefetchPluginCss,
  prefetchModule: prefetchPluginModule,
  retainCss: retainPluginCss,
  priorityPluginIds: () => frontendPriorityPluginIds(window.location.pathname),
  restoredLazyParts: () =>
    restoredLazyParts(window.location.pathname, readStoredPanelTabs),
  whenScreenPainted: whenScreenPainted,
  isDeferredCandidate: (candidate) =>
    isDeferredPluginFrontendCandidate(candidate, window.location.pathname),
  scheduleDeferred: scheduleBrowserDeferredTurn,
  onPluginRegistered: (pluginId, registrations) => {
    rememberPluginBootTier(
      pluginId,
      hasShellChromeRegistrations(registrations),
    );
  },
  preloadRegisteredCss: preloadRegisteredPluginCss,
  resetCrashedSlots: resetCrashedPluginSlots,
  setRegistrations: setPluginSlotRegistrations,
  removeRegistrations: removePluginSlotRegistrations,
  setLoadingPlugins: setLoadingPluginFrontends,
  settlePluginLoad: settleLoadingPluginFrontend,
  beginSlotBatch: () =>
    beginPluginSlotBatch({ maxHoldMs: PLUGIN_SLOT_BATCH_MAX_HOLD_MS }),
  flushSlotBatch: flushPluginSlotChanges,
  warn: (message) => console.warn(message),
  diagnosticsChanged: publishBrowserDiagnostics,
};

export function getPluginFrontendDiagnostics(): ReadonlyMap<
  string,
  PluginFrontendDiagnostic
> {
  return browserDiagnosticsSnapshot;
}

export function subscribePluginFrontendDiagnostics(
  listener: () => void,
): () => void {
  browserDiagnosticsListeners.add(listener);
  return () => {
    browserDiagnosticsListeners.delete(listener);
  };
}

interface PluginFrontendPageLifecycleDeps {
  restore: () => void;
  discard: () => void;
}

export function createPluginFrontendPageLifecycle(
  deps: PluginFrontendPageLifecycleDeps,
): {
  onPageHide: (event: { persisted: boolean }) => void;
  onPageShow: (event: { persisted: boolean }) => void;
} {
  return {
    onPageHide(event) {
      if (event.persisted) return;
      deps.discard();
    },
    onPageShow(event) {
      if (!event.persisted) return;
      deps.restore();
    },
  };
}

export function promoteComposerPluginFrontend(): void {
  const composerProviderId = expectedComposerProviderId();
  if (composerProviderId === null) return;
  promoteDeferredPluginFrontends(state, {
    pluginIds: [composerProviderId],
    preloadRegisteredCss: preloadRegisteredPluginCss,
  });
}

export function promotePluginFrontendsForPathname(pathname: string): void {
  const routeOwner = getRouteOwnerPluginId(pathname);
  const composerProviderId = isComposerPriorityPathname(pathname)
    ? expectedComposerProviderId()
    : null;
  const restoredIds = restoredLazyParts(pathname, readStoredPanelTabs).flatMap(
    (part) => (part.kind === "info-tab" ? [] : [part.pluginId]),
  );
  const pluginIds = [
    ...new Set([
      ...(routeOwner === null ? [] : [routeOwner]),
      ...(composerProviderId === null ? [] : [composerProviderId]),
      ...restoredIds,
    ]),
  ];
  promoteDeferredPluginFrontends(state, {
    pluginIds,
    promoteSettings: isSettingsPathname(pathname),
    promoteAll: getThreadRouteThreadId(pathname) !== null,
    preloadRegisteredCss: preloadRegisteredPluginCss,
  });
}

type HistoryMethodKey = "pushState" | "replaceState";

function wrapHistoryMethod(
  history: History,
  method: HistoryMethodKey,
  onAfterCall: () => void,
): () => void {
  const previous = history[method];
  const hadOwnProperty = Object.prototype.hasOwnProperty.call(history, method);
  let active = true;
  const wrapped: History[HistoryMethodKey] = function (
    this: History,
    ...args: Parameters<History[HistoryMethodKey]>
  ) {
    const result = Reflect.apply(previous, this, args);
    if (active) {
      try {
        onAfterCall();
      } catch {}
    }
    return result;
  };
  history[method] = wrapped;
  return () => {
    if (!active) return;
    active = false;
    if (history[method] !== wrapped) return;
    if (
      !hadOwnProperty &&
      previous === Object.getPrototypeOf(history)?.[method]
    ) {
      delete (history as Partial<Record<HistoryMethodKey, unknown>>)[method];
    } else {
      history[method] = previous;
    }
  };
}

export function installPluginFrontendNavigationObserver(
  targetWindow: Window,
  onPathnameChange: (pathname: string) => void,
): () => void {
  let active = true;
  let lastPathname = targetWindow.location.pathname;
  const onPathnameMaybeChanged = () => {
    if (!active) return;
    const nextPathname = targetWindow.location.pathname;
    if (nextPathname === lastPathname) return;
    lastPathname = nextPathname;
    onPathnameChange(nextPathname);
  };
  targetWindow.addEventListener("popstate", onPathnameMaybeChanged);
  const unwrapPushState = wrapHistoryMethod(
    targetWindow.history,
    "pushState",
    onPathnameMaybeChanged,
  );
  const unwrapReplaceState = wrapHistoryMethod(
    targetWindow.history,
    "replaceState",
    onPathnameMaybeChanged,
  );
  return () => {
    if (!active) return;
    active = false;
    targetWindow.removeEventListener("popstate", onPathnameMaybeChanged);
    unwrapPushState();
    unwrapReplaceState();
  };
}

let disposePageLifecycle: (() => void) | null = null;

export function uninstallPluginFrontendPageLifecycle(): void {
  disposePageLifecycle?.();
  disposePageLifecycle = null;
}

function installPluginFrontendPageLifecycle(): void {
  if (disposePageLifecycle !== null) return;
  const lifecycle = createPluginFrontendPageLifecycle({
    restore: () => schedulePluginFrontendReconcile(),
    discard: () => discardPluginFrontends(state, browserReconcileDeps),
  });
  const onPageHide = (event: PageTransitionEvent) =>
    lifecycle.onPageHide(event);
  const onPageShow = (event: PageTransitionEvent) =>
    lifecycle.onPageShow(event);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  const disposeNavigation = installPluginFrontendNavigationObserver(
    window,
    promotePluginFrontendsForPathname,
  );
  disposePageLifecycle = () => {
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    disposeNavigation();
  };
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    uninstallPluginFrontendPageLifecycle();
  });
}

export function bootPluginFrontends(): Promise<void> {
  bootPromise ??= (async () => {
    installPluginRuntime();
    installPluginFrontendPageLifecycle();
    const restoredParts = browserReconcileDeps.restoredLazyParts();
    startRestoredCoreContributionParts(restoredParts);
    await reconcilePluginFrontends(state, {
      ...browserReconcileDeps,
      fetchCandidates: () =>
        fetchFrontendCandidates(appQueryClient, "reuse-cached"),
    });
    publishLoadFailed();
  })().catch((error: unknown) => {
    setPluginFrontendLoadFailed(true);
    console.warn(
      `plugin frontend boot failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  return bootPromise;
}

async function runLiveReconcile(): Promise<void> {
  try {
    await bootPromise;
    if (state.discarded) return;
    await markPluginShellSummaryStale({ queryClient: appQueryClient });
    await reconcilePluginFrontends(state, browserReconcileDeps, () =>
      setPluginFrontendReconcilePending(true),
    );
    publishLoadFailed();
  } catch (error) {
    console.warn(
      `plugin frontend reconcile failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    setPluginFrontendReconcilePending(false);
  }
}

let liveScheduler: { schedule: () => void } | null = null;

export function schedulePluginFrontendReconcile(): void {
  if (bootPromise === null) return;
  promoteDeferredPluginFrontends(state, { promoteAll: true });
  liveScheduler ??= createPluginFrontendReconcileScheduler({
    run: runLiveReconcile,
  });
  liveScheduler.schedule();
}
