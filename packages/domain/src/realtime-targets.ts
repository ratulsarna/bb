import { z } from "zod";

export const threadTimelineSubscriptionTargetSchema = z
  .object({
    kind: z.literal("thread-timeline"),
    threadId: z.string().min(1),
    segmentLimit: z.number().int().positive().nullable(),
    deferContent: z.boolean(),
  })
  .strict();

export type ThreadTimelineSubscriptionTarget = z.infer<
  typeof threadTimelineSubscriptionTargetSchema
>;
