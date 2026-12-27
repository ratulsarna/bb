import type {
  AvailableModel,
  ModelReasoningEffort,
  ModelServiceTier,
  ThreadSessionOption,
  ThreadSessionOptionValue,
} from "@bb/domain";
import { createLastKnownCache } from "@/lib/last-known-cache";

export interface CachedModelCatalog {
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
}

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

function parseReasoningEffort(value: unknown): ModelReasoningEffort | null {
  if (!isRecord(value)) return null;
  if (
    !isNonEmptyString(value.reasoningEffort) ||
    typeof value.description !== "string"
  ) {
    return null;
  }
  const label = parseOptionalNonEmptyString(value.label);
  if (!label.ok) return null;
  return {
    reasoningEffort: value.reasoningEffort,
    ...(label.value === undefined ? {} : { label: label.value }),
    description: value.description,
  };
}

function parseServiceTier(value: unknown): ModelServiceTier | null {
  if (!isRecord(value) || !isNonEmptyString(value.id)) return null;
  const label = parseOptionalNonEmptyString(value.label);
  const description = parseOptionalNonEmptyString(value.description);
  if (!label.ok || !description.ok) return null;
  return {
    id: value.id,
    ...(label.value === undefined ? {} : { label: label.value }),
    ...(description.value === undefined
      ? {}
      : { description: description.value }),
  };
}

function parseSessionOptionValue(
  value: unknown,
): ThreadSessionOptionValue | null {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.label)
  ) {
    return null;
  }
  const description = parseOptionalNonEmptyString(value.description);
  const group = parseOptionalNonEmptyString(value.group);
  if (!description.ok || !group.ok) return null;
  return {
    id: value.id,
    label: value.label,
    ...(description.value === undefined
      ? {}
      : { description: description.value }),
    ...(group.value === undefined ? {} : { group: group.value }),
  };
}

function parseSessionOption(value: unknown): ThreadSessionOption | null {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.label)
  ) {
    return null;
  }
  const description = parseOptionalNonEmptyString(value.description);
  const category = parseOptionalNonEmptyString(value.category);
  if (!description.ok || !category.ok) return null;
  const base = {
    id: value.id,
    label: value.label,
    ...(description.value === undefined
      ? {}
      : { description: description.value }),
    ...(category.value === undefined ? {} : { category: category.value }),
  };
  if (value.type === "select") {
    if (
      typeof value.value !== "string" ||
      !Array.isArray(value.values) ||
      value.values.length > 1000
    ) {
      return null;
    }
    const values: ThreadSessionOptionValue[] = [];
    for (const entry of value.values) {
      const parsed = parseSessionOptionValue(entry);
      if (parsed === null) return null;
      values.push(parsed);
    }
    return { ...base, type: "select", value: value.value, values };
  }
  if (value.type === "boolean") {
    if (typeof value.value !== "boolean") return null;
    if (value.fixed !== undefined && typeof value.fixed !== "boolean") {
      return null;
    }
    return {
      ...base,
      type: "boolean",
      value: value.value,
      ...(value.fixed === undefined ? {} : { fixed: value.fixed }),
    };
  }
  return null;
}

function parseAvailableModel(value: unknown): AvailableModel | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== "string" ||
    typeof value.model !== "string" ||
    typeof value.displayName !== "string" ||
    typeof value.description !== "string" ||
    !isNonEmptyString(value.defaultReasoningEffort) ||
    typeof value.isDefault !== "boolean"
  ) {
    return null;
  }
  const routeProviderId = parseOptionalNonEmptyString(value.routeProviderId);
  if (!routeProviderId.ok) return null;
  const rawDiscovery = value.reasoningDiscovery;
  const reasoningDiscovery =
    rawDiscovery === undefined ? "known" : rawDiscovery;
  if (reasoningDiscovery !== "unknown" && reasoningDiscovery !== "known") {
    return null;
  }
  if (!Array.isArray(value.supportedReasoningEfforts)) return null;
  const supportedReasoningEfforts: ModelReasoningEffort[] = [];
  for (const entry of value.supportedReasoningEfforts) {
    const parsed = parseReasoningEffort(entry);
    if (parsed === null) return null;
    supportedReasoningEfforts.push(parsed);
  }
  let supportedServiceTiers: ModelServiceTier[] | undefined;
  if (value.supportedServiceTiers !== undefined) {
    if (!Array.isArray(value.supportedServiceTiers)) return null;
    supportedServiceTiers = [];
    for (const entry of value.supportedServiceTiers) {
      const parsed = parseServiceTier(entry);
      if (parsed === null) return null;
      supportedServiceTiers.push(parsed);
    }
  }
  let sessionOptions: ThreadSessionOption[] | undefined;
  if (value.sessionOptions !== undefined) {
    if (
      !Array.isArray(value.sessionOptions) ||
      value.sessionOptions.length > 64
    ) {
      return null;
    }
    sessionOptions = [];
    for (const entry of value.sessionOptions) {
      const parsed = parseSessionOption(entry);
      if (parsed === null) return null;
      sessionOptions.push(parsed);
    }
  }
  return {
    id: value.id,
    model: value.model,
    displayName: value.displayName,
    ...(routeProviderId.value === undefined
      ? {}
      : { routeProviderId: routeProviderId.value }),
    description: value.description,
    reasoningDiscovery,
    supportedReasoningEfforts,
    defaultReasoningEffort: value.defaultReasoningEffort,
    ...(supportedServiceTiers === undefined ? {} : { supportedServiceTiers }),
    ...(sessionOptions === undefined ? {} : { sessionOptions }),
    isDefault: value.isDefault,
  };
}

export function parseCachedModelCatalog(
  value: unknown,
): CachedModelCatalog | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.models) ||
    !Array.isArray(value.selectedOnlyModels)
  ) {
    return null;
  }
  const models: AvailableModel[] = [];
  for (const entry of value.models) {
    const parsed = parseAvailableModel(entry);
    if (parsed === null) return null;
    models.push(parsed);
  }
  const selectedOnlyModels: AvailableModel[] = [];
  for (const entry of value.selectedOnlyModels) {
    const parsed = parseAvailableModel(entry);
    if (parsed === null) return null;
    selectedOnlyModels.push(parsed);
  }
  return { models, selectedOnlyModels };
}

const cachedModelCatalogSchema = {
  safeParse(input: unknown) {
    const data = parseCachedModelCatalog(input);
    return data === null
      ? { success: false as const }
      : { success: true as const, data };
  },
} as Parameters<typeof createLastKnownCache<CachedModelCatalog>>[0]["schema"];

const modelCatalogCache = createLastKnownCache<CachedModelCatalog>({
  prefix: "bb.model-catalog",
  version: "1",
  schema: cachedModelCatalogSchema,
  maxEntries: 8,
  obsoletePrefixes: ["bb.claude-model-catalog"],
});

export function modelCatalogCacheKey({
  environmentId,
  hostId,
  providerId,
  projectId = null,
}: {
  environmentId: string | null;
  hostId: string | null;
  providerId: string | null;
  projectId?: string | null;
}): string {
  return projectId === null
    ? modelCatalogCache.key(environmentId, hostId, providerId)
    : modelCatalogCache.key(environmentId, hostId, providerId, projectId);
}

export const readCachedModelCatalog = modelCatalogCache.read;
export const writeCachedModelCatalog = modelCatalogCache.write;
export const clearCachedModelCatalogs = modelCatalogCache.clear;
