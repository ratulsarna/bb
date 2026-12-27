export const TERMINAL_COLS_MAX = 500;
export const TERMINAL_ROWS_MAX = 200;
export const TERMINAL_DATA_MAX_BYTES = 64 * 1024;
export const TERMINAL_DATA_MAX_BASE64_LENGTH =
  Math.ceil(TERMINAL_DATA_MAX_BYTES / 3) * 4;

export const terminalSessionStatusValues = [
  "starting",
  "running",
  "disconnected",
  "exited",
] as const;
export type TerminalSessionStatus =
  (typeof terminalSessionStatusValues)[number];

export function isActiveTerminalSessionStatus(
  status: TerminalSessionStatus,
): boolean {
  switch (status) {
    case "starting":
    case "running":
      return true;
    case "disconnected":
    case "exited":
      return false;
  }
}

export const terminalSessionCloseReasonValues = [
  "user",
  "process-exit",
  "daemon-disconnect",
  "environment-destroyed",
  "thread-archived",
  "thread-deleted",
  "open-timeout",
] as const;
export type TerminalSessionCloseReason =
  (typeof terminalSessionCloseReasonValues)[number];

export function getTerminalBase64DecodedByteLength(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}
