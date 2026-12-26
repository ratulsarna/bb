import type { AppShellBootConfig } from "@bb/server-contract";

export const APP_SHELL_BOOT_CONFIG_ELEMENT_ID = "bb-boot-config";

type BootExperiments = AppShellBootConfig["experiments"];
type BootExperimentKey = keyof BootExperiments;

const EXPERIMENT_KEYS_RECORD: Record<BootExperimentKey, true> = {
  compactExpiredCache: true,
  serverMove: true,
  performanceDiagnostics: true,
  pluginUpdates: true,
  serverRoutes: true,
  inlineVisEmbedAssets: true,
  replyToThreads: true,
  bbHarness: true,
  mcpGateway: true,
  sidebarPagination: true,
};

const EXPERIMENT_KEY_COUNT = Object.keys(EXPERIMENT_KEYS_RECORD).length;
const ROOT_KEYS = new Set(["onboardingCompleted", "experiments", "realtime"]);
const REALTIME_KEYS = new Set([
  "serverEpoch",
  "stateRevision",
  "pluginsRevision",
]);

let bootConfig: AppShellBootConfig | null = null;

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  record: Record<string, unknown>,
  expected: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(record);
  if (keys.length !== expected.size) return false;
  for (const key of keys) {
    if (!expected.has(key)) return false;
  }
  return true;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseExperiments(value: unknown): BootExperiments | null {
  if (!isRecordObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== EXPERIMENT_KEY_COUNT) return null;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(EXPERIMENT_KEYS_RECORD, key)) {
      return null;
    }
    if (typeof value[key] !== "boolean") return null;
  }
  return {
    compactExpiredCache: value.compactExpiredCache === true,
    serverMove: value.serverMove === true,
    performanceDiagnostics: value.performanceDiagnostics === true,
    pluginUpdates: value.pluginUpdates === true,
    serverRoutes: value.serverRoutes === true,
    inlineVisEmbedAssets: value.inlineVisEmbedAssets === true,
    replyToThreads: value.replyToThreads === true,
    bbHarness: value.bbHarness === true,
    mcpGateway: value.mcpGateway === true,
    sidebarPagination: value.sidebarPagination === true,
  };
}

function parseRealtime(value: unknown): AppShellBootConfig["realtime"] | null {
  if (!isRecordObject(value) || !hasExactKeys(value, REALTIME_KEYS)) {
    return null;
  }
  const { serverEpoch, stateRevision, pluginsRevision } = value;
  if (typeof serverEpoch !== "string" || serverEpoch.length === 0) return null;
  if (!isNonNegativeSafeInt(stateRevision)) return null;
  if (!isNonNegativeSafeInt(pluginsRevision)) return null;
  return {
    serverEpoch,
    stateRevision,
    pluginsRevision,
  };
}

export function parseAppShellBootConfig(
  raw: unknown,
): AppShellBootConfig | null {
  if (!isRecordObject(raw) || !hasExactKeys(raw, ROOT_KEYS)) return null;
  if (typeof raw.onboardingCompleted !== "boolean") return null;
  const experiments = parseExperiments(raw.experiments);
  if (experiments === null) return null;
  const realtime = parseRealtime(raw.realtime);
  if (realtime === null) return null;
  return {
    onboardingCompleted: raw.onboardingCompleted,
    experiments,
    realtime,
  };
}

function parseShellBootConfig(text: string): AppShellBootConfig | null {
  try {
    return parseAppShellBootConfig(JSON.parse(text));
  } catch {
    return null;
  }
}

export function readAppShellBootConfig(
  doc: Document,
): AppShellBootConfig | null {
  const element = doc.getElementById(APP_SHELL_BOOT_CONFIG_ELEMENT_ID);
  if (element === null) {
    bootConfig = null;
    return null;
  }
  element.remove();
  const parsed = parseShellBootConfig(element.textContent ?? "");
  if (parsed === null) {
    console.warn("bb: ignoring an unreadable boot config in the app shell");
    bootConfig = null;
    return null;
  }
  bootConfig = parsed;
  return parsed;
}

export function getAppShellBootConfig(): AppShellBootConfig | null {
  return bootConfig;
}

export function clearAppShellBootConfig(): void {
  bootConfig = null;
}

export function setAppShellBootConfigForTest(
  config: AppShellBootConfig | null,
): void {
  bootConfig = config;
}
