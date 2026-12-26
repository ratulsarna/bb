import { z } from "zod";
import {
  CUSTOM_THEME_CSS_MAX_LENGTH,
  FAVICON_COLORS,
  isBuiltInThemeId,
} from "./app-theme-defaults.js";
import {
  defaultResolvedCodeTheme,
  resolvedCodeThemeSchema,
} from "./code-theme.js";

export {
  BUILTIN_THEME_IDS,
  CUSTOM_THEME_CSS_MAX_LENGTH,
  FAVICON_COLORS,
  builtInThemes,
  defaultAppTheme,
  defaultFaviconColor,
  formatPluginThemeId,
  isBuiltInThemeId,
  isFaviconColorPreference,
  type BuiltInThemeId,
  type FaviconColor,
  type FaviconColorPreference,
} from "./app-theme-defaults.js";

export const customThemeNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
    "Custom theme names may use letters, digits, '.', '_', and '-' and cannot start with '.'",
  )
  .refine((name) => name !== "." && name !== "..", "Invalid custom theme name")
  .refine(
    (name) => !isBuiltInThemeId(name),
    "Custom theme name collides with a built-in palette id",
  );

export const faviconColorPreferenceSchema = z.enum([
  "default",
  ...FAVICON_COLORS,
]);

export const appThemeSchema = z.object({
  themeId: z.string().min(1),
  customCss: z.string().max(CUSTOM_THEME_CSS_MAX_LENGTH).nullable(),
  faviconColor: faviconColorPreferenceSchema,
  resolvedCodeTheme: resolvedCodeThemeSchema.default(defaultResolvedCodeTheme),
});
export type AppTheme = z.infer<typeof appThemeSchema>;

export const pluginThemeMetaSchema = z.object({
  id: z.string().min(1),
  pluginId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable(),
});
export type PluginThemeMeta = z.infer<typeof pluginThemeMetaSchema>;

export const appThemeSelectionSchema = z.object({
  themeId: z.string().min(1),
  faviconColor: faviconColorPreferenceSchema,
});
export type AppThemeSelection = z.infer<typeof appThemeSelectionSchema>;
