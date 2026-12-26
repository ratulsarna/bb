import type { HostMachineFacts } from "./machine-kind.js";

export const MACHINE_KINDS = ["laptop", "desktop", "server", "cloud"] as const;
export type MachineKind = (typeof MACHINE_KINDS)[number];

const LAPTOP_CHASSIS_TYPES: ReadonlySet<number> = new Set([
  8, 9, 10, 14, 31, 32,
]);
const SERVER_CHASSIS_TYPES: ReadonlySet<number> = new Set([17, 23, 28, 29]);

export function classifyMachineKind(facts: HostMachineFacts): MachineKind {
  if (facts.virtualization !== null) return "cloud";
  const family = facts.os?.family ?? null;
  if (family === "macos" && facts.model?.startsWith("MacBook") === true) {
    return "laptop";
  }
  if (facts.internalBattery === true) return "laptop";
  if (
    family !== "macos" &&
    facts.chassisType !== null &&
    LAPTOP_CHASSIS_TYPES.has(facts.chassisType)
  ) {
    return "laptop";
  }
  if (family === "linux") {
    if (
      facts.chassisType !== null &&
      SERVER_CHASSIS_TYPES.has(facts.chassisType)
    ) {
      return "server";
    }
    if (facts.graphicalSession === false) return "server";
  }
  if (family === "windows" && facts.serverEdition === true) return "server";
  return "desktop";
}

export const MANUAL_MACHINE_PROVIDER_ID = "manual";

export function resolveDetectedMachineKind(host: {
  machineProviderId: string | null;
  detectedKind: MachineKind | null;
}): MachineKind | null {
  if (
    host.machineProviderId !== null &&
    host.machineProviderId !== MANUAL_MACHINE_PROVIDER_ID
  ) {
    return "cloud";
  }
  return host.detectedKind;
}

export function defaultNotifyWhenOffline(kind: MachineKind | null): boolean {
  return kind !== "laptop";
}

export function resolveHostMachineSettings(host: {
  machineProviderId: string | null;
  detectedKind: MachineKind | null;
  kindOverride: MachineKind | null;
  notifyWhenOffline: boolean | null;
}): {
  kind: MachineKind | null;
  detectedKind: MachineKind | null;
  warnWhenOffline: boolean;
} {
  const detectedKind = resolveDetectedMachineKind(host);
  const kind = host.kindOverride ?? detectedKind;
  return {
    kind,
    detectedKind,
    warnWhenOffline: host.notifyWhenOffline ?? defaultNotifyWhenOffline(kind),
  };
}
