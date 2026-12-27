import {
  cliCommand,
  defineCli,
  defineRpcContract,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  CHRONOLOGICAL_SORTS,
  COLLAPSIBLE_SECTION_IDS,
  defaultPreferences,
  getPreferenceDefault,
  isPreferenceKey,
  ORGANIZATION_MODES,
  parsePreferenceValue,
  parseStoredPreferenceValue,
  PREFERENCE_KEYS,
  PREFERENCES_CHANGED_CHANNEL,
  preferenceDefinitions,
  SORT_DIRECTIONS,
  THREAD_LIFECYCLES,
  THREAD_ROW_ACTION_LIMIT,
  type PreferenceKey,
  type PreferenceValue,
  type PreferenceValues,
} from "./shared/preferences.js";

const PREFERENCE_DESCRIPTIONS: Record<PreferenceKey, string> = {
  showProviderIcons: "Show each thread's agent provider icon before its title.",
  showRowMetadata:
    "Show plugin metadata, such as pull request status, on each thread row.",
  showEmptyProjects:
    "Show project groups that have no visible threads when organized by project.",
  threadLifecycles:
    "Thread lifecycles shown in the list: active, archived, or both. At least one is required.",
  organizationMode:
    "How the list groups threads: by project, chronologically with custom sections, or by machine.",
  environmentGrouping:
    "Whether sibling threads sharing a worktree collapse into one row. auto groups them in every organization except chronological.",
  groupByReadStatus:
    "List threads that show an unread dot above the rest, keeping the selected sort within each group. The open thread keeps its place until another thread is opened.",
  chronologicalSort: "Sort field for the chronological organization.",
  sortDirection: "Sort direction; default keeps the field's natural direction.",
  sectionOrder: "Top-level order when organized by project.",
  manualSectionOrder: "Top-level order when organized chronologically.",
  machineSectionOrder: "Top-level order when organized by machine.",
  hiddenGroups:
    "Groups moved into More: threads, project:<id>, section:<id>, or machine:<id>.",
  rowActions: `Up to ${THREAD_ROW_ACTION_LIMIT} quick actions shown on a thread row's hover, left to right before its actions menu, as thread action keys: bb--core/split, bb--core/copyLink, bb--core/read, bb--core/pin, thread-list/move, bb--core/rename, bb--core/archive, or a plugin's <pluginId>/<actionId>. Bare legacy ids such as archive and core/<id> keys are accepted. An empty list shows only the menu.`,
  collapsedSections: "Built-in sections (pinned, threads) that are collapsed.",
  collapsedProjects: "Project ids whose rows are collapsed.",
  collapsedThreads: "Thread ids whose child threads are collapsed.",
  collapsedEnvironments: "Environment ids whose rows are collapsed.",
  collapsedThreadSections: "Custom section ids that are collapsed.",
  collapsedMachines: "Machine ids whose rows are collapsed.",
};

function describePreference(key: PreferenceKey): string {
  return PREFERENCE_DESCRIPTIONS[key];
}

const PREFERENCE_KV_PREFIX = "preference:";
const MIGRATION_KV_KEY = "migration:ui-preferences:v1";

const preferenceKeySchema = z.enum(
  PREFERENCE_KEYS as [PreferenceKey, ...PreferenceKey[]],
);

const listItemSchema = z.string().min(1).max(1_024);
const stringListSchema = z.array(listItemSchema).max(10_000);

const preferenceValuesSchema = z.object({
  showProviderIcons: z.boolean(),
  showRowMetadata: z.boolean(),
  showEmptyProjects: z.boolean(),
  threadLifecycles: z.array(z.enum(THREAD_LIFECYCLES)).min(1).max(2),
  organizationMode: z.enum(ORGANIZATION_MODES),
  environmentGrouping: z.union([z.literal("auto"), z.boolean()]),
  groupByReadStatus: z.boolean(),
  chronologicalSort: z.enum(CHRONOLOGICAL_SORTS),
  sortDirection: z.enum(SORT_DIRECTIONS),
  sectionOrder: stringListSchema,
  manualSectionOrder: stringListSchema,
  machineSectionOrder: stringListSchema,
  hiddenGroups: z.array(z.string()).max(10_000),
  rowActions: z.array(z.string()).max(THREAD_ROW_ACTION_LIMIT),
  collapsedSections: z.array(z.enum(COLLAPSIBLE_SECTION_IDS)).max(10_000),
  collapsedProjects: stringListSchema,
  collapsedThreads: stringListSchema,
  collapsedEnvironments: stringListSchema,
  collapsedThreadSections: stringListSchema,
  collapsedMachines: stringListSchema,
}) satisfies z.ZodType<PreferenceValues>;

export const threadListRpcContract = defineRpcContract({
  listPreferences: {
    input: z.null(),
    output: z.object({ preferences: preferenceValuesSchema }).strict(),
  },
  setPreference: {
    input: z
      .object({
        key: preferenceKeySchema,
        value: z.unknown(),
        origin: z.string().min(1).optional(),
      })
      .strict(),
    output: z.object({ key: preferenceKeySchema, value: z.unknown() }).strict(),
  },
  resetPreference: {
    input: z.object({ key: preferenceKeySchema }).strict(),
    output: z.object({ key: preferenceKeySchema, value: z.unknown() }).strict(),
  },
});

function kvKey(key: PreferenceKey): string {
  return `${PREFERENCE_KV_PREFIX}${key}`;
}

export function createPreferenceStore(bb: BbPluginApi) {
  async function read<Key extends PreferenceKey>(
    key: Key,
  ): Promise<PreferenceValue<Key>> {
    const stored = await bb.storage.kv.get<unknown>(kvKey(key));
    if (stored === undefined) return getPreferenceDefault(key);
    const parsed = parseStoredPreferenceValue(key, stored);
    if (parsed.success) return parsed.value;
    bb.log.warn(
      `stored preference ${key} is invalid (${parsed.message}); using the default`,
    );
    return getPreferenceDefault(key);
  }

  async function readAll(): Promise<PreferenceValues> {
    const values = defaultPreferences();
    await Promise.all(
      PREFERENCE_KEYS.map(async (key) => {
        (values as Record<PreferenceKey, unknown>)[key] = await read(key);
      }),
    );
    return values;
  }

  async function write<Key extends PreferenceKey>(
    key: Key,
    value: unknown,
    origin: string | null,
  ): Promise<PreferenceValue<Key>> {
    const parsed = parsePreferenceValue(key, value);
    if (!parsed.success) {
      throw new PreferenceValidationError(key, parsed.message);
    }
    await bb.storage.kv.set(kvKey(key), parsed.value);
    bb.realtime.publish(PREFERENCES_CHANGED_CHANNEL, {
      key,
      value: parsed.value,
      origin,
    });
    return parsed.value;
  }

  async function reset<Key extends PreferenceKey>(
    key: Key,
  ): Promise<PreferenceValue<Key>> {
    await bb.storage.kv.delete(kvKey(key));
    const value = getPreferenceDefault(key);
    bb.realtime.publish(PREFERENCES_CHANGED_CHANNEL, {
      key,
      value,
      origin: null,
    });
    return value;
  }

  return { read, readAll, write, reset };
}

export class PreferenceValidationError extends Error {
  constructor(
    readonly key: PreferenceKey,
    readonly detail: string,
  ) {
    super(`Invalid value for ${key}: ${detail}`);
    this.name = "PreferenceValidationError";
  }
}

export async function migrateFromUiPreferences(
  bb: BbPluginApi,
): Promise<{ migrated: PreferenceKey[] }> {
  const done = await bb.storage.kv.get<boolean>(MIGRATION_KV_KEY);
  if (done === true) return { migrated: [] };
  const migrated: PreferenceKey[] = [];
  let entries: Record<string, { value: unknown } | undefined>;
  try {
    const response = await bb.sdk.system.uiPreferences.list();
    entries = response.preferences as Record<
      string,
      { value: unknown } | undefined
    >;
  } catch (error) {
    bb.log.warn(
      `could not read bb's sidebar preferences to migrate them: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { migrated };
  }
  for (const key of PREFERENCE_KEYS) {
    const existing = await bb.storage.kv.get<unknown>(kvKey(key));
    if (existing !== undefined) continue;
    const legacyKey = preferenceDefinitions[key].legacyKey;
    if (legacyKey === null) continue;
    const legacy = entries[legacyKey];
    if (legacy === undefined) continue;
    const parsed = parsePreferenceValue(key, legacy.value);
    if (!parsed.success) continue;
    if (
      JSON.stringify(parsed.value) === JSON.stringify(getPreferenceDefault(key))
    ) {
      continue;
    }
    await bb.storage.kv.set(kvKey(key), parsed.value);
    migrated.push(key);
  }
  await bb.storage.kv.set(MIGRATION_KV_KEY, true);
  return { migrated };
}

function parseCliValue(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function requireCliPreferenceKey(raw: string): PreferenceKey {
  if (isPreferenceKey(raw)) return raw;
  throw new PluginCliError(`Unknown preference: ${raw}`, {
    code: "unknown_preference",
    hint: `Known preferences: ${PREFERENCE_KEYS.join(", ")}.`,
  });
}

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

export default async function threadListPlugin(bb: BbPluginApi) {
  const store = createPreferenceStore(bb);

  bb.rpc.register(threadListRpcContract, {
    async listPreferences() {
      return { preferences: await store.readAll() };
    },
    async setPreference({ key, value, origin }) {
      return { key, value: await store.write(key, value, origin ?? null) };
    },
    async resetPreference({ key }) {
      return { key, value: await store.reset(key) };
    },
  });

  bb.cli.register(
    defineCli({
      name: bb.pluginId,
      summary:
        "Inspect and change the sidebar thread list's layout preferences",
      description:
        "Organization mode, sort, section order, hidden groups, and collapsed groups for bb's sidebar thread list. Values are JSON; a bare word is read as a string.",
      commands: {
        "prefs list": cliCommand({
          summary: "List every preference and its current value",
          options: { json: JSON_OPTION },
          async run(input) {
            const values = await store.readAll();
            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(values) };
            }
            return {
              exitCode: 0,
              stdout: PREFERENCE_KEYS.map(
                (key) =>
                  `${key}\t${JSON.stringify(values[key])}\t${describePreference(key)}`,
              ).join("\n"),
            };
          },
        }),
        "prefs get": cliCommand({
          summary: "Print one preference",
          positionals: [
            { name: "key", description: "Preference name", required: true },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const key = requireCliPreferenceKey(input.positionals.key);
            const value = await store.read(key);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ key, value })
                : JSON.stringify(value),
            };
          },
        }),
        "prefs set": cliCommand({
          summary: "Set one preference",
          positionals: [
            { name: "key", description: "Preference name", required: true },
            {
              name: "value",
              description:
                'JSON value, e.g. \'"machine"\' or \'["pinned","threads"]\'',
              required: true,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const key = requireCliPreferenceKey(input.positionals.key);
            try {
              const value = await store.write(
                key,
                parseCliValue(input.positionals.value),
                null,
              );
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ key, value })
                  : `${key} = ${JSON.stringify(value)}`,
              };
            } catch (error) {
              if (error instanceof PreferenceValidationError) {
                throw new PluginCliError(error.message, {
                  code: "invalid_preference_value",
                  hint: describePreference(key),
                });
              }
              throw error;
            }
          },
        }),
        "prefs reset": cliCommand({
          summary: "Restore one preference to its default",
          positionals: [
            { name: "key", description: "Preference name", required: true },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const key = requireCliPreferenceKey(input.positionals.key);
            const value = await store.reset(key);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ key, value })
                : `${key} = ${JSON.stringify(value)}`,
            };
          },
        }),
      },
    }),
  );

  const { migrated } = await migrateFromUiPreferences(bb);
  if (migrated.length > 0) {
    bb.log.info(
      `migrated sidebar preferences from bb settings: ${migrated.join(", ")}`,
    );
  }
}
