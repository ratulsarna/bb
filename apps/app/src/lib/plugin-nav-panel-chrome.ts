import { useEffect, useMemo } from "react";
import { createLastKnownCache } from "@/lib/last-known-cache";
import {
  usePluginFrontendBootComplete,
  usePluginFrontendsSettled,
} from "@/lib/plugin-frontend-boot-state";
import {
  usePluginFrontendsSettledPredicate,
  usePluginSlotKind,
  type PluginNavPanelSlot,
} from "@/lib/plugin-slots";

export interface PluginNavPanelChrome {
  pluginId: string;
  id: string;
  path: string;
  title: string;
  icon: string;
  hideFromNavigation: boolean;
}

export interface PluginNavPanelChromeEntry {
  chrome: PluginNavPanelChrome;
  panel: PluginNavPanelSlot | null;
}

function parsePluginNavPanelChrome(
  value: unknown,
): PluginNavPanelChrome | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.pluginId !== "string" ||
    candidate.pluginId.length < 1 ||
    typeof candidate.id !== "string" ||
    candidate.id.length < 1 ||
    typeof candidate.path !== "string" ||
    candidate.path.length < 1 ||
    typeof candidate.title !== "string" ||
    typeof candidate.icon !== "string" ||
    typeof candidate.hideFromNavigation !== "boolean"
  ) {
    return null;
  }
  return {
    pluginId: candidate.pluginId,
    id: candidate.id,
    path: candidate.path,
    title: candidate.title,
    icon: candidate.icon,
    hideFromNavigation: candidate.hideFromNavigation,
  };
}

export function parsePluginNavPanelChromeList(
  value: unknown,
): PluginNavPanelChrome[] | null {
  if (!Array.isArray(value)) return null;
  const out: PluginNavPanelChrome[] = [];
  for (const item of value) {
    const parsed = parsePluginNavPanelChrome(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

const pluginNavPanelChromeListSchema = {
  safeParse(value: unknown) {
    const data = parsePluginNavPanelChromeList(value);
    return data === null
      ? { success: false as const }
      : { success: true as const, data };
  },
} as Parameters<
  typeof createLastKnownCache<PluginNavPanelChrome[]>
>[0]["schema"];

const chromeCache = createLastKnownCache<PluginNavPanelChrome[]>({
  prefix: "bb.plugin-nav-panels",
  version: "2",
  schema: pluginNavPanelChromeListSchema,
});
const CHROME_CACHE_KEY = chromeCache.key("all");

function pluginNavPanelChromeOf(
  panel: PluginNavPanelSlot,
): PluginNavPanelChrome {
  return {
    pluginId: panel.pluginId,
    id: panel.id,
    path: panel.path,
    title: panel.title,
    icon: panel.icon,
    hideFromNavigation: panel.experimental_hideFromNavigation === true,
  };
}

function chromeKey(chrome: Pick<PluginNavPanelChrome, "pluginId" | "id">) {
  return `${chrome.pluginId}/${chrome.id}`;
}

export function readLastKnownPluginNavPanelChrome(): PluginNavPanelChrome[] {
  return chromeCache.read(CHROME_CACHE_KEY) ?? [];
}

export function writeLastKnownPluginNavPanelChrome(
  chrome: readonly PluginNavPanelChrome[],
): void {
  chromeCache.write(CHROME_CACHE_KEY, [...chrome]);
}

export function readRememberedPluginNavPanelChrome(
  settled: boolean,
): PluginNavPanelChrome[] {
  return settled ? [] : readLastKnownPluginNavPanelChrome();
}

export function mergePluginNavPanelChrome(
  remembered: readonly PluginNavPanelChrome[],
  navPanels: readonly PluginNavPanelSlot[],
  isPluginSettled: (pluginId: string) => boolean,
): PluginNavPanelChromeEntry[] {
  const live = navPanels.map((panel) => ({
    chrome: pluginNavPanelChromeOf(panel),
    panel,
  }));
  if (remembered.length === 0) return live;
  const liveByKey = new Map(
    live.map((entry) => [chromeKey(entry.chrome), entry]),
  );
  const entries = remembered.flatMap((chrome): PluginNavPanelChromeEntry[] => {
    const live = liveByKey.get(chromeKey(chrome));
    if (live !== undefined) return [live];
    return isPluginSettled(chrome.pluginId) ? [] : [{ chrome, panel: null }];
  });
  const rememberedKeys = new Set(remembered.map(chromeKey));
  for (const entry of live) {
    if (!rememberedKeys.has(chromeKey(entry.chrome))) entries.push(entry);
  }
  return entries;
}

export function rememberPluginNavPanelChrome(
  bootComplete: boolean,
  navPanels: readonly PluginNavPanelSlot[],
): void {
  if (!bootComplete) return;
  writeLastKnownPluginNavPanelChrome(navPanels.map(pluginNavPanelChromeOf));
}

export function usePluginNavPanelChrome(): PluginNavPanelChromeEntry[] {
  const settled = usePluginFrontendsSettled();
  const navPanels = usePluginSlotKind("navPanels");
  const remembered = useMemo(
    () => readRememberedPluginNavPanelChrome(settled),
    [settled],
  );
  const pendingRememberedPluginIds = useMemo(() => {
    if (remembered.length === 0) return [];
    const liveKeys = new Set(
      navPanels.map((panel) => chromeKey(pluginNavPanelChromeOf(panel))),
    );
    const pending: string[] = [];
    for (const chrome of remembered) {
      if (!liveKeys.has(chromeKey(chrome))) {
        pending.push(chrome.pluginId);
      }
    }
    return pending;
  }, [navPanels, remembered]);
  const isPluginSettled = usePluginFrontendsSettledPredicate(
    pendingRememberedPluginIds,
  );
  return useMemo(
    () => mergePluginNavPanelChrome(remembered, navPanels, isPluginSettled),
    [isPluginSettled, navPanels, remembered],
  );
}

export function useRememberPluginNavPanelChrome(): void {
  const bootComplete = usePluginFrontendBootComplete();
  const navPanels = usePluginSlotKind("navPanels");
  useEffect(() => {
    rememberPluginNavPanelChrome(bootComplete, navPanels);
  }, [navPanels, bootComplete]);
}
