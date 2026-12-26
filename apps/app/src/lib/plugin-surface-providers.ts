import { useEffect } from "react";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { usePluginFrontendBootComplete } from "@/lib/plugin-frontend-boot-state";
import {
  getPluginPanelRoutePluginId,
  getRouteOwnerPluginId,
  isToolsRoutePath,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";

const PLUGIN_SURFACES = [
  "composer",
  "thread-list",
  "sidebar-navigation",
  "thread-panel-tab",
] as const;

const NON_COMPOSER_SURFACES: readonly PluginSurface[] = [
  "thread-list",
  "sidebar-navigation",
  "thread-panel-tab",
];

export type PluginSurface = (typeof PLUGIN_SURFACES)[number];

const DEFAULT_SURFACE_PROVIDERS: Record<PluginSurface, string | null> = {
  composer: "bb--composer",
  "thread-list": "thread-list",
  "sidebar-navigation": "navigation",
  "thread-panel-tab": null,
};

const surfaceProviderCache = createLastKnownCache({
  prefix: "bb.plugin-surface-provider",
  version: "2",
  schema: z.object({ pluginId: z.string().min(1).nullable() }),
});

function expectedSurfaceProviderId(surface: PluginSurface): string | null {
  const remembered = surfaceProviderCache.read(
    surfaceProviderCache.key(surface),
  );
  return remembered === null
    ? DEFAULT_SURFACE_PROVIDERS[surface]
    : remembered.pluginId;
}

export function expectedComposerProviderId(): string | null {
  return expectedSurfaceProviderId("composer");
}

export function isComposerPriorityPathname(pathname: string): boolean {
  if (getPluginPanelRoutePluginId(pathname) !== null) return false;
  if (
    pathname === SETTINGS_ROUTE_PATH ||
    pathname.startsWith(`${SETTINGS_ROUTE_PATH}/`)
  ) {
    return false;
  }
  if (isToolsRoutePath(pathname)) return false;
  return true;
}

export function expectedSurfaceProviderIds(
  surfaces: readonly PluginSurface[] = PLUGIN_SURFACES,
): string[] {
  const ids = surfaces.flatMap((surface) => {
    const pluginId = expectedSurfaceProviderId(surface);
    return pluginId === null ? [] : [pluginId];
  });
  return [...new Set(ids)];
}

export function frontendPriorityPluginIds(pathname: string): string[] {
  const routePluginId = getRouteOwnerPluginId(pathname);
  const surfaces = isComposerPriorityPathname(pathname)
    ? PLUGIN_SURFACES
    : NON_COMPOSER_SURFACES;
  return [
    ...new Set([
      ...(routePluginId === null ? [] : [routePluginId]),
      ...expectedSurfaceProviderIds(surfaces),
    ]),
  ];
}

export function useRememberSurfaceProvider(
  surface: PluginSurface,
  pluginId: string | null,
): void {
  const bootComplete = usePluginFrontendBootComplete();
  useEffect(() => {
    if (pluginId === null && !bootComplete) return;
    const key = surfaceProviderCache.key(surface);
    if (surfaceProviderCache.read(key)?.pluginId !== pluginId) {
      surfaceProviderCache.write(key, { pluginId });
    }
  }, [bootComplete, pluginId, surface]);
}
