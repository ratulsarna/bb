import { z } from "zod";
import { MACHINE_KINDS } from "./machine-kind-helpers.js";

export {
  MACHINE_KINDS,
  MANUAL_MACHINE_PROVIDER_ID,
  classifyMachineKind,
  defaultNotifyWhenOffline,
  resolveDetectedMachineKind,
  resolveHostMachineSettings,
  type MachineKind,
} from "./machine-kind-helpers.js";

export const machineKindSchema = z.enum(MACHINE_KINDS);

export const hostOsFamilySchema = z.enum([
  "macos",
  "windows",
  "linux",
  "other",
]);
export type HostOsFamily = z.infer<typeof hostOsFamilySchema>;

export const hostOsSchema = z
  .object({
    family: hostOsFamilySchema,
    id: z.string().min(1).max(64).nullable(),
    idLike: z.array(z.string().min(1).max(64)).max(16),
    name: z.string().min(1).max(128).nullable(),
    version: z.string().min(1).max(64).nullable(),
  })
  .strict();
export type HostOs = z.infer<typeof hostOsSchema>;

export const hostMachineFactsSchema = z
  .object({
    os: hostOsSchema.nullable(),
    model: z.string().min(1).max(128).nullable(),
    chassisType: z.number().int().nonnegative().nullable(),
    internalBattery: z.boolean().nullable(),
    virtualization: z.string().min(1).max(64).nullable(),
    graphicalSession: z.boolean().nullable(),
    serverEdition: z.boolean().nullable(),
  })
  .strict();
export type HostMachineFacts = z.infer<typeof hostMachineFactsSchema>;
