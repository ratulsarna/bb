import { getLocalStorage } from "@/lib/browser-storage";

export const PLUGINS_BROWSE_PANEL_STATE_ID = "plugins-browse";

const LEGACY_PLUGIN_WORKSPACE_STORAGE_KEY = "bb.plugins.workspace.tabs";
const MAX_LEGACY_PLUGIN_TABS = 100;

export interface LegacyPluginWorkspaceTabs {
  detailKeys: readonly string[];
  activeDetailKey: string | null;
}

function parseLegacyPluginWorkspace(
  value: unknown,
): { tabs: string[]; activePluginId: string | null } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const rawTabs = Reflect.get(value, "tabs");
  const activePluginId = Reflect.get(value, "activePluginId");
  if (
    !Array.isArray(rawTabs) ||
    rawTabs.length > MAX_LEGACY_PLUGIN_TABS ||
    (activePluginId !== null && typeof activePluginId !== "string")
  ) {
    return null;
  }
  const tabs: string[] = [];
  for (const tab of rawTabs) {
    if (typeof tab !== "string" || tab.length === 0) return null;
    tabs.push(tab);
  }
  return { tabs, activePluginId };
}

export function takeLegacyPluginWorkspaceTabs(): LegacyPluginWorkspaceTabs | null {
  const storage = getLocalStorage();
  const stored = storage?.getItem(LEGACY_PLUGIN_WORKSPACE_STORAGE_KEY) ?? null;
  if (storage === null || stored === null) return null;
  storage.removeItem(LEGACY_PLUGIN_WORKSPACE_STORAGE_KEY);
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return null;
  }
  const parsed = parseLegacyPluginWorkspace(value);
  if (parsed === null) return null;
  const detailKeys = [...new Set(parsed.tabs)];
  const activeDetailKey = parsed.activePluginId;
  return {
    detailKeys,
    activeDetailKey:
      activeDetailKey !== null && detailKeys.includes(activeDetailKey)
        ? activeDetailKey
        : null,
  };
}
