export const threadStatusValues = [
  "pending",
  "idle",
  "starting",
  "active",
  "stopping",
  "error",
] as const;

export const threadFailureKindValues = ["provisioning"] as const;

export const threadRuntimeDisplayStatusValues = [
  ...threadStatusValues,
  "provisioning",
  "waiting-for-host",
] as const;
