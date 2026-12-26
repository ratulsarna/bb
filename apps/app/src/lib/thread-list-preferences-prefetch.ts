const APP_SHELL_PLUGIN_LIST_ID = "bb-plugin-list";
const THREAD_LIST_PLUGIN_ID = "thread-list";
const THREAD_LIST_PREFS_PREFETCH_SYMBOL = Symbol.for(
  "bb.thread-list.preferencesPrefetch",
);
const ACTIVE_STATUSES = new Set(["running", "needs-configuration", "degraded"]);
const PLUGIN_PANEL_PATH_PATTERN = /^\/plugins\/([^/]+)\/[^/]+(?:\/|$)/u;
const SETTINGS_PLUGIN_PATH_PATTERN = /^\/settings\/plugins\/([^/]+)\/?$/u;

interface PrefetchedPreferencesEntry {
  pluginId: string;
  promise: Promise<unknown>;
}

interface ActivePluginBundleInfo {
  id: string;
  jsUrl: string;
  staticChunkUrls: string[];
}

type PrefetchHost = typeof globalThis & {
  [THREAD_LIST_PREFS_PREFETCH_SYMBOL]?: PrefetchedPreferencesEntry;
};

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeRouteSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

export function isPluginOrSettingsRoutePath(pathname: string): boolean {
  return (
    pathname === "/plugins" ||
    pathname.startsWith("/plugins/") ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/")
  );
}

export function getBootPreloadRoutePluginId(pathname: string): string | null {
  const panelMatch = PLUGIN_PANEL_PATH_PATTERN.exec(pathname);
  if (panelMatch?.[1] !== undefined) {
    return decodeRouteSegment(panelMatch[1]);
  }
  const settingsMatch = SETTINGS_PLUGIN_PATH_PATTERN.exec(pathname);
  if (settingsMatch?.[1] !== undefined) {
    return decodeRouteSegment(settingsMatch[1]);
  }
  return null;
}

function isSafeRelativeAssetUrl(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//");
}

function readActivePluginBundles(
  doc: Document,
): Map<string, ActivePluginBundleInfo> {
  const bundles = new Map<string, ActivePluginBundleInfo>();
  const element = doc.getElementById(APP_SHELL_PLUGIN_LIST_ID);
  if (element === null) return bundles;
  let parsed: unknown;
  try {
    parsed = JSON.parse(element.textContent ?? "");
  } catch {
    return bundles;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) return bundles;
  for (const plugin of parsed.plugins) {
    if (!isRecord(plugin) || typeof plugin.id !== "string") continue;
    if (plugin.enabled !== true) continue;
    if (
      typeof plugin.status !== "string" ||
      !ACTIVE_STATUSES.has(plugin.status)
    ) {
      continue;
    }
    const app = plugin.app;
    if (!isRecord(app) || !isRecord(app.bundle)) continue;
    if (app.bundle.compatible === false) continue;
    const jsUrl = app.bundle.jsUrl;
    if (typeof jsUrl !== "string" || !isSafeRelativeAssetUrl(jsUrl)) continue;
    const staticChunkUrls = Array.isArray(app.bundle.staticChunkUrls)
      ? app.bundle.staticChunkUrls.filter(
          (url): url is string =>
            typeof url === "string" && isSafeRelativeAssetUrl(url),
        )
      : [];
    bundles.set(plugin.id, { id: plugin.id, jsUrl, staticChunkUrls });
  }
  return bundles;
}

function appendScriptPreload(doc: Document, url: string): void {
  if (doc.head === null) return;
  for (const existing of doc.head.querySelectorAll("link[href]")) {
    if (existing.getAttribute("href") === url) return;
  }
  const link = doc.createElement("link");
  link.rel = "preload";
  link.setAttribute("as", "script");
  link.crossOrigin = "anonymous";
  link.href = url;
  doc.head.appendChild(link);
}

export function prefetchPriorityBootPluginsFromAppShell(
  pathname: string,
  doc: Document | undefined = typeof document === "undefined"
    ? undefined
    : document,
): string[] {
  if (doc === undefined) return [];
  const bundles = readActivePluginBundles(doc);
  if (bundles.size === 0) return [];
  const routePluginId = getBootPreloadRoutePluginId(pathname);
  const targetIds = isPluginOrSettingsRoutePath(pathname)
    ? routePluginId === null
      ? []
      : [routePluginId]
    : [THREAD_LIST_PLUGIN_ID];
  const preloaded: string[] = [];
  const seen = new Set<string>();
  for (const pluginId of targetIds) {
    const bundle = bundles.get(pluginId);
    if (bundle === undefined) continue;
    for (const url of [bundle.jsUrl, ...bundle.staticChunkUrls]) {
      if (seen.has(url)) continue;
      seen.add(url);
      appendScriptPreload(doc, url);
      preloaded.push(url);
    }
  }
  return preloaded;
}

export function prefetchThreadListPreferencesFromAppShell(
  doc: Document | undefined = typeof document === "undefined"
    ? undefined
    : document,
  fetchImpl: FetchLike | undefined = typeof fetch === "undefined"
    ? undefined
    : fetch,
): boolean {
  if (doc === undefined || fetchImpl === undefined) return false;
  const host = globalThis as PrefetchHost;
  if (host[THREAD_LIST_PREFS_PREFETCH_SYMBOL] !== undefined) return false;
  if (!readActivePluginBundles(doc).has(THREAD_LIST_PLUGIN_ID)) return false;

  let request: Promise<Response>;
  try {
    request = fetchImpl(
      `/api/v1/plugins/${THREAD_LIST_PLUGIN_ID}/rpc/listPreferences`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "null",
      },
    );
  } catch {
    return false;
  }

  const promise = request
    .then(async (response): Promise<unknown> => {
      if (!response.ok) return null;
      const body: unknown = await response.json().catch(() => null);
      if (!isRecord(body) || body.ok !== true) return null;
      return body.result ?? null;
    })
    .catch(() => null);

  host[THREAD_LIST_PREFS_PREFETCH_SYMBOL] = {
    pluginId: THREAD_LIST_PLUGIN_ID,
    promise,
  };
  return true;
}

export function resetThreadListPreferencesPrefetchForTest(): void {
  const host = globalThis as PrefetchHost;
  delete host[THREAD_LIST_PREFS_PREFETCH_SYMBOL];
}
