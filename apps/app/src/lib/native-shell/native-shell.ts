import type {
  BridgeResponse,
  BridgeServer,
  NativeCapability,
  NativeDeviceAccessMode,
  NativeScreen,
  NativeShellHandshake,
  PageCapability,
  SafeAreaInsets,
  ShellToPageEvent,
} from "@bb/mobile-bridge";

const NATIVE_BRIDGE_GLOBAL = "bb";
const MINIMUM_MOBILE_BRIDGE_VERSION = 1;
const NATIVE_CAPABILITIES: ReadonlySet<string> = new Set([
  "haptic",
  "badge",
  "share",
  "open-external",
  "safe-area",
  "open-native",
  "voice-recording",
]);
const HANDSHAKE_KEYS: ReadonlySet<string> = new Set([
  "bridgeVersion",
  "appVersion",
  "androidVersionCode",
  "platform",
  "profileMode",
  "secureContext",
  "safeArea",
  "capabilities",
  "nativeDownloads",
  "deviceAccess",
]);
const SAFE_AREA_KEYS: ReadonlySet<string> = new Set([
  "top",
  "right",
  "bottom",
  "left",
]);
const SERVER_KEYS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "origin",
  "kind",
  "active",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function isPositiveInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isValidUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

export function parseSafeAreaInsets(value: unknown): SafeAreaInsets | null {
  if (!isRecord(value) || !hasOnlyKeys(value, SAFE_AREA_KEYS)) return null;
  const { top, right, bottom, left } = value;
  if (
    !isNonNegativeNumber(top) ||
    !isNonNegativeNumber(right) ||
    !isNonNegativeNumber(bottom) ||
    !isNonNegativeNumber(left)
  ) {
    return null;
  }
  return { top, right, bottom, left };
}

export function parseBridgeServersValue(
  value: unknown,
): readonly BridgeServer[] | null {
  if (!Array.isArray(value)) return null;
  const servers: BridgeServer[] = [];
  for (const item of value) {
    if (!isRecord(item) || !hasOnlyKeys(item, SERVER_KEYS)) return null;
    const { id, name, origin, kind, active } = item;
    if (
      typeof id !== "string" ||
      id.length < 1 ||
      id.length > 256 ||
      typeof name !== "string" ||
      name.length < 1 ||
      !isValidUrl(origin) ||
      (kind !== "local" && kind !== "account" && kind !== "custom") ||
      typeof active !== "boolean"
    ) {
      return null;
    }
    servers.push({ id, name, origin, kind, active });
  }
  return servers;
}

export function parseNativeShellHandshakeValue(
  value: unknown,
): NativeShellHandshake | null {
  if (!isRecord(value) || !hasOnlyKeys(value, HANDSHAKE_KEYS)) return null;
  const {
    bridgeVersion,
    appVersion,
    androidVersionCode,
    platform,
    profileMode,
    secureContext,
    safeArea,
    capabilities,
    nativeDownloads,
    deviceAccess,
  } = value;
  if (!isPositiveInt(bridgeVersion)) return null;
  if (typeof appVersion !== "string" || appVersion.length < 1) return null;
  if (androidVersionCode !== undefined && !isPositiveInt(androidVersionCode)) {
    return null;
  }
  if (platform !== "ios" && platform !== "android") return null;
  if (profileMode !== "direct" && profileMode !== "connect") return null;
  if (typeof secureContext !== "boolean") return null;
  const parsedSafeArea = parseSafeAreaInsets(safeArea);
  if (parsedSafeArea === null) return null;
  if (!Array.isArray(capabilities) || capabilities.length > 32) return null;
  const filteredCapabilities: NativeCapability[] = [];
  for (const entry of capabilities) {
    if (typeof entry !== "string" || entry.length > 64) return null;
    if (NATIVE_CAPABILITIES.has(entry)) {
      filteredCapabilities.push(entry as NativeCapability);
    }
  }
  if (nativeDownloads !== undefined && nativeDownloads !== true) return null;
  if (
    deviceAccess !== undefined &&
    deviceAccess !== "sign-in" &&
    deviceAccess !== "adopt"
  ) {
    return null;
  }
  return {
    bridgeVersion,
    appVersion,
    ...(androidVersionCode === undefined ? {} : { androidVersionCode }),
    platform,
    profileMode,
    secureContext,
    safeArea: parsedSafeArea,
    capabilities: filteredCapabilities,
    ...(nativeDownloads === undefined ? {} : { nativeDownloads }),
    ...(deviceAccess === undefined
      ? {}
      : { deviceAccess: deviceAccess as NativeDeviceAccessMode }),
  };
}

function parseBridgeResponseValue(value: unknown): BridgeResponse | null {
  if (!isRecord(value)) return null;
  if (value.ok === true) {
    return { ok: true, result: value.result };
  }
  if (value.ok === false && typeof value.error === "string") {
    return { ok: false, error: value.error };
  }
  return null;
}

export function parseShellToPageEventValue(
  value: unknown,
): ShellToPageEvent | null {
  if (!isRecord(value) || typeof value.type !== "string") return null;
  const keys = Object.keys(value);
  switch (value.type) {
    case "safe-area": {
      if (keys.length !== 2 || !Object.hasOwn(value, "safeArea")) return null;
      const safeArea = parseSafeAreaInsets(value.safeArea);
      return safeArea === null ? null : { type: "safe-area", safeArea };
    }
    case "resume":
      return keys.length === 1 ? { type: "resume" } : null;
    case "voice-level": {
      if (keys.length !== 2 || !Object.hasOwn(value, "level")) return null;
      const level = value.level;
      if (
        typeof level !== "number" ||
        !Number.isFinite(level) ||
        level < 0 ||
        level > 1
      ) {
        return null;
      }
      return { type: "voice-level", level };
    }
    case "navigate": {
      if (keys.length !== 2 || !Object.hasOwn(value, "path")) return null;
      const path = value.path;
      if (
        typeof path !== "string" ||
        path.length > 4096 ||
        !path.startsWith("/") ||
        path.startsWith("//")
      ) {
        return null;
      }
      return { type: "navigate", path };
    }
    case "servers": {
      if (keys.length !== 2 || !Object.hasOwn(value, "servers")) return null;
      const servers = parseBridgeServersValue(value.servers);
      return servers === null ? null : { type: "servers", servers };
    }
    case "response": {
      if (
        keys.length !== 3 ||
        !Object.hasOwn(value, "id") ||
        !Object.hasOwn(value, "response")
      ) {
        return null;
      }
      const id = value.id;
      if (typeof id !== "string" || id.length < 1 || id.length > 64) {
        return null;
      }
      const response = parseBridgeResponseValue(value.response);
      return response === null ? null : { type: "response", id, response };
    }
    default:
      return null;
  }
}

function isUsableBridgeVersion(remoteVersion: number): boolean {
  return (
    Number.isInteger(remoteVersion) &&
    remoteVersion >= MINIMUM_MOBILE_BRIDGE_VERSION
  );
}

interface NativeBridgeGlobal {
  post(message: unknown): void;
  request(kind: string, payload: unknown): Promise<unknown>;
  copyTextAndImage?(text: string, imageUrl: string): Promise<unknown>;
  copyRichText?(text: string, html: string): Promise<unknown>;
  subscribe(listener: (event: unknown) => void): () => void;
  safeArea?: unknown;
  servers?: unknown;
}

export interface NativeShell {
  handshake: NativeShellHandshake;
  safeArea(): SafeAreaInsets;
  servers(): readonly BridgeServer[] | null;
  has(capability: NativeCapability): boolean;
  post(message: unknown): void;
  request(kind: string, payload: unknown): Promise<unknown>;
  copyTextAndImage?(text: string, imageUrl: string): Promise<unknown>;
  copyRichText?(text: string, html: string): Promise<unknown>;
  subscribe(listener: (event: ShellToPageEvent) => void): () => void;
}

function readBridgeGlobal(): NativeBridgeGlobal | null {
  if (typeof window === "undefined") return null;
  const root = (window as unknown as Record<string, unknown>)[
    NATIVE_BRIDGE_GLOBAL
  ];
  if (typeof root !== "object" || root === null) return null;
  const native = (root as Record<string, unknown>).native;
  if (typeof native !== "object" || native === null) return null;
  const candidate = native as Partial<NativeBridgeGlobal>;
  if (
    typeof candidate.post !== "function" ||
    typeof candidate.request !== "function" ||
    typeof candidate.subscribe !== "function"
  ) {
    return null;
  }
  return native as NativeBridgeGlobal;
}

function pickHandshakeFields(bridge: NativeBridgeGlobal): unknown {
  const source = bridge as unknown as Record<string, unknown>;
  return {
    bridgeVersion: source.bridgeVersion,
    appVersion: source.appVersion,
    androidVersionCode: source.androidVersionCode,
    platform: source.platform,
    profileMode: source.profileMode,
    secureContext: source.secureContext,
    safeArea: source.safeArea,
    capabilities: source.capabilities,
    nativeDownloads: source.nativeDownloads,
    deviceAccess: source.deviceAccess,
  };
}

function buildNativeShell(): NativeShell | null {
  const bridge = readBridgeGlobal();
  if (bridge === null) return null;
  const handshake = parseNativeShellHandshakeValue(pickHandshakeFields(bridge));
  if (handshake === null) return null;
  if (!isUsableBridgeVersion(handshake.bridgeVersion)) {
    return null;
  }
  const capabilities = new Set<NativeCapability>(handshake.capabilities);
  return {
    handshake,
    safeArea: () => parseSafeAreaInsets(bridge.safeArea) ?? handshake.safeArea,
    servers: () => parseBridgeServersValue(bridge.servers),
    has: (capability) => capabilities.has(capability),
    post: (message) => bridge.post(message),
    request: (kind, payload) => bridge.request(kind, payload),
    copyRichText:
      typeof bridge.copyRichText === "function"
        ? bridge.copyRichText.bind(bridge)
        : undefined,
    copyTextAndImage:
      typeof bridge.copyTextAndImage === "function"
        ? bridge.copyTextAndImage.bind(bridge)
        : undefined,
    subscribe: (listener) =>
      bridge.subscribe((event) => {
        const parsed = parseShellToPageEventValue(event);
        if (parsed !== null) listener(parsed);
      }),
  };
}

let cached: NativeShell | null | undefined;

export function getNativeShell(): NativeShell | null {
  if (cached === undefined) cached = buildNativeShell();
  return cached;
}

export function resetNativeShellForTests(): void {
  cached = undefined;
}

export function isInsideNativeShell(): boolean {
  return getNativeShell() !== null;
}

export function shellOpenExternal(url: string): boolean {
  const shell = getNativeShell();
  if (shell === null || !shell.has("open-external")) return false;
  shell.post({ type: "open-external", url });
  return true;
}

export function shellOpenNative(screen: NativeScreen): boolean {
  const shell = getNativeShell();
  if (shell === null || !shell.has("open-native")) return false;
  shell.post({ type: "open-native", screen });
  return true;
}

export function canOpenNativeScreen(): boolean {
  const shell = getNativeShell();
  return shell !== null && shell.has("open-native");
}

export function shellReportReady(path: string): void {
  getNativeShell()?.post({ type: "ready", path });
}

export function shellReportCapabilities(
  capabilities: readonly PageCapability[],
): void {
  getNativeShell()?.post({ type: "capabilities", capabilities });
}

export function shellReportPath(title: string, path: string): void {
  getNativeShell()?.post({ type: "title", title, path });
}

export function shellSetBadge(count: number): void {
  const shell = getNativeShell();
  if (shell === null || !shell.has("badge")) return;
  shell.post({ type: "badge", count });
}
