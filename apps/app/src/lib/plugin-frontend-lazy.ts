import { requestToaster } from "@/components/ui/app-toast-runtime";
import { getRouteOwnerPluginId } from "./route-paths";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendLoadingDeadlineReached,
  markPluginFrontendsSettled,
  setPluginFrontendLoadFailed,
} from "./plugin-frontend-boot-state";
import type { PrebootedPluginFrontendEntry } from "./plugin-frontend-boot";

type PluginFrontendModule = typeof import("./plugin-frontend");
type PluginFrontendBootModule = typeof import("./plugin-frontend-boot");

export const PLUGIN_FRONTEND_LOADING_DEADLINE_MS = 3_000;
const PLUGIN_FRONTEND_BOOT_YIELD_MAX_MS = 3_500;
const SLOW_BOOT_SCRIPT_MS = 700;

export function createRetryingModuleLoader<T>(
  load: () => Promise<T>,
): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

const loadPluginFrontendBoot =
  createRetryingModuleLoader<PluginFrontendBootModule>(
    () => import("./plugin-frontend-boot"),
  );

const loadPluginFrontend = createRetryingModuleLoader<PluginFrontendModule>(
  () => import("./plugin-frontend"),
);

export function shouldEagerlyLoadFullPluginFrontend(pathname: string): boolean {
  if (getRouteOwnerPluginId(pathname) !== null) return true;
  return (
    pathname === "/plugins" ||
    pathname.startsWith("/plugins/") ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/tools" ||
    pathname.startsWith("/tools/")
  );
}

let cachedSlowBootNetwork: boolean | null = null;

export function isSlowBootNetwork(): boolean {
  if (cachedSlowBootNetwork !== null) return cachedSlowBootNetwork;
  if (typeof performance === "undefined") {
    cachedSlowBootNetwork = false;
    return false;
  }
  const entries = performance.getEntriesByType(
    "resource",
  ) as PerformanceResourceTiming[];
  let maxBootScriptMs = 0;
  let sawBootScript = false;
  for (const entry of entries) {
    if (
      entry.initiatorType !== "script" &&
      !entry.name.endsWith(".js") &&
      !entry.name.includes(".js?")
    ) {
      continue;
    }
    sawBootScript = true;
    if (entry.transferSize === 0 && entry.decodedBodySize > 0) {
      continue;
    }
    const start =
      entry.requestStart > 0 ? entry.requestStart : entry.fetchStart;
    const duration = Math.max(0, entry.responseEnd - start);
    if (duration > maxBootScriptMs) maxBootScriptMs = duration;
  }
  cachedSlowBootNetwork =
    sawBootScript && maxBootScriptMs >= SLOW_BOOT_SCRIPT_MS;
  return cachedSlowBootNetwork;
}

let bootReadyPromise: Promise<void> | null = null;
let resolveBootReady: (() => void) | null = null;
let bootReadyTimeout: ReturnType<typeof setTimeout> | null = null;
let bootReadySettled = false;

function beginSidebarBootYieldWindow(): void {
  if (bootReadySettled || bootReadyPromise !== null) return;
  bootReadyPromise = new Promise<void>((resolve) => {
    resolveBootReady = resolve;
  });
  bootReadyTimeout = setTimeout(
    markSidebarBootReady,
    PLUGIN_FRONTEND_BOOT_YIELD_MAX_MS,
  );
}

function markSidebarBootReady(): void {
  bootReadySettled = true;
  if (bootReadyTimeout !== null) {
    clearTimeout(bootReadyTimeout);
    bootReadyTimeout = null;
  }
  const resolve = resolveBootReady;
  resolveBootReady = null;
  bootReadyPromise = null;
  resolve?.();
}

export function isPluginFrontendBootReady(): boolean {
  return bootReadySettled || bootReadyPromise === null;
}

export function waitForPluginFrontendBootReady(): Promise<void> {
  if (bootReadySettled || bootReadyPromise === null) {
    return Promise.resolve();
  }
  return bootReadyPromise;
}

export function preloadPluginFrontend(): void {
  const pathname =
    typeof window === "undefined" ? "/" : window.location.pathname;
  if (shouldEagerlyLoadFullPluginFrontend(pathname) || !isSlowBootNetwork()) {
    markSidebarBootReady();
    void loadPluginFrontend().catch(() => {});
    return;
  }
  beginSidebarBootYieldWindow();
  void loadPluginFrontendBoot().catch(() => {
    markSidebarBootReady();
  });
}

let bootRequested = false;
let reconcileRequestedBeforeBoot = false;
let bootFailedInFastPath = false;
let fullHydrationPromise: Promise<PluginFrontendModule> | null = null;

async function ensureFullPluginFrontend(
  bootModule: PluginFrontendBootModule | null,
  adopted: readonly PrebootedPluginFrontendEntry[],
): Promise<PluginFrontendModule> {
  fullHydrationPromise ??= (async () => {
    const pluginFrontend = await loadPluginFrontend();
    const fullRuntime = pluginFrontend.installPluginRuntime();
    if (bootModule !== null) {
      bootModule.hydrateBootPluginSdkApp(
        fullRuntime.pluginSdkApp as unknown as Record<string, unknown>,
      );
    }
    if (adopted.length > 0) {
      pluginFrontend.adoptPrebootedPluginFrontends(adopted);
    }
    return pluginFrontend;
  })().catch((error: unknown) => {
    fullHydrationPromise = null;
    throw error;
  });
  const pluginFrontend = await fullHydrationPromise;
  if (bootModule !== null) {
    bootModule.hydrateBootPluginSdkApp(
      pluginFrontend.installPluginRuntime().pluginSdkApp as unknown as Record<
        string,
        unknown
      >,
    );
  }
  if (adopted.length > 0) {
    pluginFrontend.adoptPrebootedPluginFrontends(adopted);
  }
  return pluginFrontend;
}

export async function bootPluginFrontends(): Promise<void> {
  if (!bootRequested) {
    setTimeout(
      markPluginFrontendLoadingDeadlineReached,
      PLUGIN_FRONTEND_LOADING_DEADLINE_MS,
    );
  }
  bootRequested = true;
  bootFailedInFastPath = false;
  markPluginFrontendBootStarted();
  const pathname =
    typeof window === "undefined" ? "/" : window.location.pathname;
  try {
    if (shouldEagerlyLoadFullPluginFrontend(pathname) || !isSlowBootNetwork()) {
      markSidebarBootReady();
      requestToaster();
      const pluginFrontend = await ensureFullPluginFrontend(null, []);
      await pluginFrontend.bootPluginFrontends();
      if (reconcileRequestedBeforeBoot) {
        reconcileRequestedBeforeBoot = false;
        pluginFrontend.schedulePluginFrontendReconcile();
      }
      return;
    }

    beginSidebarBootYieldWindow();
    const bootModule = await loadPluginFrontendBoot();
    let bootResult;
    try {
      bootResult = await bootModule.bootPrioritySidebarPlugins({
        requestFullRuntime: async () => {
          await ensureFullPluginFrontend(bootModule, []);
        },
        onPrimarySidebarModuleImported: () => {
          void loadPluginFrontend().catch(() => {});
        },
      });
    } finally {
      markSidebarBootReady();
      requestToaster();
    }

    if (bootResult.fetchFailed) {
      bootFailedInFastPath = true;
      setPluginFrontendLoadFailed(true);
      return;
    }

    const pluginFrontend = await ensureFullPluginFrontend(
      bootModule,
      bootResult.adopted,
    );
    await pluginFrontend.bootPluginFrontends();
    if (reconcileRequestedBeforeBoot) {
      reconcileRequestedBeforeBoot = false;
      pluginFrontend.schedulePluginFrontendReconcile();
    }
  } catch (error) {
    markSidebarBootReady();
    requestToaster();
    setPluginFrontendLoadFailed(true);
    console.warn(
      `plugin runtime load failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    markSidebarBootReady();
    markPluginFrontendsSettled();
  }
}

export function schedulePluginFrontendReconcile(): void {
  if (!bootRequested) {
    reconcileRequestedBeforeBoot = true;
    return;
  }
  void (async () => {
    try {
      const retryAfterFastPathFailure = bootFailedInFastPath;
      bootFailedInFastPath = false;
      const pluginFrontend = await ensureFullPluginFrontend(null, []);
      await pluginFrontend.bootPluginFrontends();
      if (!retryAfterFastPathFailure) {
        pluginFrontend.schedulePluginFrontendReconcile();
      }
    } catch {}
  })();
}

export function resetPluginFrontendLazyStateForTest(): void {
  bootRequested = false;
  reconcileRequestedBeforeBoot = false;
  bootFailedInFastPath = false;
  cachedSlowBootNetwork = null;
  fullHydrationPromise = null;
  if (bootReadyTimeout !== null) {
    clearTimeout(bootReadyTimeout);
    bootReadyTimeout = null;
  }
  bootReadyPromise = null;
  resolveBootReady = null;
  bootReadySettled = false;
}
