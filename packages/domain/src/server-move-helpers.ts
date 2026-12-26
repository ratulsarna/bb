export const SERVER_MOVE_STEP_IDS = [
  "stop-work",
  "update-target",
  "export",
  "transfer",
  "start-target",
  "verify-address",
  "switch",
] as const;

export type ServerMoveStepId = (typeof SERVER_MOVE_STEP_IDS)[number];

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function formatServerDataSize(bytes: number): string {
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded =
    unitIndex === 0 || value >= 10 ? Math.round(value) : value.toFixed(1);
  return `${rounded} ${BYTE_UNITS[unitIndex]}`;
}
