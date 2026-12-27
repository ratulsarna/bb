import { useEffect, useState } from "react";
import {
  isValidUiPreferencePickMap,
  isValidUiPreferenceString,
} from "@bb/domain/ui-preferences-defaults";
import type { UiPreferenceValue } from "@bb/domain";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { usePluginFrontendsSettledOnce } from "@/lib/plugin-frontend-boot-state";
import { useBbPluginIds } from "@/lib/plugin-slots";
import {
  createSyncedPreferenceAtom,
  type LegacyPreferenceStore,
  type SyncedPreferenceAtom,
} from "@/lib/ui-preferences/synced-preference-atom";

export const AUTOMATIC_REPLACEMENT_PROVIDER = "__automatic__";

export const BUILT_IN_REPLACEMENT_PROVIDER = "__builtin__";

export interface ReplacementProviderIdentity {
  pluginId: string;
  id: string;
}

export function replacementProviderKey(
  slot: ReplacementProviderIdentity,
): string {
  return `${slot.pluginId}/${slot.id}`;
}

export type ExclusiveResolution<Slot> =
  | { kind: "plugin"; registration: Slot; fallback: Slot | null }
  | { kind: "builtin" }
  | { kind: "loading" }
  | { kind: "contested"; claimants: readonly Slot[] };

export interface ExclusiveRule {
  builtin: boolean;
  automatic: "ranked" | "none";
}

export const REPLACEMENT_RULE: ExclusiveRule = {
  builtin: true,
  automatic: "ranked",
};

export const PLUGIN_ONLY_RULE: ExclusiveRule = {
  builtin: false,
  automatic: "ranked",
};

export const NO_AUTOMATIC_RULE: ExclusiveRule = {
  builtin: true,
  automatic: "none",
};

export function findAutomaticReplacement<
  Slot extends ReplacementProviderIdentity,
>(slots: readonly Slot[], bbPluginIds: ReadonlySet<string>): Slot | undefined {
  return slots.find((slot) => !bbPluginIds.has(slot.pluginId)) ?? slots[0];
}

export function findPinnedReplacement<Slot extends ReplacementProviderIdentity>(
  slots: readonly Slot[],
  preference: string,
): Slot | undefined {
  return slots.find((slot) => replacementProviderKey(slot) === preference);
}

export function effectiveReplacementPreference(
  slots: readonly ReplacementProviderIdentity[],
  preference: string,
  rule: ExclusiveRule = REPLACEMENT_RULE,
): string {
  return (rule.builtin && preference === BUILT_IN_REPLACEMENT_PROVIDER) ||
    findPinnedReplacement(slots, preference) !== undefined
    ? preference
    : AUTOMATIC_REPLACEMENT_PROVIDER;
}

export interface ExclusiveResolveInput<Slot> {
  claimants: readonly Slot[];
  pick: string;
  bbPluginIds: ReadonlySet<string>;
  settledOnce: boolean;
  rememberedAutomatic: string | null;
  rule: ExclusiveRule;
}

export function resolveExclusive<Slot extends ReplacementProviderIdentity>({
  claimants,
  pick,
  bbPluginIds,
  settledOnce,
  rememberedAutomatic,
  rule,
}: ExclusiveResolveInput<Slot>): ExclusiveResolution<Slot> {
  const withFallback = (registration: Slot): ExclusiveResolution<Slot> => ({
    kind: "plugin",
    registration,
    fallback: bbPluginIds.has(registration.pluginId)
      ? null
      : (claimants.find((claimant) => bbPluginIds.has(claimant.pluginId)) ??
        null),
  });
  const pinned = findPinnedReplacement(claimants, pick);
  if (pinned !== undefined) return withFallback(pinned);
  const builtinPick = pick === BUILT_IN_REPLACEMENT_PROVIDER;
  if (rule.builtin && builtinPick) return { kind: "builtin" };
  if (!settledOnce && pick !== AUTOMATIC_REPLACEMENT_PROVIDER && !builtinPick) {
    return { kind: "loading" };
  }
  if (rule.automatic === "none") {
    const [only] = claimants;
    if (only === undefined) return { kind: "builtin" };
    return claimants.length === 1
      ? withFallback(only)
      : { kind: "contested", claimants };
  }
  const automatic = findAutomaticReplacement(claimants, bbPluginIds);
  if (
    !settledOnce &&
    pick === AUTOMATIC_REPLACEMENT_PROVIDER &&
    rememberedAutomatic !== null &&
    (automatic === undefined ||
      replacementProviderKey(automatic) !== rememberedAutomatic)
  ) {
    return { kind: "loading" };
  }
  return automatic === undefined
    ? { kind: "builtin" }
    : withFallback(automatic);
}

export interface ExclusiveBootState {
  bbPluginIds: ReadonlySet<string>;
  settledOnce: boolean;
}

export function useExclusiveBootState(): ExclusiveBootState {
  return {
    bbPluginIds: useBbPluginIds(),
    settledOnce: usePluginFrontendsSettledOnce(),
  };
}

export interface RememberedAutomatic {
  read(): string | null;
  write(key: string): void;
}

function plainCacheSchema<T>(
  parse: (value: unknown) => T | null,
): Parameters<typeof createLastKnownCache<T>>[0]["schema"] {
  return {
    safeParse(value: unknown) {
      const data = parse(value);
      return data === null
        ? { success: false as const }
        : { success: true as const, data };
    },
  } as Parameters<typeof createLastKnownCache<T>>[0]["schema"];
}

export function createRememberedAutomatic(prefix: string): RememberedAutomatic {
  const cache = createLastKnownCache<string>({
    prefix,
    version: "1",
    schema: plainCacheSchema((value) =>
      typeof value === "string" && value.length >= 1 ? value : null,
    ),
  });
  const key = cache.key();
  return {
    read: () => cache.read(key),
    write: (value) => cache.write(key, value),
  };
}

export interface RememberedAutomaticMap {
  read(): Readonly<Record<string, ReplacementProviderIdentity>>;
  write(winners: Readonly<Record<string, ReplacementProviderIdentity>>): void;
}

function parseRememberedAutomaticMap(
  value: unknown,
): Record<string, ReplacementProviderIdentity> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const out: Record<string, ReplacementProviderIdentity> = {};
  for (const [entryKey, entry] of Object.entries(value)) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return null;
    }
    const candidate = entry as Record<string, unknown>;
    if (
      typeof candidate.pluginId !== "string" ||
      candidate.pluginId.length < 1 ||
      typeof candidate.id !== "string" ||
      candidate.id.length < 1
    ) {
      return null;
    }
    out[entryKey] = { pluginId: candidate.pluginId, id: candidate.id };
  }
  return out;
}

export function createRememberedAutomaticMap(
  prefix: string,
): RememberedAutomaticMap {
  const cache = createLastKnownCache<
    Record<string, ReplacementProviderIdentity>
  >({
    prefix,
    version: "2",
    schema: plainCacheSchema(parseRememberedAutomaticMap),
  });
  const key = cache.key();
  let written: string | null = null;
  return {
    read: () => cache.read(key) ?? {},
    write: (winners) => {
      const serialized = JSON.stringify(winners);
      if (serialized === written) return;
      written = serialized;
      cache.write(key, winners);
    },
  };
}

export function useExclusiveResolution<
  Slot extends ReplacementProviderIdentity,
>(
  claimants: readonly Slot[],
  pick: string,
  rule: ExclusiveRule,
  remembered?: RememberedAutomatic,
): ExclusiveResolution<Slot> {
  const boot = useExclusiveBootState();
  const [rememberedAutomatic] = useState(() => remembered?.read() ?? null);
  const resolved = resolveExclusive({
    claimants,
    pick,
    rule,
    rememberedAutomatic,
    ...boot,
  });
  const resolvedKey =
    resolved.kind === "plugin"
      ? replacementProviderKey(resolved.registration)
      : null;
  useEffect(() => {
    if (remembered !== undefined && resolvedKey !== null) {
      remembered.write(resolvedKey);
    }
  }, [remembered, resolvedKey]);
  return resolved;
}

export type ExclusivePickKey =
  | "composer.provider"
  | "sidebar.threadListProvider"
  | "sidebar.navigationProvider"
  | "diff.provider"
  | "sourceCode.provider"
  | "threadHeader.titleProvider"
  | "threadRail.outlineProvider";

export type ExclusivePickMapKey =
  | "fileOpener.byExtension"
  | "fileOpener.byFilename"
  | "codeFence.byLanguage"
  | "messageDirective.byName";

function pickCacheStore<Key extends ExclusivePickKey>(prefix: string) {
  const cache = createLastKnownCache<UiPreferenceValue<Key>>({
    prefix,
    version: "1",
    schema: plainCacheSchema((value) =>
      isValidUiPreferenceString(value)
        ? (value as UiPreferenceValue<Key>)
        : null,
    ),
  });
  const key = cache.key();
  return {
    read: () => cache.read(key),
    write: (value: UiPreferenceValue<Key>) => cache.write(key, value),
  };
}

function pickMapCacheStore<Key extends ExclusivePickMapKey>(prefix: string) {
  const cache = createLastKnownCache<UiPreferenceValue<Key>>({
    prefix,
    version: "1",
    schema: plainCacheSchema((value) =>
      isValidUiPreferencePickMap(value)
        ? (value as UiPreferenceValue<Key>)
        : null,
    ),
  });
  const key = cache.key();
  return {
    read: () => cache.read(key),
    write: (value: UiPreferenceValue<Key>) => cache.write(key, value),
  };
}

export function createPickPreferenceAtom<Key extends ExclusivePickKey>(
  key: Key,
  options: {
    cachePrefix?: string;
    legacy?: LegacyPreferenceStore<UiPreferenceValue<Key>>;
  } = {},
): SyncedPreferenceAtom<Key> {
  return createSyncedPreferenceAtom(
    key,
    pickCacheStore(options.cachePrefix ?? `bb.ui-pick.${key}`),
    options.legacy,
  );
}

export function createPickMapPreferenceAtom<Key extends ExclusivePickMapKey>(
  key: Key,
  options: { legacy?: LegacyPreferenceStore<UiPreferenceValue<Key>> } = {},
): SyncedPreferenceAtom<Key> {
  return createSyncedPreferenceAtom(
    key,
    pickMapCacheStore(`bb.ui-pick.${key}`),
    options.legacy,
  );
}

export function createLegacyLocalPick<Value>(
  storageKey: string,
  convert: (stored: unknown) => Value | null,
): LegacyPreferenceStore<Value> {
  return {
    read: () => {
      try {
        const raw = window.localStorage.getItem(storageKey);
        return raw === null ? null : convert(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    clear: () => {
      try {
        window.localStorage.removeItem(storageKey);
      } catch {}
    },
  };
}
