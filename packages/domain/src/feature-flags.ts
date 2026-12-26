import { z } from "zod";

export { defaultFeatureFlags } from "./feature-flags-defaults.js";

export const featureFlagsSchema = z.object({
  placeholder: z.boolean(),
  initiatorTelemetry: z.boolean().default(true),
  timelineWindowEventBudget: z.number().int().positive(),
});
export type FeatureFlags = z.infer<typeof featureFlagsSchema>;
