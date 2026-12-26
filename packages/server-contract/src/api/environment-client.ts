import { z } from "zod";
import { gitBranchNameSchema } from "@bb/domain";

export const environmentNameSchema = z.string().trim().min(1).max(80);

export const updateEnvironmentRequestSchema = z
  .object({
    mergeBaseBranch: gitBranchNameSchema.nullable(),
    name: environmentNameSchema.nullable(),
  })
  .partial()
  .refine(
    (value) => value.mergeBaseBranch !== undefined || value.name !== undefined,
    "At least one field must be provided",
  );
export type UpdateEnvironmentRequest = z.infer<
  typeof updateEnvironmentRequestSchema
>;

export const environmentRepoSchema = z
  .object({
    rootPath: z.string().min(1),
    path: z.string().min(1),
    label: z.string(),
    source: z.enum(["main", "folder", "discovered"]),
  })
  .strict();
export type EnvironmentRepo = z.infer<typeof environmentRepoSchema>;

export const environmentReposResponseSchema = z
  .object({
    repos: z.array(environmentRepoSchema),
    truncated: z.boolean(),
  })
  .strict();
export type EnvironmentReposResponse = z.infer<
  typeof environmentReposResponseSchema
>;

export const commitActionResponseSchema = z.object({
  ok: z.literal(true),
  action: z.literal("commit"),
  message: z.string().min(1),
  commitSha: z.string().min(1),
  commitSubject: z.string().min(1),
});
export type CommitActionResponse = z.infer<typeof commitActionResponseSchema>;
