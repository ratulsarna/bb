import type { PluginShellSummaryResponse } from "@bb/server-contract";
import type { Context, Hono } from "hono";

const SHELL_BOOT_PLUGIN_IDS = ["thread-list"] as const;
const ACTIVE_PRELOAD_STATUSES = new Set([
  "running",
  "needs-configuration",
  "degraded",
]);
const PLUGIN_PANEL_PATH_PATTERN = /^\/plugins\/([^/]+)\/[^/]+(?:\/|$)/u;
const SETTINGS_PLUGIN_PATH_PATTERN = /^\/settings\/plugins\/([^/]+)\/?$/u;

type ExtraShellHeadRenderer = (context: Context) => string;

const extraShellHeadRenderers = new WeakMap<Hono, ExtraShellHeadRenderer>();

export function bindAppShellExtraHead(
  app: Hono,
  renderExtraHead: ExtraShellHeadRenderer,
): void {
  extraShellHeadRenderers.set(app, renderExtraHead);
}

export function renderAppShellExtraHead(app: Hono, context: Context): string {
  return extraShellHeadRenderers.get(app)?.(context) ?? "";
}

function decodeRouteSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

export function getRoutePreloadPluginId(pathname: string): string | null {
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

export function priorityPreloadPluginIdsForPath(pathname: string): string[] {
  const routePluginId = getRoutePreloadPluginId(pathname);
  if (routePluginId === null) {
    return [...SHELL_BOOT_PLUGIN_IDS];
  }
  return [...new Set([routePluginId, ...SHELL_BOOT_PLUGIN_IDS])];
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/"/gu, "&quot;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

function isSafeRelativeAssetUrl(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//");
}

export function renderPriorityPluginPreloadLinks(
  summary: PluginShellSummaryResponse,
  pathname: string,
): string {
  const priorityIds = priorityPreloadPluginIdsForPath(pathname);
  const byId = new Map(summary.plugins.map((plugin) => [plugin.id, plugin]));
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const pluginId of priorityIds) {
    const plugin = byId.get(pluginId);
    if (
      plugin === undefined ||
      !plugin.enabled ||
      !ACTIVE_PRELOAD_STATUSES.has(plugin.status)
    ) {
      continue;
    }
    const bundle = plugin.app.bundle;
    if (bundle === null || !bundle.compatible) {
      continue;
    }
    for (const url of [bundle.jsUrl, ...bundle.staticChunkUrls]) {
      if (!isSafeRelativeAssetUrl(url) || seen.has(url)) continue;
      seen.add(url);
      urls.push(url);
    }
  }

  return urls
    .map(
      (url) =>
        `<link rel="preload" as="script" crossorigin fetchpriority="low" href="${escapeHtmlAttribute(url)}">`,
    )
    .join("");
}
