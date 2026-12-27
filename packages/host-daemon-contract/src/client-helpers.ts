export const DEFAULT_HOST_DAEMON_LOCAL_HEALTH_PATH = "/health";
export const DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST = "127.0.0.1";
export const DEFAULT_HOST_DAEMON_LOCAL_HEALTH_VALUE = "ok";
export const WORKSPACE_OPEN_TARGET_ICON_DATA_URL_MAX_LENGTH = 200_000;
export const PATHS_EXIST_MAX_PATHS = 200;
export const SERVER_MOVED_ERROR_CODE = "server_moved";

export type ServerMoveHealthState = "pending" | "activating" | "ready";

export interface ServerMoveHealth {
  moveId: string;
  state: ServerMoveHealthState;
}

export interface ServerHealth {
  ok: true;
  serverMove?: ServerMoveHealth;
}

export function isWorkspaceOpenTargetId(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= 200;
}

export function serverHealthUrl(serverUrl: string): string {
  return `${serverUrl.replace(/\/+$/u, "")}/health`;
}

export function parseServerHealth(input: unknown): ServerHealth | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (record.ok !== true) return null;
  if (record.serverMove === undefined) {
    return { ok: true };
  }
  if (
    typeof record.serverMove !== "object" ||
    record.serverMove === null ||
    Array.isArray(record.serverMove)
  ) {
    return null;
  }
  const move = record.serverMove as Record<string, unknown>;
  if (typeof move.moveId !== "string" || move.moveId.length === 0) {
    return null;
  }
  if (
    move.state !== "pending" &&
    move.state !== "activating" &&
    move.state !== "ready"
  ) {
    return null;
  }
  return {
    ok: true,
    serverMove: {
      moveId: move.moveId,
      state: move.state,
    },
  };
}

interface FetchServerHealthArgs {
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  init: RequestInit;
  url: string;
}

export async function fetchServerHealth(
  args: FetchServerHealthArgs,
): Promise<ServerHealth | null> {
  try {
    const response = await (args.fetchImpl ?? fetch)(args.url, args.init);
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return parseServerHealth(await response.json());
  } catch {
    return null;
  }
}

export function isServerMoveReady(
  serverMove: ServerMoveHealth | null,
  moveId: string,
): boolean {
  return serverMove?.moveId === moveId && serverMove.state === "ready";
}
