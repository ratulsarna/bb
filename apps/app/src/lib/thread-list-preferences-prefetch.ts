const APP_SHELL_PLUGIN_LIST_ID = "bb-plugin-list";
const THREAD_LIST_PLUGIN_ID = "thread-list";
const THREAD_LIST_PREFS_PREFETCH_SYMBOL = Symbol.for(
  "bb.thread-list.preferencesPrefetch",
);
const ACTIVE_STATUSES = new Set(["running", "needs-configuration", "degraded"]);

interface PrefetchedPreferencesEntry {
  pluginId: string;
  promise: Promise<unknown>;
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

function hasActiveThreadListPlugin(doc: Document): boolean {
  const element = doc.getElementById(APP_SHELL_PLUGIN_LIST_ID);
  if (element === null) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(element.textContent ?? "");
  } catch {
    return false;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) return false;
  for (const plugin of parsed.plugins) {
    if (!isRecord(plugin)) continue;
    if (plugin.id !== THREAD_LIST_PLUGIN_ID) continue;
    if (plugin.enabled !== true) return false;
    if (
      typeof plugin.status !== "string" ||
      !ACTIVE_STATUSES.has(plugin.status)
    ) {
      return false;
    }
    const app = plugin.app;
    if (!isRecord(app) || !isRecord(app.bundle)) return false;
    return app.bundle.compatible !== false;
  }
  return false;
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
  if (!hasActiveThreadListPlugin(doc)) return false;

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
