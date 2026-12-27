import type {
  ActiveTurnDisplay,
  CompletedTurnDisplay,
  ExtensionKind,
  PermissionMode,
  ProviderCapabilities,
  ProviderComposerAction,
  ProviderExtensionKinds,
  ProviderInfo,
  ProviderOptionDescriptor,
} from "@bb/domain";
import type { SystemProviderCatalogEntry } from "@bb/server-contract/system-provider-catalog";
import { createJsonLocalStorage } from "@/lib/browser-storage";

const CACHE_PREFIX = "bb.provider-catalog";
const CACHE_VERSION = "1";
const ZERO_SCOPE_KEY = `${CACHE_PREFIX}.${CACHE_VERSION}`;
const VERSION_PREFIX = `${ZERO_SCOPE_KEY}.`;
const PROVIDER_CATALOG_CACHE_KEY = ZERO_SCOPE_KEY;

const storage = createJsonLocalStorage<unknown>();
let pruned = false;

const PERMISSION_MODES: ReadonlySet<string> = new Set<PermissionMode>([
  "accept-edits",
  "auto",
  "full",
]);
const COMPOSER_COMMAND_NAME_PATTERN = /^[^\s/$]+$/u;
const COMPOSER_COMMAND_TRAILING_PATTERN = /^\s*$/u;
const EXTENSION_KIND_PATTERN = /^[a-z0-9-]+\/[a-z0-9-]+$/u;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableNonEmptyString(value: unknown): value is string | null {
  return value === null || isNonEmptyString(value);
}

function parseProviderCapabilities(
  value: unknown,
): ProviderCapabilities | null {
  if (
    !isPlainObject(value) ||
    typeof value.supportsThreadArchive !== "boolean" ||
    typeof value.supportsThreadRename !== "boolean" ||
    typeof value.supportsServiceTier !== "boolean" ||
    typeof value.supportsNativeUserQuestion !== "boolean" ||
    typeof value.supportsFork !== "boolean" ||
    typeof value.supportsSessionRewind !== "boolean" ||
    !Array.isArray(value.permissionModes) ||
    value.permissionModes.length === 0 ||
    (value.modelCatalogScope !== "host" &&
      value.modelCatalogScope !== "workspace")
  ) {
    return null;
  }
  const permissionModes: PermissionMode[] = [];
  for (const mode of value.permissionModes) {
    if (typeof mode !== "string" || !PERMISSION_MODES.has(mode)) {
      return null;
    }
    permissionModes.push(mode as PermissionMode);
  }
  return {
    supportsThreadArchive: value.supportsThreadArchive,
    supportsThreadRename: value.supportsThreadRename,
    supportsServiceTier: value.supportsServiceTier,
    supportsNativeUserQuestion: value.supportsNativeUserQuestion,
    supportsFork: value.supportsFork,
    supportsSessionRewind: value.supportsSessionRewind,
    permissionModes,
    modelCatalogScope: value.modelCatalogScope,
  };
}

function parseComposerCommand(
  value: unknown,
): { trigger: "/" | "$"; name: string; trailingText: string } | null {
  if (
    !isPlainObject(value) ||
    (value.trigger !== "/" && value.trigger !== "$") ||
    !isNonEmptyString(value.name) ||
    !COMPOSER_COMMAND_NAME_PATTERN.test(value.name) ||
    typeof value.trailingText !== "string" ||
    !COMPOSER_COMMAND_TRAILING_PATTERN.test(value.trailingText)
  ) {
    return null;
  }
  return {
    trigger: value.trigger,
    name: value.name,
    trailingText: value.trailingText,
  };
}

function parseComposerActions(value: unknown): ProviderComposerAction[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const actions: ProviderComposerAction[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) {
      return null;
    }
    if (
      item.kind === "skills" &&
      (item.trigger === "/" || item.trigger === "$")
    ) {
      actions.push({ kind: "skills", trigger: item.trigger });
    } else if (item.kind === "plan" || item.kind === "goal") {
      const command = parseComposerCommand(item.command);
      if (command === null) {
        return null;
      }
      actions.push({ kind: item.kind, command });
    } else {
      return null;
    }
  }
  return actions;
}

function parseOptionDescriptors(
  value: unknown,
): ProviderOptionDescriptor[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const list: ProviderOptionDescriptor[] = [];
  for (const item of value) {
    if (
      !isPlainObject(item) ||
      !isNonEmptyString(item.id) ||
      !isNonEmptyString(item.label) ||
      (item.description !== undefined && !isNonEmptyString(item.description)) ||
      (item.icon !== undefined && !isNonEmptyString(item.icon))
    ) {
      return null;
    }
    list.push({
      id: item.id,
      label: item.label,
      ...(item.description !== undefined
        ? { description: item.description }
        : {}),
      ...(item.icon !== undefined ? { icon: item.icon } : {}),
    });
  }
  return list;
}

function parseProviderStrings(
  value: unknown,
): NonNullable<ProviderInfo["strings"]> | null {
  if (
    !isPlainObject(value) ||
    !isNonEmptyString(value.signInHint) ||
    !isNonEmptyString(value.expiredHint) ||
    !isNonEmptyString(value.installUrl) ||
    (value.brandPrefix !== undefined && !isNonEmptyString(value.brandPrefix)) ||
    (value.planModeCopy !== undefined && !isNonEmptyString(value.planModeCopy))
  ) {
    return null;
  }
  let iconTint: { light: string; dark: string } | undefined;
  if (value.iconTint !== undefined) {
    if (
      !isPlainObject(value.iconTint) ||
      !isNonEmptyString(value.iconTint.light) ||
      !isNonEmptyString(value.iconTint.dark)
    ) {
      return null;
    }
    iconTint = { light: value.iconTint.light, dark: value.iconTint.dark };
  }
  return {
    signInHint: value.signInHint,
    expiredHint: value.expiredHint,
    installUrl: value.installUrl,
    ...(value.brandPrefix !== undefined
      ? { brandPrefix: value.brandPrefix }
      : {}),
    ...(value.planModeCopy !== undefined
      ? { planModeCopy: value.planModeCopy }
      : {}),
    ...(iconTint !== undefined ? { iconTint } : {}),
  };
}

function parseExtensionKinds(value: unknown): ProviderExtensionKinds | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const kinds: ProviderExtensionKinds = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      !EXTENSION_KIND_PATTERN.test(key) ||
      !isPlainObject(entry) ||
      typeof entry.item !== "boolean" ||
      typeof entry.state !== "boolean"
    ) {
      return null;
    }
    kinds[key as ExtensionKind] = {
      item: entry.item,
      state: entry.state,
    };
  }
  return kinds;
}

function parseProviderInfo(value: unknown): ProviderInfo | null {
  if (
    !isPlainObject(value) ||
    typeof value.id !== "string" ||
    !isNonEmptyString(value.pluginId) ||
    typeof value.displayName !== "string" ||
    (value.family !== undefined && !isNonEmptyString(value.family)) ||
    !isNullableNonEmptyString(value.logoUrl) ||
    !isPlainObject(value.maintenance) ||
    typeof value.maintenance.health !== "boolean" ||
    typeof value.maintenance.usage !== "boolean" ||
    typeof value.maintenance.installation !== "boolean" ||
    (value.completedTurnDisplay !== "collapse" &&
      value.completedTurnDisplay !== "flat") ||
    (value.activeTurnDisplay !== undefined &&
      value.activeTurnDisplay !== "rows" &&
      value.activeTurnDisplay !== "rollup") ||
    typeof value.available !== "boolean" ||
    (value.placement !== undefined &&
      value.placement !== "host" &&
      value.placement !== "server")
  ) {
    return null;
  }
  let icon: { glyph: string } | undefined;
  if (value.icon !== undefined) {
    if (!isPlainObject(value.icon) || !isNonEmptyString(value.icon.glyph)) {
      return null;
    }
    icon = { glyph: value.icon.glyph };
  }
  const capabilities = parseProviderCapabilities(value.capabilities);
  const composerActions = parseComposerActions(value.composerActions);
  if (capabilities === null || composerActions === null) {
    return null;
  }
  let strings: NonNullable<ProviderInfo["strings"]> | undefined;
  if (value.strings !== undefined) {
    const parsedStrings = parseProviderStrings(value.strings);
    if (parsedStrings === null) {
      return null;
    }
    strings = parsedStrings;
  }
  let serviceTiers: ProviderOptionDescriptor[] | undefined;
  if (value.serviceTiers !== undefined) {
    const parsedTiers = parseOptionDescriptors(value.serviceTiers);
    if (parsedTiers === null) {
      return null;
    }
    serviceTiers = parsedTiers;
  }
  let reasoningLevels: ProviderOptionDescriptor[] | undefined;
  if (value.reasoningLevels !== undefined) {
    const parsedLevels = parseOptionDescriptors(value.reasoningLevels);
    if (parsedLevels === null) {
      return null;
    }
    reasoningLevels = parsedLevels;
  }
  let extensionKinds: ProviderExtensionKinds | undefined;
  if (value.extensionKinds !== undefined) {
    const parsedKinds = parseExtensionKinds(value.extensionKinds);
    if (parsedKinds === null) {
      return null;
    }
    extensionKinds = parsedKinds;
  }
  return {
    id: value.id,
    pluginId: value.pluginId,
    displayName: value.displayName,
    ...(value.family !== undefined ? { family: value.family } : {}),
    ...(icon !== undefined ? { icon } : {}),
    logoUrl: value.logoUrl,
    maintenance: {
      health: value.maintenance.health,
      usage: value.maintenance.usage,
      installation: value.maintenance.installation,
    },
    capabilities,
    composerActions,
    completedTurnDisplay: value.completedTurnDisplay as CompletedTurnDisplay,
    ...(value.activeTurnDisplay !== undefined
      ? { activeTurnDisplay: value.activeTurnDisplay as ActiveTurnDisplay }
      : {}),
    available: value.available,
    ...(value.placement !== undefined ? { placement: value.placement } : {}),
    ...(strings !== undefined ? { strings } : {}),
    ...(serviceTiers !== undefined ? { serviceTiers } : {}),
    ...(reasoningLevels !== undefined ? { reasoningLevels } : {}),
    ...(extensionKinds !== undefined ? { extensionKinds } : {}),
  };
}

function parseProviderCatalogEntry(
  value: unknown,
): SystemProviderCatalogEntry | null {
  if (
    !isPlainObject(value) ||
    typeof value.id !== "string" ||
    typeof value.displayName !== "string" ||
    typeof value.pluginId !== "string" ||
    typeof value.pluginName !== "string" ||
    typeof value.pluginEnabled !== "boolean" ||
    typeof value.enabled !== "boolean" ||
    typeof value.available !== "boolean" ||
    !isNullableString(value.logoUrl)
  ) {
    return null;
  }
  let info: ProviderInfo | null;
  if (value.info === null) {
    info = null;
  } else {
    const parsedInfo = parseProviderInfo(value.info);
    if (parsedInfo === null) {
      return null;
    }
    info = parsedInfo;
  }
  return {
    id: value.id,
    displayName: value.displayName,
    pluginId: value.pluginId,
    pluginName: value.pluginName,
    pluginEnabled: value.pluginEnabled,
    enabled: value.enabled,
    available: value.available,
    logoUrl: value.logoUrl,
    info,
  };
}

export function parseCachedProviderCatalog(
  value: unknown,
): SystemProviderCatalogEntry[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const entries: SystemProviderCatalogEntry[] = [];
  for (const item of value) {
    const parsed = parseProviderCatalogEntry(item);
    if (parsed === null) {
      return null;
    }
    entries.push(parsed);
  }
  return entries;
}

function pruneOtherVersions(): void {
  if (pruned) return;
  pruned = true;
  try {
    const stale: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const stored = window.localStorage.key(index);
      if (
        stored !== null &&
        stored.startsWith(`${CACHE_PREFIX}.`) &&
        stored !== ZERO_SCOPE_KEY &&
        !stored.startsWith(VERSION_PREFIX)
      ) {
        stale.push(stored);
      }
    }
    for (const key of stale) window.localStorage.removeItem(key);
  } catch {}
}

export function readCachedProviderCatalog():
  | SystemProviderCatalogEntry[]
  | null {
  try {
    pruneOtherVersions();
    const stored = storage.getItem(PROVIDER_CATALOG_CACHE_KEY, null);
    if (stored === null) return null;
    return parseCachedProviderCatalog(stored);
  } catch {
    return null;
  }
}

export function writeCachedProviderCatalog(
  catalog: SystemProviderCatalogEntry[],
): void {
  pruneOtherVersions();
  try {
    storage.setItem(PROVIDER_CATALOG_CACHE_KEY, catalog);
  } catch {}
}
