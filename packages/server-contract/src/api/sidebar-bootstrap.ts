import { z } from "zod";
import {
  projectExecutionDefaultsSchema,
  projectSchema,
  projectSourceSchema,
  threadListEntrySchema,
} from "@bb/domain";
import { threadSectionSchema } from "./thread-sections.js";

export const projectResponseSchema = projectSchema.extend({
  sources: z.array(projectSourceSchema),
});
export type ProjectResponse = z.infer<typeof projectResponseSchema>;

export const projectWithThreadsResponseSchema = projectResponseSchema.extend({
  threads: z.array(threadListEntrySchema),
  defaultExecutionOptions: projectExecutionDefaultsSchema.nullable(),
});
export type ProjectWithThreadsResponse = z.infer<
  typeof projectWithThreadsResponseSchema
>;

export const sidebarBootstrapQuerySchema = z
  .object({
    view: z.literal("compact").optional(),
    attention: z.literal("ids").optional(),
    limit: z.string().regex(/^\d+$/).optional(),
  })
  .refine(
    ({ view, attention, limit }) =>
      view === "compact" || (attention === undefined && limit === undefined),
    { message: "attention and limit require the compact view" },
  );
export type SidebarBootstrapQuery = z.infer<typeof sidebarBootstrapQuerySchema>;

export const sidebarBootstrapResponseSchema = z.object({
  page: z
    .object({
      nextCursor: z.string().nullable(),
      hasUnread: z.boolean(),
      pendingCount: z.number().int().nonnegative(),
      attention: z
        .object({
          pendingThreadIds: z.array(z.string()),
          unreadThreadIds: z.array(z.string()),
        })
        .optional(),
    })
    .optional(),
  sections: z.array(threadSectionSchema),
  projects: z.array(projectWithThreadsResponseSchema),
  personalProject: projectWithThreadsResponseSchema,
});
export type SidebarBootstrapResponse = z.infer<
  typeof sidebarBootstrapResponseSchema
>;
