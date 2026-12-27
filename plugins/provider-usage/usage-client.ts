import type {
  ProviderUsage,
  UsageMachine,
  UsageProvider,
  UsageSnapshot,
  UsageWindow,
} from "./usage-schema.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNullableNonEmptyString(value: unknown): value is string | null {
  return value === null || isNonEmptyString(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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

const COST_KEYS = new Set(["usedUsdCents", "limitUsdCents"]);
const WINDOW_KEYS = new Set(["label", "usedPercent", "resetsAt", "cost"]);
const OK_USAGE_KEYS = new Set([
  "status",
  "accountEmail",
  "planLabel",
  "windows",
]);
const STATUS_ONLY_KEYS = new Set(["status"]);
const ERROR_USAGE_KEYS = new Set(["status", "message"]);
const ICON_TINT_KEYS = new Set(["light", "dark"]);
const ICON_KEYS = new Set(["glyph"]);
const STRINGS_KEYS = new Set(["iconTint"]);
const PROVIDER_KEYS = new Set([
  "id",
  "providerId",
  "accountLabel",
  "displayName",
  "logoUrl",
  "icon",
  "strings",
  "signInHint",
  "expiredHint",
  "refreshError",
  "usage",
]);
const MACHINE_KEYS = new Set([
  "id",
  "displayName",
  "status",
  "providers",
  "error",
]);
const SNAPSHOT_KEYS = new Set(["machines"]);
const RPC_SUCCESS_KEYS = new Set(["ok", "result"]);

function parseUsageWindow(value: unknown): UsageWindow | null {
  if (!isRecord(value) || !hasOnlyKeys(value, WINDOW_KEYS)) return null;
  const { label, usedPercent, resetsAt, cost } = value;
  if (
    !isNonEmptyString(label) ||
    !isFiniteNumber(usedPercent) ||
    !isNullableNonEmptyString(resetsAt)
  ) {
    return null;
  }
  if (cost === null) {
    return { label, usedPercent, resetsAt, cost: null };
  }
  if (!isRecord(cost) || !hasOnlyKeys(cost, COST_KEYS)) return null;
  const { usedUsdCents, limitUsdCents } = cost;
  if (
    !isFiniteNumber(usedUsdCents) ||
    usedUsdCents < 0 ||
    !isFiniteNumber(limitUsdCents) ||
    limitUsdCents <= 0
  ) {
    return null;
  }
  return {
    label,
    usedPercent,
    resetsAt,
    cost: { usedUsdCents, limitUsdCents },
  };
}

function parseProviderUsage(value: unknown): ProviderUsage | null {
  if (!isRecord(value)) return null;
  const { status } = value;
  if (
    status === "not_installed" ||
    status === "unauthenticated" ||
    status === "expired"
  ) {
    return hasOnlyKeys(value, STATUS_ONLY_KEYS) ? { status } : null;
  }
  if (status === "error") {
    if (!hasOnlyKeys(value, ERROR_USAGE_KEYS)) return null;
    return isNonEmptyString(value.message)
      ? { status: "error", message: value.message }
      : null;
  }
  if (status !== "ok" || !hasOnlyKeys(value, OK_USAGE_KEYS)) return null;
  const { accountEmail, planLabel, windows } = value;
  if (
    !isNullableNonEmptyString(accountEmail) ||
    !isNullableNonEmptyString(planLabel) ||
    !Array.isArray(windows)
  ) {
    return null;
  }
  const parsedWindows: UsageWindow[] = [];
  for (const item of windows) {
    const window = parseUsageWindow(item);
    if (window === null) return null;
    parsedWindows.push(window);
  }
  return { status: "ok", accountEmail, planLabel, windows: parsedWindows };
}

function parseUsageProvider(value: unknown): UsageProvider | null {
  if (!isRecord(value) || !hasOnlyKeys(value, PROVIDER_KEYS)) return null;
  const {
    id,
    providerId,
    accountLabel,
    displayName,
    logoUrl,
    icon,
    strings,
    signInHint,
    expiredHint,
    refreshError,
    usage,
  } = value;
  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(providerId) ||
    !isNullableNonEmptyString(accountLabel) ||
    !isNonEmptyString(displayName) ||
    !isNullableNonEmptyString(logoUrl) ||
    !isNonEmptyString(signInHint) ||
    !isNonEmptyString(expiredHint)
  ) {
    return null;
  }
  if (refreshError !== undefined && !isNonEmptyString(refreshError)) {
    return null;
  }
  let parsedIcon: { glyph: string } | null = null;
  if (icon !== null) {
    if (
      !isRecord(icon) ||
      !hasOnlyKeys(icon, ICON_KEYS) ||
      !isNonEmptyString(icon.glyph)
    ) {
      return null;
    }
    parsedIcon = { glyph: icon.glyph };
  }
  if (!isRecord(strings) || !hasOnlyKeys(strings, STRINGS_KEYS)) return null;
  const rawTint = strings.iconTint;
  let iconTint: { light: string; dark: string } | null = null;
  if (rawTint !== null) {
    if (
      !isRecord(rawTint) ||
      !hasOnlyKeys(rawTint, ICON_TINT_KEYS) ||
      !isNonEmptyString(rawTint.light) ||
      !isNonEmptyString(rawTint.dark)
    ) {
      return null;
    }
    iconTint = { light: rawTint.light, dark: rawTint.dark };
  }
  let parsedUsage: ProviderUsage | null = null;
  if (usage !== null) {
    parsedUsage = parseProviderUsage(usage);
    if (parsedUsage === null) return null;
  }
  return {
    id,
    providerId,
    accountLabel,
    displayName,
    logoUrl,
    icon: parsedIcon,
    strings: { iconTint },
    signInHint,
    expiredHint,
    ...(refreshError === undefined ? {} : { refreshError }),
    usage: parsedUsage,
  };
}

function parseUsageMachine(value: unknown): UsageMachine | null {
  if (!isRecord(value) || !hasOnlyKeys(value, MACHINE_KEYS)) return null;
  const { id, displayName, status, providers, error } = value;
  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(displayName) ||
    (status !== "connected" && status !== "disconnected") ||
    !Array.isArray(providers) ||
    !isNullableNonEmptyString(error)
  ) {
    return null;
  }
  const parsedProviders: UsageProvider[] = [];
  for (const item of providers) {
    const provider = parseUsageProvider(item);
    if (provider === null) return null;
    parsedProviders.push(provider);
  }
  return { id, displayName, status, providers: parsedProviders, error };
}

export function parseUsageRpcSuccess(value: unknown): UsageSnapshot | null {
  if (!isRecord(value) || !hasOnlyKeys(value, RPC_SUCCESS_KEYS)) return null;
  if (value.ok !== true) return null;
  const { result } = value;
  if (!isRecord(result) || !hasOnlyKeys(result, SNAPSHOT_KEYS)) return null;
  if (!Array.isArray(result.machines)) return null;
  const machines: UsageMachine[] = [];
  for (const item of result.machines) {
    const machine = parseUsageMachine(item);
    if (machine === null) return null;
    machines.push(machine);
  }
  return { machines };
}

export function providerUsageTone(
  provider: UsageProvider,
): "warning" | "critical" | null {
  if (provider.usage?.status !== "ok") return null;
  const usedPercent = Math.max(
    0,
    ...provider.usage.windows.map((window) => window.usedPercent),
  );
  if (usedPercent >= 95) return "critical";
  return usedPercent >= 80 ? "warning" : null;
}

export function selectUsageMachine(
  machines: UsageMachine[],
  requestedId: string | null,
  threadMachineId: string | null,
): UsageMachine | null {
  return (
    machines.find((machine) => machine.id === requestedId) ??
    machines.find(
      (machine) =>
        machine.id.startsWith("source:") &&
        (machine.error === null || machine.providers.length > 0),
    ) ??
    machines.find((machine) => machine.id === threadMachineId) ??
    machines.find((machine) => machine.status === "connected") ??
    machines[0] ??
    null
  );
}
