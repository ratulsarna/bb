import { z } from "zod";
import {
  providerCliInstallActionKindSchema,
  providerCliInstallEventSchema,
} from "@bb/host-daemon-contract/local";

const hostProviderCliInstallJobFields = {
  id: z.string().min(1),
  hostId: z.string().min(1),
  provider: z.string().min(1),
  actionKind: providerCliInstallActionKindSchema,
  startedAt: z.number(),
};

export const hostProviderCliInstallJobSchema = z.discriminatedUnion("state", [
  z.object({ ...hostProviderCliInstallJobFields, state: z.literal("running") }),
  z.object({
    ...hostProviderCliInstallJobFields,
    state: z.literal("completed"),
    finishedAt: z.number(),
    events: z.array(providerCliInstallEventSchema),
  }),
  z.object({
    ...hostProviderCliInstallJobFields,
    state: z.literal("failed"),
    finishedAt: z.number(),
    error: z.string(),
  }),
]);
export type HostProviderCliInstallJob = z.infer<
  typeof hostProviderCliInstallJobSchema
>;

export const hostProviderCliInstallJobResponseSchema = z.object({
  job: hostProviderCliInstallJobSchema,
});
export type HostProviderCliInstallJobResponse = z.infer<
  typeof hostProviderCliInstallJobResponseSchema
>;

export const hostProviderCliInstallJobListResponseSchema = z.object({
  jobs: z.array(hostProviderCliInstallJobSchema),
});
export type HostProviderCliInstallJobListResponse = z.infer<
  typeof hostProviderCliInstallJobListResponseSchema
>;

const oldServerCopyDeleteJobFields = {
  id: z.string().min(1),
  hostId: z.string().min(1),
};

export const oldServerCopyDeleteJobSchema = z.discriminatedUnion("state", [
  z.object({ ...oldServerCopyDeleteJobFields, state: z.literal("running") }),
  z.object({
    ...oldServerCopyDeleteJobFields,
    state: z.literal("completed"),
    deleted: z.boolean(),
  }),
  z.object({
    ...oldServerCopyDeleteJobFields,
    state: z.literal("failed"),
    error: z.string(),
  }),
]);
export type OldServerCopyDeleteJob = z.infer<
  typeof oldServerCopyDeleteJobSchema
>;

export const oldServerCopyDeleteJobResponseSchema = z.object({
  job: oldServerCopyDeleteJobSchema,
});
export type OldServerCopyDeleteJobResponse = z.infer<
  typeof oldServerCopyDeleteJobResponseSchema
>;
