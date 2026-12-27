import { z } from "zod";

export const hostStatusValues = ["connected", "disconnected"] as const;
export const hostStatusSchema = z.enum(hostStatusValues);
export type HostStatus = z.infer<typeof hostStatusSchema>;
