import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as barrel from "../src/index.js";
import * as client from "../src/api-client.js";
import * as common from "../src/common.js";
import * as errors from "../src/errors.js";
import * as realtime from "../src/realtime.js";
import * as realtimeClientParser from "../src/realtime-client-parser.js";
import * as threadTimelineDelta from "../src/thread-timeline-delta.js";
import * as access from "../src/api/access.js";
import * as accessShell from "../src/api/access-shell.js";
import * as environmentClient from "../src/api/environment-client.js";
import * as hostJobs from "../src/api/host-jobs.js";
import * as pluginShell from "../src/api/plugin-shell.js";
import * as promptAttachments from "../src/api/prompt-attachments.js";
import * as providerCommands from "../src/api/provider-commands.js";
import * as serverRoutes from "../src/api/server-routes.js";
import * as sidebarBootstrap from "../src/api/sidebar-bootstrap.js";
import * as systemProviderCatalog from "../src/api/system-provider-catalog.js";
import * as terminalTarget from "../src/api/terminal-target.js";
import * as threadConstants from "../src/api/thread-client-constants.js";
import * as threadCount from "../src/api/thread-count.js";
import * as threadSections from "../src/api/thread-sections.js";

describe("lean server-contract subpath exports", () => {
  it("re-exports identical references from the root barrel", () => {
    expect(barrel.createApiClient).toBe(client.createApiClient);
    expect(barrel.createPublicApiClient).toBe(client.createPublicApiClient);
    expect(barrel.DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT).toBe(
      common.DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT,
    );
    expect(barrel.lifecycleApiErrorSchema).toBe(errors.lifecycleApiErrorSchema);
    expect(barrel.serverMessageLenientSchema).toBe(
      realtime.serverMessageLenientSchema,
    );
    expect(barrel.pluginSignalLenientSchema).toBe(
      realtime.pluginSignalLenientSchema,
    );
    expect(barrel.applyThreadTimelineDelta).toBe(
      threadTimelineDelta.applyThreadTimelineDelta,
    );
    expect(barrel.appShellAccessStateSchema).toBe(
      accessShell.appShellAccessStateSchema,
    );
    expect(barrel.ACCESS_SIGN_IN_THIS_DEVICE_FIRST_ERROR_CODE).toBe(
      accessShell.ACCESS_SIGN_IN_THIS_DEVICE_FIRST_ERROR_CODE,
    );
    expect(barrel.accessSessionResponseSchema).toBe(
      access.accessSessionResponseSchema,
    );
    expect(barrel.updateEnvironmentRequestSchema).toBe(
      environmentClient.updateEnvironmentRequestSchema,
    );
    expect(barrel.hostProviderCliInstallJobResponseSchema).toBe(
      hostJobs.hostProviderCliInstallJobResponseSchema,
    );
    expect(barrel.oldServerCopyDeleteJobResponseSchema).toBe(
      hostJobs.oldServerCopyDeleteJobResponseSchema,
    );
    expect(barrel.pluginShellSummaryResponseSchema).toBe(
      pluginShell.pluginShellSummaryResponseSchema,
    );
    expect(barrel.toPluginShellSummary).toBe(pluginShell.toPluginShellSummary);
    expect(barrel.pluginHasUpdateSurfaces).toBe(
      pluginShell.pluginHasUpdateSurfaces,
    );
    expect(barrel.CURATED_PLUGIN_MARKETPLACE_NAME).toBe(
      pluginShell.CURATED_PLUGIN_MARKETPLACE_NAME,
    );
    expect(barrel.uploadedPromptAttachmentSchema).toBe(
      promptAttachments.uploadedPromptAttachmentSchema,
    );
    expect(barrel.providerCommandSection).toBe(
      providerCommands.providerCommandSection,
    );
    expect(barrel.serverRouteSchema).toBe(serverRoutes.serverRouteSchema);
    expect(barrel.sidebarBootstrapResponseSchema).toBe(
      sidebarBootstrap.sidebarBootstrapResponseSchema,
    );
    expect(barrel.systemProviderCatalogEntrySchema).toBe(
      systemProviderCatalog.systemProviderCatalogEntrySchema,
    );
    expect(barrel.terminalCreateTargetSchema).toBe(
      terminalTarget.terminalCreateTargetSchema,
    );
    expect(barrel.THREAD_TIMELINE_WINDOW_FIELD_KEYS).toBe(
      threadConstants.THREAD_TIMELINE_WINDOW_FIELD_KEYS,
    );
    expect(barrel.TIMELINE_PAGE_FIELD_KEYS).toBe(
      threadConstants.TIMELINE_PAGE_FIELD_KEYS,
    );
    expect(barrel.threadCountGroupBySchema).toBe(
      threadCount.threadCountGroupBySchema,
    );
    expect(barrel.threadSectionSchema).toBe(threadSections.threadSectionSchema);
  });

  it("keeps realtime-client-parser free of runtime imports and Zod schemas", () => {
    const source = readFileSync(
      new URL("../src/realtime-client-parser.ts", import.meta.url),
      "utf8",
    );
    const runtimeImports = [...source.matchAll(/^import\s+(?!type\b)/gm)];
    expect(runtimeImports).toEqual([]);
    expect(typeof realtimeClientParser.parseRealtimeMessage).toBe("function");
    expect(typeof realtimeClientParser.parseChangedMessage).toBe("function");
    expect(typeof realtimeClientParser.isValidRealtimeSubscriptionTarget).toBe(
      "function",
    );
    expect(typeof realtimeClientParser.realtimeSubscriptionTargetKey).toBe(
      "function",
    );
  });
});
