import { z } from "zod";
import {
  builtInPaletteCodeThemes,
  stampRegisteredThemeName,
} from "./code-theme-defaults.js";
import { draculaLightCodeTheme } from "./code-themes/dracula-light.js";
import { nordLightCodeTheme } from "./code-themes/nord-light.js";
import { jsonObjectSchema, type JsonObject } from "./json-value.js";

export {
  CUSTOM_CODE_THEME_JSON_MAX_LENGTH,
  DEFAULT_CODE_THEME_DARK,
  DEFAULT_CODE_THEME_LIGHT,
  builtInPaletteCodeThemes,
  defaultResolvedCodeTheme,
  formatRegisteredCodeThemeName,
  isCodeThemeFilePath,
  stampRegisteredThemeName,
} from "./code-theme-defaults.js";

export const codeThemeNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/,
    "Code theme names may use letters, digits, '.', '_', ':', and '-' and cannot start with '.'",
  );

const codeThemePairSchema = z
  .object({
    dark: codeThemeNameSchema,
    light: codeThemeNameSchema,
  })
  .strict();
export type CodeThemePair = z.infer<typeof codeThemePairSchema>;

const vscodeThemeJsonSchema = jsonObjectSchema.refine(
  (value) => typeof value.name === "string" && value.name.length > 0,
  { message: "Code theme JSON must include a non-empty name" },
);
type VscodeThemeJson = JsonObject & { name: string };

export const resolvedCodeThemeSchema = z
  .object({
    dark: codeThemeNameSchema,
    light: codeThemeNameSchema,
    files: z.record(z.string(), jsonObjectSchema),
  })
  .strict();
export type ResolvedCodeTheme = z.infer<typeof resolvedCodeThemeSchema>;

export const uiCodeThemeDeclarationSchema = z
  .object({
    dark: z.string().min(1).max(256).optional(),
    light: z.string().min(1).max(256).optional(),
  })
  .strict();
export type UiCodeThemeDeclaration = z.infer<
  typeof uiCodeThemeDeclarationSchema
>;

export interface DeclaredCodeThemeSlot {
  name: string;
  file?: JsonObject;
}

export interface DeclaredCodeTheme {
  dark?: DeclaredCodeThemeSlot;
  light?: DeclaredCodeThemeSlot;
}

const VSCODE_THEME_JSON_MAX_DEPTH = 32;

function jsonDepthExceeds(value: unknown, maxDepth: number): boolean {
  const visit = (node: unknown, depth: number): boolean => {
    if (depth > maxDepth) return true;
    if (node === null || typeof node !== "object") return false;
    if (Array.isArray(node)) {
      return node.some((entry) => visit(entry, depth + 1));
    }
    return Object.values(node).some((entry) => visit(entry, depth + 1));
  };
  return visit(value, 0);
}

export function parseVscodeThemeJson(value: unknown): VscodeThemeJson | null {
  try {
    if (jsonDepthExceeds(value, VSCODE_THEME_JSON_MAX_DEPTH)) return null;
    const parsed = vscodeThemeJsonSchema.safeParse(value);
    if (!parsed.success) return null;
    return parsed.data as VscodeThemeJson;
  } catch {
    return null;
  }
}

function paletteCodeThemeFallback(paletteId: string): CodeThemePair {
  if (Object.hasOwn(builtInPaletteCodeThemes, paletteId)) {
    return builtInPaletteCodeThemes[
      paletteId as keyof typeof builtInPaletteCodeThemes
    ];
  }
  return builtInPaletteCodeThemes.default;
}

const builtInPaletteCodeThemeFiles: Partial<
  Record<keyof typeof builtInPaletteCodeThemes, Record<string, JsonObject>>
> = {
  nord: { "bb:nord:light": nordLightCodeTheme },
  dracula: { "bb:dracula:light": draculaLightCodeTheme },
};

export function resolveCodeTheme(
  declared: DeclaredCodeTheme | null,
  paletteId = "default",
): ResolvedCodeTheme {
  const fallback = paletteCodeThemeFallback(paletteId);
  const dark = declared?.dark?.name ?? fallback.dark;
  const light = declared?.light?.name ?? fallback.light;
  const files: Record<string, JsonObject> = {};
  const builtInFiles =
    paletteId in builtInPaletteCodeThemeFiles
      ? builtInPaletteCodeThemeFiles[
          paletteId as keyof typeof builtInPaletteCodeThemeFiles
        ]
      : undefined;
  if (builtInFiles !== undefined) {
    for (const [name, file] of Object.entries(builtInFiles)) {
      if (name === dark || name === light) {
        files[name] = stampRegisteredThemeName(name, file);
      }
    }
  }
  if (declared?.dark?.file !== undefined) {
    files[dark] = stampRegisteredThemeName(dark, declared.dark.file);
  }
  if (declared?.light?.file !== undefined) {
    files[light] = stampRegisteredThemeName(light, declared.light.file);
  }
  return { dark, light, files };
}
