import { z } from "zod";

export const pluginRuntimeStatusSchema = z.enum([
  "starting",
  "running",
  "error",
  "incompatible",
  "missing",
  "disabled",
  "degraded",
  "needs-configuration",
]);
export type PluginRuntimeStatus = z.infer<typeof pluginRuntimeStatusSchema>;

export const pluginAppStateSchema = z.object({
  hasApp: z.boolean(),
  bundle: z
    .object({
      jsUrl: z.string(),
      cssUrl: z.string().nullable(),
      jsBytes: z.number().int().nonnegative(),
      hash: z.string(),
      sdkMajor: z.number(),
      sdkVersion: z.string(),
      compatible: z.boolean(),
      runtimeSlots: z.array(z.string()),
      staticChunkUrls: z.array(z.string()),
      lazyChunkUrls: z.array(z.string()),
      lazyRuntimeSlots: z.array(z.string()),
    })
    .nullable(),
});

export const pluginUpdateOutcomeSchema = z.enum([
  "current",
  "update-available",
  "pinned",
  "incompatible",
  "unavailable",
]);

export const pluginUpdateLastFailureSchema = z
  .object({
    version: z.string(),
    label: z.string(),
    at: z.number(),
    detail: z.string(),
  })
  .optional();

export const pluginShellUpdateSchema = z.object({
  tracked: z.boolean(),
  availableLabel: z.string().optional(),
  blockedLabel: z.string().optional(),
  blockedReasons: z.array(z.string()).optional(),
  lastFailure: pluginUpdateLastFailureSchema,
});
export type PluginShellUpdate = z.infer<typeof pluginShellUpdateSchema>;

export const pluginShellSummaryShape = {
  id: z.string(),
  name: z.string().nullable(),
  version: z.string(),
  provenance: z.enum(["builtin", "direct", "catalog"]),
  catalogMarketplaceName: z.string().optional(),
  enabled: z.boolean(),
  status: pluginRuntimeStatusSchema,
  statusDetail: z.string().nullable(),
  icon: z.string().nullable(),
  iconUrl: z.string().nullable(),
  logoUrl: z.string().nullable(),
  logoDarkUrl: z.string().nullable(),
  icons: z.record(z.string(), z.string()),
  hasSettings: z.boolean(),
  app: pluginAppStateSchema,
};

export const pluginShellSummarySchema = z.object({
  ...pluginShellSummaryShape,
  update: pluginShellUpdateSchema,
});
export type PluginShellSummary = z.infer<typeof pluginShellSummarySchema>;

export const PLUGIN_SHELL_SUMMARY_VERSION = 1;

export const pluginShellSummaryResponseSchema = z.object({
  version: z.literal(PLUGIN_SHELL_SUMMARY_VERSION),
  plugins: z.array(pluginShellSummarySchema),
});
export type PluginShellSummaryResponse = z.infer<
  typeof pluginShellSummaryResponseSchema
>;

export interface PluginShellSourceUpdateState {
  outcome?: z.infer<typeof pluginUpdateOutcomeSchema> | undefined;
  availableLabel?: string | undefined;
  blockedLabel?: string | undefined;
  blockedReasons?: string[] | undefined;
  lastFailure?: z.infer<typeof pluginUpdateLastFailureSchema>;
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

export const APP_SHELL_PLUGIN_LIST_ELEMENT_ID = "bb-plugin-list";

export const CURATED_PLUGIN_MARKETPLACE_NAME = "bb-community";
