import type { AppTheme } from "./app-theme.js";
import { defaultResolvedCodeTheme } from "./code-theme-defaults.js";

export const BUILTIN_THEME_IDS = [
  "default",
  "nord",
  "dracula",
  "solarized",
  "gruvbox",
  "catppuccin",
] as const;
export type BuiltInThemeId = (typeof BUILTIN_THEME_IDS)[number];

interface BuiltInThemeMeta {
  id: BuiltInThemeId;
  name: string;
  description: string;
}

export const builtInThemes: readonly BuiltInThemeMeta[] = [
  { id: "default", name: "Default", description: "The standard bb look" },
  { id: "nord", name: "Nord", description: "Cool, muted arctic blues" },
  {
    id: "dracula",
    name: "Dracula",
    description: "Dark, high-contrast purple and pink",
  },
  {
    id: "solarized",
    name: "Solarized",
    description: "Balanced light and dark (Schoonover palette)",
  },
  { id: "gruvbox", name: "Gruvbox", description: "Warm retro earth tones" },
  {
    id: "catppuccin",
    name: "Catppuccin",
    description: "Soothing pastel — Latte light, Mocha dark",
  },
];

export function isBuiltInThemeId(id: string): id is BuiltInThemeId {
  return (BUILTIN_THEME_IDS as readonly string[]).includes(id);
}

export const CUSTOM_THEME_CSS_MAX_LENGTH = 256_000;

export const FAVICON_COLORS = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
export type FaviconColor = (typeof FAVICON_COLORS)[number];

export type FaviconColorPreference = "default" | FaviconColor;

export const defaultFaviconColor: FaviconColorPreference = "default";

const FAVICON_COLOR_PREFERENCES: ReadonlySet<string> = new Set([
  "default",
  ...FAVICON_COLORS,
]);

export function isFaviconColorPreference(
  value: unknown,
): value is FaviconColorPreference {
  return typeof value === "string" && FAVICON_COLOR_PREFERENCES.has(value);
}

const PLUGIN_THEME_ID_PREFIX = "plugin:";

export function formatPluginThemeId(pluginId: string, themeId: string): string {
  return `${PLUGIN_THEME_ID_PREFIX}${pluginId}:${themeId}`;
}

export const defaultAppTheme: AppTheme = {
  themeId: "default",
  customCss: null,
  faviconColor: defaultFaviconColor,
  resolvedCodeTheme: defaultResolvedCodeTheme,
};
