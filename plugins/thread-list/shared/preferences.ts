const STRING_MAX_LENGTH = 1_024;
const LIST_MAX_LENGTH = 10_000;

export const ORGANIZATION_MODES = [
  "project",
  "chronological",
  "machine",
] as const;
export type OrganizationMode = (typeof ORGANIZATION_MODES)[number];

export const CHRONOLOGICAL_SORTS = [
  "updated",
  "created",
  "alpha",
  "none",
] as const;
export type ChronologicalSort = (typeof CHRONOLOGICAL_SORTS)[number];

export const SORT_DIRECTIONS = ["default", "ascending", "descending"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export type EnvironmentGrouping = "auto" | boolean;

export const THREAD_LIFECYCLES = ["active", "archived"] as const;
export type ThreadLifecycle = (typeof THREAD_LIFECYCLES)[number];

export const COLLAPSIBLE_SECTION_IDS = ["pinned", "threads"] as const;
export type CollapsibleSectionId = (typeof COLLAPSIBLE_SECTION_IDS)[number];

export const THREAD_ROW_ACTION_LIMIT = 3;
const LEGACY_THREAD_ROW_ACTION_KEYS = {
  split: "bb--core/split",
  copyLink: "bb--core/copyLink",
  read: "bb--core/read",
  pin: "bb--core/pin",
  move: "thread-list/move",
  rename: "bb--core/rename",
  archive: "bb--core/archive",
} as const;
type LegacyThreadRowActionId = keyof typeof LEGACY_THREAD_ROW_ACTION_KEYS;
const LEGACY_CORE_KEY_PREFIX = "core/";
const THREAD_ROW_ACTION_KEY_PATTERN = /^[^/\s]+\/[^/\s]+$/;
const HIDDEN_GROUP_ENTITY_PATTERN = /^(project|section|machine):\S+$/;

function isLegacyThreadRowActionId(
  value: string,
): value is LegacyThreadRowActionId {
  return Object.hasOwn(LEGACY_THREAD_ROW_ACTION_KEYS, value);
}

function migrateThreadRowActionKey(value: string): string {
  if (isLegacyThreadRowActionId(value)) {
    return LEGACY_THREAD_ROW_ACTION_KEYS[value];
  }
  return value.startsWith(LEGACY_CORE_KEY_PREFIX) ? `bb--${value}` : value;
}

type ValidationResult<T> =
  | { success: true; value: T }
  | { success: false; message: string };

type Validator<T> = (value: unknown) => ValidationResult<T>;

function validateBoolean(value: unknown): ValidationResult<boolean> {
  if (typeof value === "boolean") return { success: true, value };
  return { success: false, message: "Expected boolean" };
}

function validateEnum<T extends string>(allowed: readonly T[]): Validator<T> {
  return (value: unknown) => {
    if (
      typeof value === "string" &&
      (allowed as readonly string[]).includes(value)
    ) {
      return { success: true, value: value as T };
    }
    return {
      success: false,
      message: `Expected one of: ${allowed.join(", ")}`,
    };
  };
}

function isNonEmptyBoundedString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= STRING_MAX_LENGTH
  );
}

function validateStringList(value: unknown): ValidationResult<string[]> {
  if (!Array.isArray(value)) {
    return { success: false, message: "Expected array" };
  }
  if (value.length > LIST_MAX_LENGTH) {
    return {
      success: false,
      message: `Expected at most ${LIST_MAX_LENGTH} items`,
    };
  }
  for (const item of value) {
    if (!isNonEmptyBoundedString(item)) {
      return {
        success: false,
        message: `Expected non-empty string up to ${STRING_MAX_LENGTH} characters`,
      };
    }
  }
  return { success: true, value: [...(value as string[])] };
}

function validateEnvironmentGrouping(
  value: unknown,
): ValidationResult<EnvironmentGrouping> {
  if (value === "auto" || typeof value === "boolean") {
    return { success: true, value };
  }
  return { success: false, message: 'Expected "auto" or boolean' };
}

function validateThreadLifecycles(
  value: unknown,
): ValidationResult<ThreadLifecycle[]> {
  if (!Array.isArray(value)) {
    return { success: false, message: "Expected array" };
  }
  if (value.length < 1 || value.length > 2) {
    return { success: false, message: "Expected 1 or 2 lifecycles" };
  }
  const seen = new Set<ThreadLifecycle>();
  for (const item of value) {
    if (item !== "active" && item !== "archived") {
      return {
        success: false,
        message: 'Expected "active" or "archived"',
      };
    }
    if (seen.has(item)) {
      return { success: false, message: "Duplicate lifecycle value" };
    }
    seen.add(item);
  }
  return { success: true, value: [...seen] };
}

function validateHiddenGroups(value: unknown): ValidationResult<string[]> {
  if (!Array.isArray(value)) {
    return { success: false, message: "Expected array" };
  }
  if (value.length > LIST_MAX_LENGTH) {
    return {
      success: false,
      message: `Expected at most ${LIST_MAX_LENGTH} items`,
    };
  }
  const deduped = new Set<string>();
  for (const item of value) {
    if (
      item !== "threads" &&
      (!isNonEmptyBoundedString(item) ||
        !HIDDEN_GROUP_ENTITY_PATTERN.test(item))
    ) {
      return { success: false, message: "Invalid hidden group id" };
    }
    deduped.add(item);
  }
  return { success: true, value: [...deduped] };
}

function parseThreadRowActionKey(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") {
    return { success: false, message: "Expected string" };
  }
  const migrated = migrateThreadRowActionKey(value);
  if (!THREAD_ROW_ACTION_KEY_PATTERN.test(migrated)) {
    return {
      success: false,
      message: "Row actions are thread action keys: <owner>/<id>",
    };
  }
  return { success: true, value: migrated };
}

function validateRowActions(value: unknown): ValidationResult<string[]> {
  if (!Array.isArray(value)) {
    return { success: false, message: "Expected array" };
  }
  if (value.length > LIST_MAX_LENGTH) {
    return {
      success: false,
      message: `Expected at most ${LIST_MAX_LENGTH} items`,
    };
  }
  const deduped = new Set<string>();
  for (const item of value) {
    const parsed = parseThreadRowActionKey(item);
    if (!parsed.success) return parsed;
    deduped.add(parsed.value);
  }
  const result = [...deduped];
  if (result.length > THREAD_ROW_ACTION_LIMIT) {
    return {
      success: false,
      message: `Choose at most ${THREAD_ROW_ACTION_LIMIT} row actions`,
    };
  }
  return { success: true, value: result };
}

function validateCollapsibleSections(
  value: unknown,
): ValidationResult<CollapsibleSectionId[]> {
  if (!Array.isArray(value)) {
    return { success: false, message: "Expected array" };
  }
  if (value.length > LIST_MAX_LENGTH) {
    return {
      success: false,
      message: `Expected at most ${LIST_MAX_LENGTH} items`,
    };
  }
  const result: CollapsibleSectionId[] = [];
  for (const item of value) {
    if (item !== "pinned" && item !== "threads") {
      return { success: false, message: 'Expected "pinned" or "threads"' };
    }
    result.push(item);
  }
  return { success: true, value: result };
}

function definePreference<T>(
  validate: Validator<T>,
  defaultValue: T,
  legacyKey: string | null,
) {
  return { validate, defaultValue, legacyKey };
}

export const preferenceDefinitions = {
  showProviderIcons: definePreference(validateBoolean, true, null),
  showRowMetadata: definePreference(validateBoolean, false, null),
  showEmptyProjects: definePreference(validateBoolean, true, null),
  threadLifecycles: definePreference(
    validateThreadLifecycles,
    ["active"] as ThreadLifecycle[],
    null,
  ),
  organizationMode: definePreference(
    validateEnum(ORGANIZATION_MODES),
    "chronological" as OrganizationMode,
    "sidebar.organizationMode",
  ),
  environmentGrouping: definePreference(
    validateEnvironmentGrouping,
    "auto" as EnvironmentGrouping,
    "sidebar.threadGrouping.environment",
  ),
  groupByReadStatus: definePreference(validateBoolean, false, null),
  chronologicalSort: definePreference(
    validateEnum(CHRONOLOGICAL_SORTS),
    "updated" as ChronologicalSort,
    "sidebar.chronologicalSort",
  ),
  sortDirection: definePreference(
    validateEnum(SORT_DIRECTIONS),
    "default" as SortDirection,
    "sidebar.sortDirection",
  ),
  sectionOrder: definePreference(
    validateStringList,
    ["pinned", "projects", "threads"],
    "sidebar.sectionOrder",
  ),
  manualSectionOrder: definePreference(
    validateStringList,
    ["pinned", "sections", "threads"],
    "sidebar.manualSectionOrder",
  ),
  machineSectionOrder: definePreference(
    validateStringList,
    ["pinned", "machines", "threads"],
    "sidebar.machineSectionOrder",
  ),
  hiddenGroups: definePreference(
    validateHiddenGroups,
    [],
    "sidebar.hiddenGroups",
  ),
  rowActions: definePreference(validateRowActions, ["bb--core/archive"], null),
  collapsedSections: definePreference(
    validateCollapsibleSections,
    [] as CollapsibleSectionId[],
    null,
  ),
  collapsedProjects: definePreference(validateStringList, [], null),
  collapsedThreads: definePreference(validateStringList, [], null),
  collapsedEnvironments: definePreference(validateStringList, [], null),
  collapsedThreadSections: definePreference(validateStringList, [], null),
  collapsedMachines: definePreference(validateStringList, [], null),
} as const;

export type PreferenceKey = keyof typeof preferenceDefinitions;
export const PREFERENCE_KEYS = Object.keys(
  preferenceDefinitions,
) as PreferenceKey[];

export type PreferenceValue<Key extends PreferenceKey> =
  (typeof preferenceDefinitions)[Key]["defaultValue"];
export type PreferenceValues = {
  [Key in PreferenceKey]: PreferenceValue<Key>;
};

export function isPreferenceKey(value: string): value is PreferenceKey {
  return Object.hasOwn(preferenceDefinitions, value);
}

export function getPreferenceDefault<Key extends PreferenceKey>(
  key: Key,
): PreferenceValue<Key> {
  return preferenceDefinitions[key].defaultValue as PreferenceValue<Key>;
}

export function defaultPreferences(): PreferenceValues {
  return Object.fromEntries(
    PREFERENCE_KEYS.map((key) => [key, getPreferenceDefault(key)]),
  ) as PreferenceValues;
}

export type PreferenceParseResult<Key extends PreferenceKey> =
  | { success: true; value: PreferenceValue<Key> }
  | { success: false; message: string };

export function parsePreferenceValue<Key extends PreferenceKey>(
  key: Key,
  value: unknown,
): PreferenceParseResult<Key> {
  const validate = preferenceDefinitions[key].validate as Validator<
    PreferenceValue<Key>
  >;
  return validate(value);
}

export function parseStoredPreferenceValue<Key extends PreferenceKey>(
  key: Key,
  value: unknown,
): PreferenceParseResult<Key> {
  return parsePreferenceValue(
    key,
    key === "rowActions" ? knownRowActions(value) : value,
  );
}

function knownRowActions(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const known = value.flatMap((id) => {
    const parsed = parseThreadRowActionKey(id);
    return parsed.success ? [parsed.value] : [];
  });
  return [...new Set(known)].slice(0, THREAD_ROW_ACTION_LIMIT);
}

export const PREFERENCES_CHANGED_CHANNEL = "preferences";

export const preferencesChangedSignalSchema = {
  safeParse(payload: unknown):
    | {
        success: true;
        data: { key: PreferenceKey; value: unknown; origin: string | null };
      }
    | { success: false } {
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    ) {
      return { success: false };
    }
    const record = payload as Record<string, unknown>;
    for (const prop of Object.keys(record)) {
      if (prop !== "key" && prop !== "value" && prop !== "origin") {
        return { success: false };
      }
    }
    if (!Object.hasOwn(record, "key") || !Object.hasOwn(record, "origin")) {
      return { success: false };
    }
    const key = record.key;
    const origin = record.origin;
    if (typeof key !== "string" || !isPreferenceKey(key)) {
      return { success: false };
    }
    if (origin !== null && typeof origin !== "string") {
      return { success: false };
    }
    return {
      success: true,
      data: { key, value: record.value, origin },
    };
  },
};
