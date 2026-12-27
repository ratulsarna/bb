import { z } from "zod";
import { threadFailureKindSchema } from "./thread-failure-kind.js";
import { threadRuntimeDisplayStatusValues } from "./thread-runtime-constants.js";

export const threadRuntimeDisplayStatusSchema = z.enum(
  threadRuntimeDisplayStatusValues,
);

export const threadRuntimeStateSchema = z.object({
  displayStatus: threadRuntimeDisplayStatusSchema,
  failure: threadFailureKindSchema.nullable(),
});

export const threadActivityStateSchema = z.object({
  activeWorkflowCount: z.number().int().nonnegative(),
  activeBackgroundAgentCount: z.number().int().nonnegative(),
  activeBackgroundCommandCount: z.number().int().nonnegative(),
  activePlanModeCount: z.number().int().nonnegative(),
});
