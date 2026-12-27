import type {
  PluginRuntimeStatus,
  PluginShellSummary,
  PluginShellSummaryResponse,
  PluginShellUpdate,
} from "./plugin-shell.js";

export const PLUGIN_SHELL_SUMMARY_VERSION = 1;

export const APP_SHELL_PLUGIN_LIST_ELEMENT_ID = "bb-plugin-list";

export const CURATED_PLUGIN_MARKETPLACE_NAME = "bb-community";

export interface PluginShellSourceUpdateState {
  outcome?:
    | "current"
    | "update-available"
    | "pinned"
    | "incompatible"
    | "unavailable"
    | undefined;
  availableLabel?: string | undefined;
  blockedLabel?: string | undefined;
  blockedReasons?: string[] | undefined;
  lastFailure?:
    | {
        version: string;
        label: string;
        at: number;
        detail: string;
      }
    | undefined;
}

export type PluginShellSource = Omit<PluginShellSummary, "update"> & {
  source: string;
  updateState: PluginShellSourceUpdateState;
};

export function pluginHasUpdateSurfaces(plugin: {
  source: string;
  provenance: PluginShellSummary["provenance"];
}): boolean {
  if (plugin.source.startsWith("builtin:") || plugin.source.startsWith("path:"))
    return false;
  return plugin.provenance === "direct" || plugin.provenance === "catalog";
}

export function pluginShellUpdate(plugin: {
  source: string;
  provenance: PluginShellSummary["provenance"];
  updateState: PluginShellSourceUpdateState;
}): PluginShellUpdate {
  const state = plugin.updateState;
  if (!pluginHasUpdateSurfaces(plugin) || state.outcome === "pinned") {
    return { tracked: false };
  }
  return {
    tracked: true,
    ...(state.availableLabel === undefined
      ? {}
      : { availableLabel: state.availableLabel }),
    ...(state.blockedLabel === undefined
      ? {}
      : {
          blockedLabel: state.blockedLabel,
          blockedReasons: state.blockedReasons ?? [],
        }),
    ...(state.lastFailure === undefined
      ? {}
      : { lastFailure: state.lastFailure }),
  };
}

export function toPluginShellSummary(
  plugin: PluginShellSource,
): PluginShellSummary {
  return {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    provenance: plugin.provenance,
    ...(plugin.catalogMarketplaceName === undefined
      ? {}
      : { catalogMarketplaceName: plugin.catalogMarketplaceName }),
    enabled: plugin.enabled,
    status: plugin.status,
    statusDetail: plugin.statusDetail,
    icon: plugin.icon,
    iconUrl: plugin.iconUrl,
    logoUrl: plugin.logoUrl,
    logoDarkUrl: plugin.logoDarkUrl,
    icons: plugin.icons,
    hasSettings: plugin.hasSettings,
    app: plugin.app,
    update: pluginShellUpdate(plugin),
  };
}

const PLUGIN_RUNTIME_STATUSES: ReadonlySet<string> =
  new Set<PluginRuntimeStatus>([
    "starting",
    "running",
    "error",
    "incompatible",
    "missing",
    "disabled",
    "degraded",
    "needs-configuration",
  ]);

const PLUGIN_PROVENANCES: ReadonlySet<string> = new Set([
  "builtin",
  "direct",
  "catalog",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parsePluginAppState(value: unknown): PluginShellSummary["app"] | null {
  if (!isPlainObject(value) || typeof value.hasApp !== "boolean") {
    return null;
  }
  if (value.bundle === null) {
    return { hasApp: value.hasApp, bundle: null };
  }
  if (
    !isPlainObject(value.bundle) ||
    typeof value.bundle.jsUrl !== "string" ||
    !isNullableString(value.bundle.cssUrl) ||
    !isNonNegativeSafeInteger(value.bundle.jsBytes) ||
    typeof value.bundle.hash !== "string" ||
    !isFiniteNumber(value.bundle.sdkMajor) ||
    typeof value.bundle.sdkVersion !== "string" ||
    typeof value.bundle.compatible !== "boolean" ||
    !isStringArray(value.bundle.runtimeSlots) ||
    !isStringArray(value.bundle.staticChunkUrls) ||
    !isStringArray(value.bundle.lazyChunkUrls) ||
    !isStringArray(value.bundle.lazyRuntimeSlots)
  ) {
    return null;
  }
  return {
    hasApp: value.hasApp,
    bundle: {
      jsUrl: value.bundle.jsUrl,
      cssUrl: value.bundle.cssUrl,
      jsBytes: value.bundle.jsBytes,
      hash: value.bundle.hash,
      sdkMajor: value.bundle.sdkMajor,
      sdkVersion: value.bundle.sdkVersion,
      compatible: value.bundle.compatible,
      runtimeSlots: [...value.bundle.runtimeSlots],
      staticChunkUrls: [...value.bundle.staticChunkUrls],
      lazyChunkUrls: [...value.bundle.lazyChunkUrls],
      lazyRuntimeSlots: [...value.bundle.lazyRuntimeSlots],
    },
  };
}

function parsePluginShellUpdate(value: unknown): PluginShellUpdate | null {
  if (!isPlainObject(value) || typeof value.tracked !== "boolean") {
    return null;
  }
  if (
    (value.availableLabel !== undefined &&
      typeof value.availableLabel !== "string") ||
    (value.blockedLabel !== undefined &&
      typeof value.blockedLabel !== "string") ||
    (value.blockedReasons !== undefined && !isStringArray(value.blockedReasons))
  ) {
    return null;
  }
  let lastFailure: PluginShellUpdate["lastFailure"];
  if (value.lastFailure !== undefined) {
    if (
      !isPlainObject(value.lastFailure) ||
      typeof value.lastFailure.version !== "string" ||
      typeof value.lastFailure.label !== "string" ||
      !isFiniteNumber(value.lastFailure.at) ||
      typeof value.lastFailure.detail !== "string"
    ) {
      return null;
    }
    lastFailure = {
      version: value.lastFailure.version,
      label: value.lastFailure.label,
      at: value.lastFailure.at,
      detail: value.lastFailure.detail,
    };
  }
  return {
    tracked: value.tracked,
    ...(value.availableLabel !== undefined
      ? { availableLabel: value.availableLabel }
      : {}),
    ...(value.blockedLabel !== undefined
      ? { blockedLabel: value.blockedLabel }
      : {}),
    ...(value.blockedReasons !== undefined
      ? { blockedReasons: [...value.blockedReasons] }
      : {}),
    ...(lastFailure !== undefined ? { lastFailure } : {}),
  };
}

function parsePluginShellSummary(value: unknown): PluginShellSummary | null {
  if (
    !isPlainObject(value) ||
    typeof value.id !== "string" ||
    !isNullableString(value.name) ||
    typeof value.version !== "string" ||
    typeof value.provenance !== "string" ||
    !PLUGIN_PROVENANCES.has(value.provenance) ||
    (value.catalogMarketplaceName !== undefined &&
      typeof value.catalogMarketplaceName !== "string") ||
    typeof value.enabled !== "boolean" ||
    typeof value.status !== "string" ||
    !PLUGIN_RUNTIME_STATUSES.has(value.status) ||
    !isNullableString(value.statusDetail) ||
    !isNullableString(value.icon) ||
    !isNullableString(value.iconUrl) ||
    !isNullableString(value.logoUrl) ||
    !isNullableString(value.logoDarkUrl) ||
    !isPlainObject(value.icons) ||
    typeof value.hasSettings !== "boolean"
  ) {
    return null;
  }
  const icons: Record<string, string> = {};
  for (const [key, iconVal] of Object.entries(value.icons)) {
    if (typeof iconVal !== "string") {
      return null;
    }
    icons[key] = iconVal;
  }
  const app = parsePluginAppState(value.app);
  const update = parsePluginShellUpdate(value.update);
  if (app === null || update === null) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    version: value.version,
    provenance: value.provenance as PluginShellSummary["provenance"],
    ...(value.catalogMarketplaceName !== undefined
      ? { catalogMarketplaceName: value.catalogMarketplaceName }
      : {}),
    enabled: value.enabled,
    status: value.status as PluginRuntimeStatus,
    statusDetail: value.statusDetail,
    icon: value.icon,
    iconUrl: value.iconUrl,
    logoUrl: value.logoUrl,
    logoDarkUrl: value.logoDarkUrl,
    icons,
    hasSettings: value.hasSettings,
    app,
    update,
  };
}

export function parsePluginShellSummaryResponse(
  value: unknown,
): PluginShellSummaryResponse | null {
  if (
    !isPlainObject(value) ||
    value.version !== PLUGIN_SHELL_SUMMARY_VERSION ||
    !Array.isArray(value.plugins)
  ) {
    return null;
  }
  const plugins: PluginShellSummary[] = [];
  for (const item of value.plugins) {
    const parsed = parsePluginShellSummary(item);
    if (parsed === null) {
      return null;
    }
    plugins.push(parsed);
  }
  return {
    version: PLUGIN_SHELL_SUMMARY_VERSION,
    plugins,
  };
}
