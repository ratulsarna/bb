import type {
  AppDefaultKeybinding,
  AppDefaultKeybindings,
  AppKeybinding,
  AppKeybindingOverrides,
  AppKeybindings,
  AppShortcut,
  KeyboardCommandId,
} from "./app-keybindings.js";

export const THREAD_JUMP_APP_COMMAND_IDS = [
  "thread.jump.1",
  "thread.jump.2",
  "thread.jump.3",
  "thread.jump.4",
  "thread.jump.5",
  "thread.jump.6",
  "thread.jump.7",
  "thread.jump.8",
  "thread.jump.9",
] as const;

export const QUESTION_SELECT_APP_COMMAND_IDS = [
  "question.select.1",
  "question.select.2",
  "question.select.3",
  "question.select.4",
  "question.select.5",
  "question.select.6",
  "question.select.7",
  "question.select.8",
  "question.select.9",
] as const;

export const QUESTION_ACTION_APP_COMMAND_IDS = [
  "question.submit",
  "question.previous",
  "question.next",
  "question.cancel",
] as const;

export const PANE_DIRECTION_APP_COMMAND_IDS = [
  "pane.focus.left",
  "pane.focus.right",
  "pane.focus.up",
  "pane.focus.down",
] as const;

export const PANE_FOCUS_APP_COMMAND_IDS = [
  "pane.focus.1",
  "pane.focus.2",
  "pane.focus.3",
  "pane.focus.4",
  "pane.focus.5",
  "pane.focus.6",
  "pane.focus.7",
  "pane.focus.8",
] as const;

export const APP_COMMAND_IDS = [
  "palette.open",
  "thread.new",
  "thread.search",
  "thread.rename",
  "thread.archive",
  "thread.markRead",
  "thread.pin",
  "thread.previous",
  "thread.next",
  "history.back",
  "history.forward",
  ...THREAD_JUMP_APP_COMMAND_IDS,
  ...PANE_DIRECTION_APP_COMMAND_IDS,
  "pane.focus.previous",
  "pane.focus.next",
  ...PANE_FOCUS_APP_COMMAND_IDS,
  "pane.maximize.toggle",
  "pane.close",
  "window.new",
  "window.find",
  "window.reload",
  "window.forceReload",
  "app.back",
  "settings.open",
  "settings.openServers",
  "settings.search",
  "sidebar.toggle",
  "panel.previousTab",
  "panel.nextTab",
  "panel.previousNewTabItem",
  "panel.nextNewTabItem",
  "panel.newTab",
  "panel.reopenClosedTab",
  "panel.close",
  "panel.toggle",
  "panel.fullScreen.toggle",
  "file.quickOpen",
  "terminal.open",
  "terminal.find",
  "composer.focus",
  "modelPicker.toggle",
  "modelPicker.cycleModel",
  "modelPicker.cycleModelBackward",
  "modelPicker.cycleProvider",
  "modelPicker.cycleProviderBackward",
  "modelPicker.cycleReasoning",
  "modelPicker.cycleReasoningBackward",
  "browser.focusLocation",
  "browser.reload",
  "browser.find",
  "workspace.openPreferred",
  "logs.openServerDaemon",
  "dataDirectory.open",
  "notifications.open",
  "plugins.enterSafeMode",
  "plugins.exitSafeMode",
  "plugins.pruneCache",
  ...QUESTION_SELECT_APP_COMMAND_IDS,
  ...QUESTION_ACTION_APP_COMMAND_IDS,
] as const;

export const KEYBOARD_PLATFORMS = ["mac", "windows", "linux"] as const;
export type KeyboardPlatform = (typeof KEYBOARD_PLATFORMS)[number];

export type PluginCommandId = `plugin:${string}/${string}`;

const PLUGIN_COMMAND_ID_PATTERN =
  /^plugin:[a-z0-9][a-z0-9-]*\/[a-zA-Z0-9_-]+$/u;

export function isPluginCommandId(value: string): value is PluginCommandId {
  return PLUGIN_COMMAND_ID_PATTERN.test(value) && value.length <= 256;
}

export function parsePluginCommandId(value: string): PluginCommandId {
  if (!isPluginCommandId(value)) {
    throw new Error("Invalid plugin command ID");
  }
  return value;
}

export function pluginCommandId(
  pluginId: string,
  commandId: string,
): PluginCommandId {
  return parsePluginCommandId(`plugin:${pluginId}/${commandId}`);
}

export interface AppShortcutInput {
  altKey: boolean;
  code: string;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
}

const SHIFTED_KEY_BASES: Readonly<Record<string, string>> = {
  "~": "`",
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
};

const PUNCTUATION_KEYS_BY_CODE: Readonly<Record<string, string>> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

function baseKeyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/u.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/u.test(code)) return code.slice(5);
  return PUNCTUATION_KEYS_BY_CODE[code] ?? null;
}

function isAsciiAlphanumeric(value: string): boolean {
  return /^[a-z0-9]$/iu.test(value);
}

function isNonLatinCharacter(value: string): boolean {
  return /^(?![\p{Script=Latin}0-9])[\p{L}\p{N}]$/u.test(value);
}

type AppShortcutKeyInput = Pick<
  AppShortcutInput,
  "altKey" | "code" | "key" | "shiftKey"
>;

function layoutAppShortcutKey(input: AppShortcutKeyInput): string {
  if (input.key === " " || input.key === "Spacebar") {
    return "Space";
  }
  return input.shiftKey
    ? (SHIFTED_KEY_BASES[input.key] ?? input.key)
    : input.key;
}

export function normalizeAppShortcutInputKey(
  input: AppShortcutKeyInput,
): string {
  if (/^Digit[0-9]$/u.test(input.code)) return input.code.slice(5);
  const usePhysicalKey = input.altKey
    ? !isAsciiAlphanumeric(input.key)
    : isNonLatinCharacter(input.key);
  if (usePhysicalKey) {
    const fromCode = baseKeyFromCode(input.code);
    if (fromCode !== null) return fromCode;
  }
  return layoutAppShortcutKey(input);
}

export function matchesAppShortcutKey(
  input: AppShortcutKeyInput,
  key: string,
): boolean {
  const expected = key.toLowerCase();
  return (
    normalizeAppShortcutInputKey(input).toLowerCase() === expected ||
    (!input.altKey && layoutAppShortcutKey(input).toLowerCase() === expected)
  );
}

export function isMacKeyboardPlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/u.test(platform);
}

export function keyboardPlatform(platform: string): KeyboardPlatform {
  if (
    isMacKeyboardPlatform(platform) ||
    platform === "darwin" ||
    platform === "mac"
  )
    return "mac";
  return /Win|windows|win32/u.test(platform) ? "windows" : "linux";
}

export function findAppKeybindingOverride(
  overrides: AppKeybindingOverrides,
  command: KeyboardCommandId,
  platform: KeyboardPlatform,
): AppKeybindingOverrides[number] | undefined {
  return (
    overrides.find(
      (override) =>
        override.command === command && override.platform === platform,
    ) ??
    overrides.find(
      (override) =>
        override.command === command && override.platform === undefined,
    )
  );
}

export function matchesAppShortcut(
  input: AppShortcutInput,
  shortcut: AppShortcut,
  useMetaForMod: boolean,
): boolean {
  const expectedMeta = shortcut.meta || (shortcut.mod && useMetaForMod);
  const expectedControl = shortcut.control || (shortcut.mod && !useMetaForMod);
  return (
    matchesAppShortcutKey(input, shortcut.key) &&
    input.metaKey === expectedMeta &&
    input.ctrlKey === expectedControl &&
    input.altKey === shortcut.alt &&
    input.shiftKey === shortcut.shift
  );
}

export function isAppKeybindingAvailableForClient(
  binding: AppKeybinding | AppDefaultKeybinding,
  client: { isDesktop: boolean; platform: string },
): boolean {
  const platform = keyboardPlatform(client.platform);
  if (binding.desktopOnly && !client.isDesktop) return false;
  if (binding.when.all.includes("webSurface") && client.isDesktop) return false;
  if (binding.when.none.includes("webSurface") && !client.isDesktop)
    return false;
  for (const candidate of KEYBOARD_PLATFORMS) {
    const context = `${candidate}Platform` as const;
    if (binding.when.all.includes(context) && platform !== candidate)
      return false;
    if (binding.when.none.includes(context) && platform === candidate)
      return false;
  }
  return true;
}

export function applyAppKeybindingOverrides(
  defaults: AppDefaultKeybindings,
  overrides: AppKeybindingOverrides,
): AppKeybindings {
  return defaults.flatMap((binding) => {
    if (
      !overrides.some(
        (override) =>
          override.command === binding.command &&
          override.platform !== undefined,
      )
    ) {
      const override = overrides.find(
        (override) => override.command === binding.command,
      );
      const shortcut =
        override === undefined ? binding.shortcut : override.shortcut;
      return shortcut === null ? [] : [{ ...binding, shortcut }];
    }
    return KEYBOARD_PLATFORMS.flatMap((platform) => {
      const context = `${platform}Platform` as const;
      if (
        binding.when.none.includes(context) ||
        KEYBOARD_PLATFORMS.some(
          (other) =>
            other !== platform && binding.when.all.includes(`${other}Platform`),
        )
      )
        return [];
      const override = findAppKeybindingOverride(
        overrides,
        binding.command,
        platform,
      );
      const shortcut =
        override === undefined ? binding.shortcut : override.shortcut;
      return shortcut === null
        ? []
        : [
            {
              ...binding,
              shortcut,
              when: {
                ...binding.when,
                all: [...new Set([...binding.when.all, context])],
              },
            },
          ];
    });
  });
}
