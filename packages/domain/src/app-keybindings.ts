import { z } from "zod";
import {
  APP_COMMAND_IDS,
  KEYBOARD_PLATFORMS,
  isPluginCommandId,
} from "./app-keybindings-helpers.js";

export {
  APP_COMMAND_IDS,
  KEYBOARD_PLATFORMS,
  PANE_DIRECTION_APP_COMMAND_IDS,
  PANE_FOCUS_APP_COMMAND_IDS,
  QUESTION_ACTION_APP_COMMAND_IDS,
  QUESTION_SELECT_APP_COMMAND_IDS,
  THREAD_JUMP_APP_COMMAND_IDS,
  applyAppKeybindingOverrides,
  findAppKeybindingOverride,
  isAppKeybindingAvailableForClient,
  isMacKeyboardPlatform,
  isPluginCommandId,
  keyboardPlatform,
  matchesAppShortcut,
  matchesAppShortcutKey,
  normalizeAppShortcutInputKey,
  parsePluginCommandId,
  pluginCommandId,
  type AppShortcutInput,
  type KeyboardPlatform,
  type PluginCommandId,
} from "./app-keybindings-helpers.js";

export const appCommandIdSchema = z.enum(APP_COMMAND_IDS);
export type AppCommandId = z.infer<typeof appCommandIdSchema>;

export const pluginCommandIdSchema = z
  .templateLiteral(["plugin:", z.string(), "/", z.string()])
  .refine((id) => isPluginCommandId(id), "Invalid plugin command ID");
export const keyboardCommandIdSchema = z.union([
  appCommandIdSchema,
  pluginCommandIdSchema,
]);
export type KeyboardCommandId = z.infer<typeof keyboardCommandIdSchema>;

const APP_COMMAND_CONTEXT_KEYS = [
  "mainSurface",
  "modalOpen",
  "editableFocus",
  "terminalFocus",
  "browserFocus",
  "modelPickerOpen",
  "questionOpen",
  "questionFocus",
  "promptAvailable",
  "pluginPage",
  "settingsPage",
  "splitActive",
  "webSurface",
  "macPlatform",
  "windowsPlatform",
  "linuxPlatform",
] as const;

const appCommandContextKeySchema = z.enum(APP_COMMAND_CONTEXT_KEYS);
export type AppCommandContextKey = z.infer<typeof appCommandContextKeySchema>;
export type AppCommandContext = Record<AppCommandContextKey, boolean>;

export const appShortcutSchema = z
  .object({
    key: z.string().min(1).max(32),
    mod: z.boolean(),
    meta: z.boolean(),
    control: z.boolean(),
    alt: z.boolean(),
    shift: z.boolean(),
  })
  .strict();
export type AppShortcut = z.infer<typeof appShortcutSchema>;

export const keyboardPlatformSchema = z.enum(KEYBOARD_PLATFORMS);

const appCommandWhenSchema = z
  .object({
    all: z.array(appCommandContextKeySchema),
    none: z.array(appCommandContextKeySchema),
  })
  .strict();

export const appKeybindingSchema = z
  .object({
    command: keyboardCommandIdSchema,
    desktopOnly: z.boolean(),
    shortcut: appShortcutSchema,
    when: appCommandWhenSchema,
  })
  .strict();
export type AppKeybinding = z.infer<typeof appKeybindingSchema>;

const appDefaultKeybindingSchema = appKeybindingSchema.extend({
  shortcut: appShortcutSchema.nullable(),
});
export type AppDefaultKeybinding = z.infer<typeof appDefaultKeybindingSchema>;

export const appKeybindingsSchema = z.array(appKeybindingSchema).max(1024);
export type AppKeybindings = z.infer<typeof appKeybindingsSchema>;

export const appDefaultKeybindingsSchema = z
  .array(appDefaultKeybindingSchema)
  .max(256);
export type AppDefaultKeybindings = z.infer<typeof appDefaultKeybindingsSchema>;

const appKeybindingOverrideSchema = z
  .object({
    command: keyboardCommandIdSchema,
    shortcut: appShortcutSchema.nullable(),
    platform: keyboardPlatformSchema.optional(),
  })
  .strict();

export const appKeybindingOverridesSchema = z
  .array(appKeybindingOverrideSchema)
  .max(1024)
  .superRefine((overrides, context) => {
    const seen = new Set<string>();
    for (const [index, override] of overrides.entries()) {
      const key = `${override.command}:${override.platform ?? "all"}`;
      if (seen.has(key)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate override for ${override.command}`,
          path: [index, "command"],
        });
      }
      seen.add(key);
    }
  });
export type AppKeybindingOverrides = z.infer<
  typeof appKeybindingOverridesSchema
>;
