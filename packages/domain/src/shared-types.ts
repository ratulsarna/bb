import { z } from "zod";
import {
  instructionModeValues,
  permissionEscalationValues,
  permissionModeValues,
  promptMentionCommandTriggerValues,
  type PermissionMode,
} from "./execution-options.js";
import { jsonObjectSchema } from "./json-value.js";

export {
  DEFAULT_SERVICE_TIER,
  clampPermissionModeToCeiling,
  compareReasoningLevels,
  instructionModeValues,
  isStandardReasoningLevel,
  permissionEscalationValues,
  permissionModeRank,
  permissionModeValues,
  promptMentionCommandTriggerValues,
  reasoningLevelValues,
  runtimePermissionScopeValues,
  standardReasoningLevelRank,
  type InstructionMode,
  type PermissionEscalation,
  type PermissionMode,
  type PromptMentionCommandTrigger,
  type ReasoningLevel,
  type RuntimePermissionScope,
  type ServiceTier,
  type StandardReasoningLevel,
} from "./execution-options.js";

export {
  createBuiltinPlanCommandTextInput,
  createStandaloneBuiltinClearCommandInput,
  createStandaloneBuiltinCompactCommandInput,
  flattenPromptInputGroups,
  isStandaloneBuiltinClearCommand,
  isStandaloneBuiltinCompactCommand,
  promptInputHasCommandMention,
  removeCommandMentionsFromPromptInput,
} from "./prompt-helpers.js";

export const reasoningLevelSchema = z.string().min(1);

export const serviceTierSchema = z.string().min(1);

export const instructionModeSchema = z.enum(instructionModeValues);

export const permissionModeSchema = z.enum(permissionModeValues);

export const permissionModeInputSchema = z
  .union([permissionModeSchema, z.literal("workspace-write")])
  .transform((permissionMode): PermissionMode =>
    permissionMode === "workspace-write" ? "accept-edits" : permissionMode,
  );

const legacyRecordedPermissionModeValues = [
  "workspace-write",
  "readonly",
] as const;
const recordedPermissionModeSchema = z.enum([
  ...permissionModeValues,
  ...legacyRecordedPermissionModeValues,
]);
export type RecordedPermissionMode = z.infer<
  typeof recordedPermissionModeSchema
>;

const permissionEscalationSchema = z.enum(permissionEscalationValues);

const promptInputVisibilityValues = ["agent-only"] as const;
const promptInputVisibilitySchema = z.enum(promptInputVisibilityValues);

const promptInputVisibilityFields = {
  visibility: promptInputVisibilitySchema.optional(),
};

const promptMentionPathSourceValues = ["workspace", "thread-storage"] as const;
const promptMentionPathSourceSchema = z.enum(promptMentionPathSourceValues);

const promptMentionPathEntryKindValues = ["file", "directory"] as const;
const promptMentionPathEntryKindSchema = z.enum(
  promptMentionPathEntryKindValues,
);

export const promptMentionCommandTriggerSchema = z.enum(
  promptMentionCommandTriggerValues,
);

const promptMentionCommandSourceValues = ["skill", "command"] as const;
const promptMentionCommandSourceSchema = z.enum(
  promptMentionCommandSourceValues,
);

const promptMentionCommandOriginValues = [
  "builtin",
  "project",
  "user",
] as const;
const promptMentionCommandOriginSchema = z.enum(
  promptMentionCommandOriginValues,
);
export type PromptMentionCommandOrigin = z.infer<
  typeof promptMentionCommandOriginSchema
>;

const canonicalPromptMentionResourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("thread"),
    threadId: z.string(),
    projectId: z.string().optional(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal("project"),
    projectId: z.string(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal("section"),
    sectionId: z.string(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal("path"),
    source: promptMentionPathSourceSchema,
    entryKind: promptMentionPathEntryKindSchema,
    path: z.string(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal("command"),
    trigger: promptMentionCommandTriggerSchema,
    name: z.string(),
    source: promptMentionCommandSourceSchema,
    origin: promptMentionCommandOriginSchema,
    label: z.string(),
    argumentHint: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("plugin"),
    pluginId: z.string(),
    icon: z.string().nullable().optional(),
    itemId: z.string(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal("attachment"),
    path: z.string(),
    label: z.string(),
  }),
]);

function normalizeLegacyPromptMentionResource(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }

  const record = value as Record<string, unknown>;
  if (record.kind !== "folder" || typeof record.folderId !== "string") {
    return value;
  }

  const { folderId, ...rest } = record;
  return { ...rest, kind: "section", sectionId: folderId };
}

export const promptMentionResourceSchema = z.preprocess(
  normalizeLegacyPromptMentionResource,
  canonicalPromptMentionResourceSchema,
);
export type PromptMentionResource = z.infer<typeof promptMentionResourceSchema>;

export const promptTextMentionSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  resource: promptMentionResourceSchema,
});
export type PromptTextMention = z.infer<typeof promptTextMentionSchema>;

export const promptInputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    text: z.string(),
    mentions: z.array(promptTextMentionSchema).default([]),
    ...promptInputVisibilityFields,
  }),
  z.object({
    type: z.literal("image"),
    url: z.string().url(),
    ...promptInputVisibilityFields,
  }),
  z.object({
    type: z.literal("localImage"),
    path: z.string(),
    sourceProjectId: z.string().min(1).optional(),
    hostId: z.string().min(1).optional(),
    ...promptInputVisibilityFields,
  }),
  z.object({
    type: z.literal("localFile"),
    path: z.string(),
    sourceProjectId: z.string().min(1).optional(),
    hostId: z.string().min(1).optional(),
    name: z.string().optional(),
    sizeBytes: z.number().int().nonnegative().optional(),
    mimeType: z.string().optional(),
    ...promptInputVisibilityFields,
  }),
]);
export type PromptInput = z.infer<typeof promptInputSchema>;

const threadExecutionSourceSchema = z.enum([
  "client/thread/start",
  "client/turn/requested",
  "client/turn/start",
]);
export type ThreadExecutionSource = z.infer<typeof threadExecutionSourceSchema>;

const callerExecutionInputSourceValues = [
  "explicit",
  "client-preference",
] as const;
export const callerExecutionInputSourceSchema = z.enum(
  callerExecutionInputSourceValues,
);
export type CallerExecutionInputSource = z.infer<
  typeof callerExecutionInputSourceSchema
>;

const threadExecutionOptionsSchema = z.object({
  model: z.string().optional(),
  serviceTier: serviceTierSchema.optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  permissionMode: permissionModeSchema.optional(),
  source: threadExecutionSourceSchema.optional(),
  seq: z.number().int().optional(),
});
export type ThreadExecutionOptions = z.infer<
  typeof threadExecutionOptionsSchema
>;

export const resolvedThreadExecutionOptionsSchema =
  threadExecutionOptionsSchema.extend({
    model: z.string().min(1),
    serviceTier: serviceTierSchema,
    reasoningLevel: reasoningLevelSchema,
    permissionMode: permissionModeSchema,
    source: threadExecutionSourceSchema,
  });
export type ResolvedThreadExecutionOptions = z.infer<
  typeof resolvedThreadExecutionOptionsSchema
>;

export const recordedThreadExecutionOptionsSchema =
  resolvedThreadExecutionOptionsSchema.extend({
    permissionMode: recordedPermissionModeSchema,
  });
export type RecordedThreadExecutionOptions = z.infer<
  typeof recordedThreadExecutionOptionsSchema
>;

export const runtimePermissionPolicySchema = z.discriminatedUnion(
  "permissionMode",
  [
    z.object({
      permissionMode: z.literal("accept-edits"),
      permissionScope: z.literal("workspace"),
      approvalReviewer: z.literal("user"),
      permissionEscalation: permissionEscalationSchema,
    }),
    z.object({
      permissionMode: z.literal("auto"),
      permissionScope: z.literal("workspace"),
      approvalReviewer: z.literal("automatic"),
      permissionEscalation: permissionEscalationSchema,
    }),
    z.object({
      permissionMode: z.literal("full"),
      permissionScope: z.literal("full"),
      approvalReviewer: z.null(),
      permissionEscalation: z.null(),
    }),
  ],
);
export type RuntimePermissionPolicy = z.infer<
  typeof runtimePermissionPolicySchema
>;

export const promptModeSchema = z.literal("plan");
export type PromptMode = z.infer<typeof promptModeSchema>;

export const sessionOptionValueSchema = z.union([z.string(), z.boolean()]);
export type SessionOptionValue = z.infer<typeof sessionOptionValueSchema>;

export const sessionOptionSelectionsSchema = z.record(
  z.string().min(1),
  sessionOptionValueSchema,
);
export type SessionOptionSelections = z.infer<
  typeof sessionOptionSelectionsSchema
>;

const runtimeThreadExecutionBaseOptionsSchema = z.object({
  model: z.string().min(1),
  serviceTier: serviceTierSchema,
  reasoningLevel: reasoningLevelSchema.optional(),
  promptMode: promptModeSchema.optional(),
  sessionOptions: sessionOptionSelectionsSchema.optional(),
  providerOptions: jsonObjectSchema,
});

export const runtimeThreadExecutionOptionsSchema =
  runtimeThreadExecutionBaseOptionsSchema.and(runtimePermissionPolicySchema);
export type RuntimeThreadExecutionOptions = z.infer<
  typeof runtimeThreadExecutionOptionsSchema
>;

export const projectExecutionDefaultsSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  serviceTier: serviceTierSchema,
  reasoningLevel: reasoningLevelSchema,
  permissionMode: permissionModeSchema,
});
export type ProjectExecutionDefaults = z.infer<
  typeof projectExecutionDefaultsSchema
>;
