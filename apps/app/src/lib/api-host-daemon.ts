import type {
  OpenInTargetRequest,
  StatusResponse,
  WorkspaceOpenTarget,
  WorkspaceOpenTargetCapabilities,
  WorkspaceOpenTargetIcon,
  WorkspaceOpenTargetKind,
} from "@bb/host-daemon-contract/local";

const DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST = "127.0.0.1";
const WORKSPACE_OPEN_TARGET_ID_MAX_LENGTH = 200;
const WORKSPACE_OPEN_TARGET_BUILTIN_ICON_MAX_LENGTH = 100;
const WORKSPACE_OPEN_TARGET_ICON_DATA_URL_MAX_LENGTH = 200_000;

export interface HostDaemonStatusSnapshot extends StatusResponse {}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) return false;
  }
  return true;
}

function isWorkspaceOpenTargetKind(
  value: unknown,
): value is WorkspaceOpenTargetKind {
  return (
    value === "editor" ||
    value === "file-manager" ||
    value === "terminal" ||
    value === "default-app" ||
    value === "native-app"
  );
}

function parseCapabilities(
  value: unknown,
): WorkspaceOpenTargetCapabilities | null {
  if (!isPlainRecord(value)) return null;
  const openDirectory = value.openDirectory;
  const openFile = value.openFile;
  const openFileAtLine = value.openFileAtLine;
  const openFileAtColumn = value.openFileAtColumn;
  if (
    typeof openDirectory !== "boolean" ||
    typeof openFile !== "boolean" ||
    typeof openFileAtLine !== "boolean" ||
    (openFileAtColumn !== undefined && typeof openFileAtColumn !== "boolean")
  ) {
    return null;
  }
  return openFileAtColumn === undefined
    ? { openDirectory, openFile, openFileAtLine }
    : { openDirectory, openFile, openFileAtLine, openFileAtColumn };
}

function parseIcon(value: unknown): WorkspaceOpenTargetIcon | null {
  if (!isPlainRecord(value)) return null;
  switch (value.kind) {
    case "builtin": {
      if (!hasOnlyKeys(value, ["kind", "name"])) return null;
      if (typeof value.name !== "string") return null;
      const name = value.name.trim();
      if (
        name.length === 0 ||
        name.length > WORKSPACE_OPEN_TARGET_BUILTIN_ICON_MAX_LENGTH
      ) {
        return null;
      }
      return { kind: "builtin", name };
    }
    case "data-url": {
      if (!hasOnlyKeys(value, ["kind", "dataUrl"])) return null;
      if (typeof value.dataUrl !== "string") return null;
      const dataUrl = value.dataUrl.trim();
      if (
        !dataUrl.startsWith("data:image/") ||
        dataUrl.length > WORKSPACE_OPEN_TARGET_ICON_DATA_URL_MAX_LENGTH
      ) {
        return null;
      }
      return { kind: "data-url", dataUrl };
    }
    case "symbol": {
      if (!hasOnlyKeys(value, ["kind", "name"])) return null;
      const name = value.name;
      if (
        name !== "default-app" &&
        name !== "file-manager" &&
        name !== "terminal" &&
        name !== "app"
      ) {
        return null;
      }
      return { kind: "symbol", name };
    }
    default:
      return null;
  }
}

function parseWorkspaceOpenTarget(value: unknown): WorkspaceOpenTarget | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.id !== "string") return null;
  const id = value.id.trim();
  if (id.length === 0 || id.length > WORKSPACE_OPEN_TARGET_ID_MAX_LENGTH) {
    return null;
  }
  if (typeof value.label !== "string" || value.label.length === 0) return null;
  let kind: WorkspaceOpenTargetKind | undefined;
  if (value.kind !== undefined) {
    if (!isWorkspaceOpenTargetKind(value.kind)) return null;
    kind = value.kind;
  }
  let icon: WorkspaceOpenTargetIcon | undefined;
  if (value.icon !== undefined) {
    const parsedIcon = parseIcon(value.icon);
    if (parsedIcon === null) return null;
    icon = parsedIcon;
  }
  const capabilities = parseCapabilities(value.capabilities);
  if (capabilities === null) return null;
  let remoteSshCapabilities: WorkspaceOpenTargetCapabilities | undefined;
  if (value.remoteSshCapabilities !== undefined) {
    const parsedRemote = parseCapabilities(value.remoteSshCapabilities);
    if (parsedRemote === null) return null;
    remoteSshCapabilities = parsedRemote;
  }
  return {
    id,
    label: value.label,
    ...(kind === undefined ? {} : { kind }),
    ...(icon === undefined ? {} : { icon }),
    capabilities,
    ...(remoteSshCapabilities === undefined ? {} : { remoteSshCapabilities }),
  };
}

export function parseWorkspaceOpenTargetsResponse(
  body: unknown,
): WorkspaceOpenTarget[] {
  if (!isPlainRecord(body) || !Array.isArray(body.targets)) {
    throw new Error("Invalid workspace open targets response");
  }
  const targets: WorkspaceOpenTarget[] = [];
  for (const item of body.targets) {
    const parsed = parseWorkspaceOpenTarget(item);
    if (parsed === null) {
      throw new Error("Invalid workspace open targets response");
    }
    targets.push(parsed);
  }
  return targets;
}

function hostDaemonBaseUrl(port: number): string {
  return `http://${DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST}:${port}`;
}

export async function fetchHostStatus(
  port: number,
): Promise<HostDaemonStatusSnapshot | null> {
  try {
    const res = await fetch(`${hostDaemonBaseUrl(port)}/status`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchWorkspaceOpenTargets(
  port: number,
  options: { path?: string } = {},
): Promise<WorkspaceOpenTarget[]> {
  const url = new URL("/workspace-open-targets", hostDaemonBaseUrl(port));
  if (options.path !== undefined) {
    url.searchParams.set("path", options.path);
  }
  const res = await fetch(url);
  const status = Number(res.status);
  if (status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(`Open-in-app target discovery failed: HTTP ${status}`);
  }
  const body: unknown = await res.json();
  return parseWorkspaceOpenTargetsResponse(body);
}

export async function openInTarget(
  port: number,
  request: OpenInTargetRequest,
): Promise<void> {
  const res = await fetch(`${hostDaemonBaseUrl(port)}/open-in-target`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!res.ok) {
    const status = Number(res.status);
    throw new Error(
      await readHostDaemonErrorMessage(
        res,
        `Failed to open target: HTTP ${status}`,
      ),
    );
  }
}

async function readHostDaemonErrorMessage(
  response: Response,
  fallbackMessage: string,
): Promise<string> {
  const text = await response.text().catch(() => "");
  const trimmedText = text.trim();
  if (trimmedText === "") {
    return fallbackMessage;
  }

  try {
    const parsed: unknown = JSON.parse(trimmedText);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      const message = Reflect.get(parsed, "message");
      if (typeof message === "string" && message.length > 0) {
        return message;
      }
    }
  } catch {
    return trimmedText;
  }

  return trimmedText;
}
