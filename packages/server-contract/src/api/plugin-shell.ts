import { z } from "zod";
import { PLUGIN_SHELL_SUMMARY_VERSION } from "./plugin-shell-helpers.js";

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

export const pluginShellSummaryResponseSchema = z.object({
  version: z.literal(PLUGIN_SHELL_SUMMARY_VERSION),
  plugins: z.array(pluginShellSummarySchema),
});
export type PluginShellSummaryResponse = z.infer<
  typeof pluginShellSummaryResponseSchema
>;

export {
  APP_SHELL_PLUGIN_LIST_ELEMENT_ID,
  CURATED_PLUGIN_MARKETPLACE_NAME,
  PLUGIN_SHELL_SUMMARY_VERSION,
  parsePluginShellSummaryResponse,
  pluginHasUpdateSurfaces,
  pluginShellUpdate,
  toPluginShellSummary,
  type PluginShellSource,
  type PluginShellSourceUpdateState,
} from "./plugin-shell-helpers.js";
