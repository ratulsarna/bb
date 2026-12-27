import { z } from "zod";

export const environmentStatusValues = [
  "creating",
  "provisioning",
  "ready",
  "error",
  "destroyed",
] as const;
export const environmentStatusSchema = z.enum(environmentStatusValues);
export type EnvironmentStatus = z.infer<typeof environmentStatusSchema>;
