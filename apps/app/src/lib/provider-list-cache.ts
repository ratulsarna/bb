import type {
  ActiveTurnDisplay,
  CompletedTurnDisplay,
  PermissionMode,
  PromptMentionCommandTrigger,
  ProviderCapabilities,
  ProviderComposerAction,
  ProviderComposerCommand,
  ProviderExtensionKinds,
  ProviderInfo,
  ProviderModelCatalogScope,
  ProviderOptionDescriptor,
} from "@bb/domain";
import { permissionModeValues } from "@bb/domain/execution-options";
import { isExtensionKind } from "@bb/domain/provider-extension-kind-helpers";
import { createLastKnownCache } from "@/lib/last-known-cache";

const PERMISSION_MODES: ReadonlySet<string> = new Set(permissionModeValues);
const COMMAND_NAME_PATTERN = /^[^\s/$]+$/u;
const TRAILING_TEXT_PATTERN = /^\s*$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1;
}

function parseOptionalNonEmptyString(
  value: unknown,
): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  return isNonEmptyString(value) ? { ok: true, value } : { ok: false };
}

function parseTrigger(value: unknown): PromptMentionCommandTrigger | null {
  return value === "/" || value === "$" ? value : null;
}

function parseComposerCommand(value: unknown): ProviderComposerCommand | null {
  if (!isRecord(value)) return null;
  const trigger = parseTrigger(value.trigger);
  if (
    trigger === null ||
    !isNonEmptyString(value.name) ||
    !COMMAND_NAME_PATTERN.test(value.name) ||
    typeof value.trailingText !== "string" ||
    !TRAILING_TEXT_PATTERN.test(value.trailingText)
  ) {
    return null;
  }
  return { trigger, name: value.name, trailingText: value.trailingText };
}

function parseComposerAction(value: unknown): ProviderComposerAction | null {
  if (!isRecord(value)) return null;
  if (value.kind === "skills") {
    const trigger = parseTrigger(value.trigger);
    return trigger === null ? null : { kind: "skills", trigger };
  }
  if (value.kind === "plan" || value.kind === "goal") {
    const command = parseComposerCommand(value.command);
    return command === null ? null : { kind: value.kind, command };
  }
  return null;
}

function parseCapabilities(value: unknown): ProviderCapabilities | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.supportsThreadArchive !== "boolean" ||
    typeof value.supportsThreadRename !== "boolean" ||
    typeof value.supportsServiceTier !== "boolean" ||
    typeof value.supportsNativeUserQuestion !== "boolean" ||
    typeof value.supportsFork !== "boolean" ||
    typeof value.supportsSessionRewind !== "boolean" ||
    !Array.isArray(value.permissionModes) ||
    value.permissionModes.length < 1 ||
    (value.modelCatalogScope !== "host" &&
      value.modelCatalogScope !== "workspace")
  ) {
    return null;
  }
  const permissionModes: PermissionMode[] = [];
  for (const mode of value.permissionModes) {
    if (typeof mode !== "string" || !PERMISSION_MODES.has(mode)) return null;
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
    modelCatalogScope: value.modelCatalogScope as ProviderModelCatalogScope,
  };
}

function parseOptionDescriptor(
  value: unknown,
): ProviderOptionDescriptor | null {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.label)
  ) {
    return null;
  }
  const description = parseOptionalNonEmptyString(value.description);
  const icon = parseOptionalNonEmptyString(value.icon);
  if (!description.ok || !icon.ok) return null;
  return {
    id: value.id,
    label: value.label,
    ...(description.value === undefined
      ? {}
      : { description: description.value }),
    ...(icon.value === undefined ? {} : { icon: icon.value }),
  };
}

function parseStrings(value: unknown): ProviderInfo["strings"] | null {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.signInHint) ||
    !isNonEmptyString(value.expiredHint) ||
    !isNonEmptyString(value.installUrl)
  ) {
    return null;
  }
  const brandPrefix = parseOptionalNonEmptyString(value.brandPrefix);
  const planModeCopy = parseOptionalNonEmptyString(value.planModeCopy);
  if (!brandPrefix.ok || !planModeCopy.ok) return null;
  let iconTint: { light: string; dark: string } | undefined;
  if (value.iconTint !== undefined) {
    if (
      !isRecord(value.iconTint) ||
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
    ...(brandPrefix.value === undefined
      ? {}
      : { brandPrefix: brandPrefix.value }),
    ...(planModeCopy.value === undefined
      ? {}
      : { planModeCopy: planModeCopy.value }),
    ...(iconTint === undefined ? {} : { iconTint }),
  };
}

function parseExtensionKinds(value: unknown): ProviderExtensionKinds | null {
  if (!isRecord(value)) return null;
  const out: ProviderExtensionKinds = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      !isExtensionKind(key) ||
      !isRecord(entry) ||
      typeof entry.item !== "boolean" ||
      typeof entry.state !== "boolean"
    ) {
      return null;
    }
    out[key] = { item: entry.item, state: entry.state };
  }
  return out;
}

function parseOptionDescriptorList(
  value: unknown,
): { ok: true; value: ProviderOptionDescriptor[] | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(value)) return { ok: false };
  const list: ProviderOptionDescriptor[] = [];
  for (const entry of value) {
    const parsed = parseOptionDescriptor(entry);
    if (parsed === null) return { ok: false };
    list.push(parsed);
  }
  return { ok: true, value: list };
}

function parseProviderInfo(value: unknown): ProviderInfo | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== "string" ||
    !isNonEmptyString(value.pluginId) ||
    typeof value.displayName !== "string" ||
    (value.logoUrl !== null && !isNonEmptyString(value.logoUrl)) ||
    !isRecord(value.maintenance) ||
    typeof value.maintenance.health !== "boolean" ||
    typeof value.maintenance.usage !== "boolean" ||
    typeof value.maintenance.installation !== "boolean" ||
    !Array.isArray(value.composerActions) ||
    (value.completedTurnDisplay !== "collapse" &&
      value.completedTurnDisplay !== "flat") ||
    typeof value.available !== "boolean"
  ) {
    return null;
  }
  const family = parseOptionalNonEmptyString(value.family);
  if (!family.ok) return null;
  let icon: { glyph: string } | undefined;
  if (value.icon !== undefined) {
    if (!isRecord(value.icon) || !isNonEmptyString(value.icon.glyph)) {
      return null;
    }
    icon = { glyph: value.icon.glyph };
  }
  const capabilities = parseCapabilities(value.capabilities);
  if (capabilities === null) return null;
  const composerActions: ProviderComposerAction[] = [];
  for (const action of value.composerActions) {
    const parsed = parseComposerAction(action);
    if (parsed === null) return null;
    composerActions.push(parsed);
  }
  if (
    value.activeTurnDisplay !== undefined &&
    value.activeTurnDisplay !== "rows" &&
    value.activeTurnDisplay !== "rollup"
  ) {
    return null;
  }
  if (
    value.placement !== undefined &&
    value.placement !== "host" &&
    value.placement !== "server"
  ) {
    return null;
  }
  let strings: ProviderInfo["strings"] | undefined;
  if (value.strings !== undefined) {
    const parsed = parseStrings(value.strings);
    if (parsed === null) return null;
    strings = parsed;
  }
  const serviceTiers = parseOptionDescriptorList(value.serviceTiers);
  const reasoningLevels = parseOptionDescriptorList(value.reasoningLevels);
  if (!serviceTiers.ok || !reasoningLevels.ok) return null;
  let extensionKinds: ProviderExtensionKinds | undefined;
  if (value.extensionKinds !== undefined) {
    const parsed = parseExtensionKinds(value.extensionKinds);
    if (parsed === null) return null;
    extensionKinds = parsed;
  }
  return {
    id: value.id,
    pluginId: value.pluginId,
    displayName: value.displayName,
    ...(family.value === undefined ? {} : { family: family.value }),
    ...(icon === undefined ? {} : { icon }),
    logoUrl: value.logoUrl,
    maintenance: {
      health: value.maintenance.health,
      usage: value.maintenance.usage,
      installation: value.maintenance.installation,
    },
    capabilities,
    composerActions,
    completedTurnDisplay: value.completedTurnDisplay as CompletedTurnDisplay,
    ...(value.activeTurnDisplay === undefined
      ? {}
      : { activeTurnDisplay: value.activeTurnDisplay as ActiveTurnDisplay }),
    available: value.available,
    ...(value.placement === undefined
      ? {}
      : { placement: value.placement as "host" | "server" }),
    ...(strings === undefined ? {} : { strings }),
    ...(serviceTiers.value === undefined
      ? {}
      : { serviceTiers: serviceTiers.value }),
    ...(reasoningLevels.value === undefined
      ? {}
      : { reasoningLevels: reasoningLevels.value }),
    ...(extensionKinds === undefined ? {} : { extensionKinds }),
  };
}

export function parseProviderList(value: unknown): ProviderInfo[] | null {
  if (!Array.isArray(value)) return null;
  const list: ProviderInfo[] = [];
  for (const item of value) {
    const parsed = parseProviderInfo(item);
    if (parsed === null) return null;
    list.push(parsed);
  }
  return list;
}

const providerListSchema = {
  safeParse(input: unknown) {
    const data = parseProviderList(input);
    return data === null
      ? { success: false as const }
      : { success: true as const, data };
  },
} as Parameters<typeof createLastKnownCache<ProviderInfo[]>>[0]["schema"];

const providerListCache = createLastKnownCache<ProviderInfo[]>({
  prefix: "bb.provider-list",
  version: "2",
  schema: providerListSchema,
  maxEntries: 16,
});

export function providerListCacheKey({
  environmentId,
  hostId,
}: {
  environmentId: string | null;
  hostId: string | null;
}): string {
  return providerListCache.key(environmentId, hostId);
}

export const readCachedProviderList = providerListCache.read;
export const writeCachedProviderList = providerListCache.write;
