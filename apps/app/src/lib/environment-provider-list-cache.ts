import type { JsonValue } from "@bb/domain";
import type { SystemEnvironmentProvider } from "@bb/server-contract";
import { createJsonLocalStorage } from "@/lib/browser-storage";

const CACHE_PREFIX = "bb.environment-provider-list";
const CACHE_VERSION = "1";
const MAX_ENTRIES = 64;
const ZERO_SCOPE_KEY = `${CACHE_PREFIX}.${CACHE_VERSION}`;
const VERSION_PREFIX = `${ZERO_SCOPE_KEY}.`;

const storage = createJsonLocalStorage<unknown>();
let pruned = false;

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

function isValidJsonValue(
  value: unknown,
  seen: Set<object> = new Set(),
): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object" || seen.has(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    seen.add(value);
    const valid = value.every((item) => isValidJsonValue(item, seen));
    seen.delete(value);
    return valid;
  }
  if (!isPlainObject(value)) {
    return false;
  }
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (!isValidJsonValue(value[key], seen)) {
      seen.delete(value);
      return false;
    }
  }
  seen.delete(value);
  return true;
}

type ProviderAvailability = NonNullable<
  SystemEnvironmentProvider["availability"]
>;

function parseAvailability(value: unknown): ProviderAvailability | null {
  if (!isPlainObject(value)) {
    return null;
  }
  if (value.status === "available") {
    return { status: "available" };
  }
  if (
    (value.status === "setup-required" || value.status === "unavailable") &&
    isNonEmptyString(value.message)
  ) {
    return { status: value.status, message: value.message };
  }
  return null;
}

function parseNullableNonEmptyString(
  value: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (value === null) {
    return { ok: true, value: null };
  }
  if (isNonEmptyString(value)) {
    return { ok: true, value };
  }
  return { ok: false };
}

function parseProvider(value: unknown): SystemEnvironmentProvider | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const machineProviderId = parseNullableNonEmptyString(
    value.machineProviderId,
  );
  const description = parseNullableNonEmptyString(value.description);
  const icon = parseNullableNonEmptyString(value.icon);
  const logoUrl = parseNullableNonEmptyString(value.logoUrl);
  if (
    !machineProviderId.ok ||
    !description.ok ||
    !icon.ok ||
    !logoUrl.ok ||
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.displayName) ||
    !isNonEmptyString(value.pluginId) ||
    typeof value.acceptsEmptyInputs !== "boolean" ||
    !isPlainObject(value.requires) ||
    typeof value.requires.projectCheckout !== "boolean" ||
    typeof value.requires.gitCheckout !== "boolean" ||
    typeof value.requires.gitRemote !== "boolean" ||
    typeof value.requires.projectless !== "boolean" ||
    !(value.inputs === null || isValidJsonValue(value.inputs))
  ) {
    return null;
  }

  let availability: ProviderAvailability | null;
  if (value.availability === null) {
    availability = null;
  } else {
    const parsedAvailability = parseAvailability(value.availability);
    if (parsedAvailability === null) {
      return null;
    }
    availability = parsedAvailability;
  }

  if (!isPlainObject(value.machineAvailability)) {
    return null;
  }
  const machineAvailability: Record<string, ProviderAvailability | null> = {};
  for (const [hostKey, rawAvailability] of Object.entries(
    value.machineAvailability,
  )) {
    if (hostKey.length === 0) {
      return null;
    }
    if (rawAvailability === null) {
      machineAvailability[hostKey] = null;
    } else {
      const parsedAvailability = parseAvailability(rawAvailability);
      if (parsedAvailability === null) {
        return null;
      }
      machineAvailability[hostKey] = parsedAvailability;
    }
  }

  let environmentProviderId: string | undefined;
  if (value.environmentProviderId !== undefined) {
    if (!isNonEmptyString(value.environmentProviderId)) {
      return null;
    }
    environmentProviderId = value.environmentProviderId;
  }

  let machineInputs: JsonValue | null | undefined;
  if (value.machineInputs !== undefined) {
    if (
      value.machineInputs !== null &&
      !isValidJsonValue(value.machineInputs)
    ) {
      return null;
    }
    machineInputs = value.machineInputs;
  }

  let machineAcceptsEmptyInputs: boolean | undefined;
  if (value.machineAcceptsEmptyInputs !== undefined) {
    if (typeof value.machineAcceptsEmptyInputs !== "boolean") {
      return null;
    }
    machineAcceptsEmptyInputs = value.machineAcceptsEmptyInputs;
  }

  let machineProviderPluginId: string | undefined;
  if (value.machineProviderPluginId !== undefined) {
    if (!isNonEmptyString(value.machineProviderPluginId)) {
      return null;
    }
    machineProviderPluginId = value.machineProviderPluginId;
  }

  return {
    ...(environmentProviderId !== undefined ? { environmentProviderId } : {}),
    machineProviderId: machineProviderId.value,
    id: value.id,
    displayName: value.displayName,
    description: description.value,
    icon: icon.value,
    logoUrl: logoUrl.value,
    pluginId: value.pluginId,
    requires: {
      projectCheckout: value.requires.projectCheckout,
      gitCheckout: value.requires.gitCheckout,
      gitRemote: value.requires.gitRemote,
      projectless: value.requires.projectless,
    },
    inputs: value.inputs,
    acceptsEmptyInputs: value.acceptsEmptyInputs,
    availability,
    machineAvailability,
    ...(machineInputs !== undefined ? { machineInputs } : {}),
    ...(machineAcceptsEmptyInputs !== undefined
      ? { machineAcceptsEmptyInputs }
      : {}),
    ...(machineProviderPluginId !== undefined
      ? { machineProviderPluginId }
      : {}),
  };
}

export function parseCachedEnvironmentProviderList(
  value: unknown,
): SystemEnvironmentProvider[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const providers: SystemEnvironmentProvider[] = [];
  for (const item of value) {
    const parsed = parseProvider(item);
    if (parsed === null) {
      return null;
    }
    providers.push(parsed);
  }
  return providers;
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

function pruneExcessEntries(
  currentKey: string,
  reservesCurrentKey: boolean,
): void {
  try {
    const otherKeys: string[] = [];
    let hasCurrentKey = false;
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const stored = window.localStorage.key(index);
      if (stored === currentKey) {
        hasCurrentKey = true;
        continue;
      }
      if (
        stored !== null &&
        (stored === ZERO_SCOPE_KEY || stored.startsWith(VERSION_PREFIX))
      ) {
        otherKeys.push(stored);
      }
    }
    const retainedOtherEntries = Math.max(
      0,
      MAX_ENTRIES - (reservesCurrentKey || hasCurrentKey ? 1 : 0),
    );
    for (
      let index = 0;
      index < otherKeys.length - retainedOtherEntries;
      index += 1
    ) {
      const key = otherKeys[index];
      if (key !== undefined) window.localStorage.removeItem(key);
    }
  } catch {}
}

export function environmentProviderListCacheKey({
  projectId,
  hostId,
}: {
  projectId: string | null;
  hostId: string | null;
}): string {
  return [CACHE_PREFIX, CACHE_VERSION, projectId ?? "-", hostId ?? "-"].join(
    ".",
  );
}

export function readCachedEnvironmentProviderList(
  key: string,
): SystemEnvironmentProvider[] | null {
  try {
    pruneOtherVersions();
    pruneExcessEntries(key, false);
    const stored = storage.getItem(key, null);
    if (stored === null) return null;
    return parseCachedEnvironmentProviderList(stored);
  } catch {
    return null;
  }
}

export function writeCachedEnvironmentProviderList(
  key: string,
  value: SystemEnvironmentProvider[],
): void {
  pruneOtherVersions();
  pruneExcessEntries(key, true);
  try {
    storage.setItem(key, value);
  } catch {}
}
