import { z } from "zod";
import { availableModelSchema } from "./provider-types.js";
import { sessionOptionSelectionsSchema } from "./shared-types.js";
import { threadSessionOptionSchema } from "./thread-session-option.js";
import {
  THREAD_PROVIDER_COMMANDS_STATE_KIND,
  THREAD_PROVIDER_MODEL_CATALOG_STATE_KIND,
  THREAD_SESSION_OPTIONS_STATE_KIND,
} from "./thread-session-options-helpers.js";

export {
  threadSessionOptionSchema,
  threadSessionOptionValueSchema,
  type ThreadSessionOption,
  type ThreadSessionOptionValue,
} from "./thread-session-option.js";

export {
  CORE_THREAD_STATE_PLUGIN_ID,
  THREAD_PROVIDER_COMMANDS_STATE_KIND,
  THREAD_PROVIDER_MODEL_CATALOG_STATE_KIND,
  THREAD_SESSION_OPTIONS_STATE_KIND,
  THREAD_SESSION_OPTION_SELECTIONS_STATE_KIND,
  applySessionOptionSelectionPatch,
  collectDeclaredSessionOptions,
  describeSessionOptionConflict,
  effectiveSessionOptionSelections,
  modelSessionOptionConflict,
  pendingSessionOptionSelections,
  type SessionOptionConflict,
  type SessionOptionSelectionPatch,
  type SessionOptionSelectionPatchResult,
} from "./thread-session-options-helpers.js";

export const threadProviderModelCatalogStateSchema = z.object({
  models: z.array(availableModelSchema).max(1000),
  selectedOnlyModels: z.array(availableModelSchema).max(1000),
});

export const threadProviderCommandSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  inputHint: z.string().min(1).optional(),
});
export type ThreadProviderCommand = z.infer<typeof threadProviderCommandSchema>;

export const threadProviderCommandsStateSchema = z.object({
  commands: z.array(threadProviderCommandSchema).max(500),
});
export type ThreadProviderCommandsState = z.infer<
  typeof threadProviderCommandsStateSchema
>;

export const threadSessionOptionsStateSchema = z.object({
  options: z.array(threadSessionOptionSchema).max(64),
});
export type ThreadSessionOptionsState = z.infer<
  typeof threadSessionOptionsStateSchema
>;

export const threadSessionOptionSelectionsStateSchema = z.object({
  selections: sessionOptionSelectionsSchema,
});
export type ThreadSessionOptionSelectionsState = z.infer<
  typeof threadSessionOptionSelectionsStateSchema
>;

const CORE_THREAD_STATE_SCHEMAS = {
  [THREAD_PROVIDER_MODEL_CATALOG_STATE_KIND]:
    threadProviderModelCatalogStateSchema,
  [THREAD_PROVIDER_COMMANDS_STATE_KIND]: threadProviderCommandsStateSchema,
  [THREAD_SESSION_OPTIONS_STATE_KIND]: threadSessionOptionsStateSchema,
} as const;

export function coreThreadStateSchema(kind: string): z.ZodType | null {
  return Object.hasOwn(CORE_THREAD_STATE_SCHEMAS, kind)
    ? CORE_THREAD_STATE_SCHEMAS[kind as keyof typeof CORE_THREAD_STATE_SCHEMAS]
    : null;
}
