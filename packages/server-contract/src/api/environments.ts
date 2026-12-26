import { z } from "zod";
import {
  environmentHolderSchema,
  environmentStatusSchema,
  FILE_LIST_QUERY_MAX_LENGTH,
  jsonValueSchema,
} from "@bb/domain";
import {
  commitActionResponseSchema,
  environmentNameSchema,
} from "./environment-client.js";
export {
  commitActionResponseSchema,
  environmentNameSchema,
  environmentRepoSchema,
  environmentReposResponseSchema,
  updateEnvironmentRequestSchema,
  type CommitActionResponse,
  type EnvironmentRepo,
  type EnvironmentReposResponse,
  type UpdateEnvironmentRequest,
} from "./environment-client.js";
import { apiErrorSchema } from "../errors.js";
import {
  environmentProviderInstanceKeySchema,
  pathListIncludeQueryValueSchema,
  workspacePathSearchFoldersSchema,
} from "./shared.js";
import { workspaceResolutionFailureSchema } from "@bb/host-daemon-contract/workspace";

export const environmentCleanupQuerySchema = z.object({
  recover: z.enum(["true", "false"]).default("false"),
});
export type EnvironmentCleanupQuery = z.input<
  typeof environmentCleanupQuerySchema
>;

export const createEnvironmentRequestSchema = z
  .object({
    projectId: z.string().min(1),
    hostId: z.string().min(1).optional(),
    machine: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("existing"), hostId: z.string().min(1) }),
        z.object({
          type: z.literal("new"),
          machineProviderId: z.string().min(1),
          inputs: jsonValueSchema.nullable().optional(),
        }),
      ])
      .optional(),
    provider: z
      .object({
        id: z.string().min(1),
        inputs: jsonValueSchema.optional(),
      })
      .strict()
      .optional(),
    name: environmentNameSchema.optional(),
    heldBy: environmentHolderSchema,
  })
  .strict();
export type CreateEnvironmentRequest = z.infer<
  typeof createEnvironmentRequestSchema
>;

export const listEnvironmentsQuerySchema = z.object({
  projectId: z.string().min(1).optional(),
  environmentProviderId: z.string().min(1).optional(),
  heldBy: environmentHolderSchema.optional(),
  hostId: z.string().min(1).optional(),
  instanceKey: environmentProviderInstanceKeySchema.optional(),
  path: z.string().min(1).optional(),
  status: environmentStatusSchema.optional(),
  limit: z.string().regex(/^\d+$/).optional(),
  offset: z.string().regex(/^\d+$/).optional(),
});
export type ListEnvironmentsQuery = z.infer<typeof listEnvironmentsQuerySchema>;

export const environmentPathsQuerySchema = z.object({
  query: z.string().min(1).max(FILE_LIST_QUERY_MAX_LENGTH).optional(),
  limit: z.string().regex(/^\d+$/).optional(),
  includeFiles: pathListIncludeQueryValueSchema,
  includeDirectories: pathListIncludeQueryValueSchema,
  folders: workspacePathSearchFoldersSchema.optional(),
});
export type EnvironmentPathsQuery = z.infer<typeof environmentPathsQuerySchema>;

export const environmentArchiveThreadsResponseSchema = z.object({
  ok: z.literal(true),
  archivedThreadIds: z.array(z.string().min(1)),
});
export type EnvironmentArchiveThreadsResponse = z.infer<
  typeof environmentArchiveThreadsResponseSchema
>;

export const environmentActionRequestSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("commit"),
    })
    .strict(),
]);
export type EnvironmentActionRequest = z.infer<
  typeof environmentActionRequestSchema
>;

export const environmentActionResponseSchema = z.discriminatedUnion("action", [
  commitActionResponseSchema,
]);
export type EnvironmentActionResponse = z.infer<
  typeof environmentActionResponseSchema
>;

export const environmentActionFailureDetailsSchema = z.object({
  kind: z.literal("workspace_unavailable"),
  failure: workspaceResolutionFailureSchema,
});

export const environmentActionApiErrorSchema = apiErrorSchema.extend({
  details: environmentActionFailureDetailsSchema.optional(),
});
export type EnvironmentActionApiError = z.infer<
  typeof environmentActionApiErrorSchema
>;
