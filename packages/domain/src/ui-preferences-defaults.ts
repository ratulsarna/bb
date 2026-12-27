import type { UiPreferenceValues } from "./ui-preferences.js";

export const UI_PREFERENCE_STRING_MAX_LENGTH = 1_024;
export const UI_PREFERENCE_LIST_MAX_LENGTH = 10_000;
export const UI_PREFERENCE_MAP_MAX_ENTRIES = 1_000;

export const UI_PREFERENCE_KEYS = [
  "sidebar.organizationMode",
  "sidebar.threadGrouping.environment",
  "sidebar.chronologicalSort",
  "sidebar.sortDirection",
  "sidebar.sectionOrder",
  "sidebar.manualSectionOrder",
  "sidebar.machineSectionOrder",
  "sidebar.hiddenGroups",
  "sidebar.footerOrder",
  "sidebar.hiddenFooterItems",
  "sidebar.pluginPanelOrder",
  "sidebar.visiblePluginPanels",
  "sidebar.navigationProvider",
  "sidebar.threadListProvider",
  "sidebar.updates.providerCli",
  "sidebar.updates.skipped",
  "composer.provider",
  "diff.provider",
  "sourceCode.provider",
  "threadHeader.titleProvider",
  "threadRail.outlineProvider",
  "fileOpener.byExtension",
  "fileOpener.byFilename",
  "codeFence.byLanguage",
  "messageDirective.byName",
  "infoPanel.collapsedSections",
  "threadContextCard.pinned",
  "threadContextCard.collapsedSections",
] as const;
export type UiPreferenceKey = (typeof UI_PREFERENCE_KEYS)[number];

const uiPreferenceKeySet: ReadonlySet<string> = new Set(UI_PREFERENCE_KEYS);

export function isUiPreferenceKey(value: string): value is UiPreferenceKey {
  return uiPreferenceKeySet.has(value);
}

export const defaultUiPreferences: UiPreferenceValues = {
  "sidebar.organizationMode": "chronological",
  "sidebar.threadGrouping.environment": "auto",
  "sidebar.chronologicalSort": "updated",
  "sidebar.sortDirection": "default",
  "sidebar.sectionOrder": ["pinned", "projects", "threads"],
  "sidebar.manualSectionOrder": ["pinned", "sections", "threads"],
  "sidebar.machineSectionOrder": ["pinned", "machines", "threads"],
  "sidebar.hiddenGroups": [],
  "sidebar.footerOrder": [],
  "sidebar.hiddenFooterItems": [],
  "sidebar.pluginPanelOrder": [],
  "sidebar.visiblePluginPanels": null,
  "sidebar.navigationProvider": "__automatic__",
  "sidebar.threadListProvider": "__automatic__",
  "sidebar.updates.providerCli": true,
  "sidebar.updates.skipped": [],
  "composer.provider": "__automatic__",
  "diff.provider": "__automatic__",
  "sourceCode.provider": "__automatic__",
  "threadHeader.titleProvider": "__automatic__",
  "threadRail.outlineProvider": "__automatic__",
  "fileOpener.byExtension": {},
  "fileOpener.byFilename": {},
  "codeFence.byLanguage": {},
  "messageDirective.byName": {},
  "threadContextCard.pinned": true,
  "threadContextCard.collapsedSections": [],
  "infoPanel.collapsedSections": [],
};

export function getUiPreferenceDefault<Key extends UiPreferenceKey>(
  key: Key,
): UiPreferenceValues[Key] {
  return defaultUiPreferences[key];
}

export function isValidUiPreferenceString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= UI_PREFERENCE_STRING_MAX_LENGTH
  );
}

export function isValidUiPreferencePickMap(
  value: unknown,
): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const entries = Object.entries(value);
  if (entries.length > UI_PREFERENCE_MAP_MAX_ENTRIES) {
    return false;
  }
  return entries.every(
    ([key, entryValue]) =>
      isValidUiPreferenceString(key) && isValidUiPreferenceString(entryValue),
  );
}
