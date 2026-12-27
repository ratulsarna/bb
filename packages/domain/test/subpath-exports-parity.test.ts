import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as rootDomain from "../src/index.js";
import * as activeTurnDisplayDefaults from "../src/active-turn-display-defaults.js";
import * as applicationLinkApprovals from "../src/application-link-approvals.js";
import * as applicationLinkApprovalsStore from "../src/application-link-approvals-store.js";
import * as appKeybindingsHelpers from "../src/app-keybindings-helpers.js";
import * as appSettingsDefaults from "../src/app-settings-defaults.js";
import * as appThemeDefaults from "../src/app-theme-defaults.js";
import * as backgroundTaskHelpers from "../src/background-task-helpers.js";
import * as codeThemeDefaults from "../src/code-theme-defaults.js";
import * as debouncedCallbackScheduler from "../src/debounced-callback-scheduler.js";
import * as environmentStatus from "../src/environment-status.js";
import * as executionOptions from "../src/execution-options.js";
import * as experimentsDefaults from "../src/experiments-defaults.js";
import * as featureFlagsDefaults from "../src/feature-flags-defaults.js";
import * as hostListLimits from "../src/host-list-limits.js";
import * as hostPath from "../src/host-path.js";
import * as hostStatus from "../src/host-status.js";
import * as itemPresentationHelpers from "../src/item-presentation-helpers.js";
import * as jsonValueGuard from "../src/json-value-guard.js";
import * as machineKindHelpers from "../src/machine-kind-helpers.js";
import * as mobileApp from "../src/mobile-app.js";
import * as pendingInteractionGuards from "../src/pending-interaction-guards.js";
import * as pluginCatalogCategories from "../src/plugin-catalog-categories.js";
import * as pluginIcon from "../src/plugin-icon.js";
import * as pluginIds from "../src/plugin-ids.js";
import * as projectConstants from "../src/project-constants.js";
import * as projectPath from "../src/project-path.js";
import * as promptAttachmentLimits from "../src/prompt-attachment-limits.js";
import * as promptHelpers from "../src/prompt-helpers.js";
import * as promptHistoryHelpers from "../src/prompt-history-helpers.js";
import * as providerExtensionKindHelpers from "../src/provider-extension-kind-helpers.js";
import * as providerModelCatalog from "../src/provider-model-catalog.js";
import * as queuedMessageConstants from "../src/queued-message-constants.js";
import * as realtimeTargetKey from "../src/realtime-target-key.js";
import * as realtimeTargets from "../src/realtime-targets.js";
import * as reasoningLevel from "../src/reasoning-level.js";
import * as serverMoveHelpers from "../src/server-move-helpers.js";
import * as serviceTier from "../src/service-tier.js";
import * as terminalHelpers from "../src/terminal-helpers.js";
import * as threadFields from "../src/thread-fields.js";
import * as threadIds from "../src/thread-ids.js";
import * as threadRuntimeConstants from "../src/thread-runtime-constants.js";
import * as threadSessionOptionsHelpers from "../src/thread-session-options-helpers.js";
import * as uiPreferencesDefaults from "../src/ui-preferences-defaults.js";

const srcDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src",
);

const SCHEMA_FREE_SUBPATHS = [
  "active-turn-display-defaults.ts",
  "application-link-approvals-store.ts",
  "app-keybindings-helpers.ts",
  "app-settings-defaults.ts",
  "app-theme-defaults.ts",
  "background-task-helpers.ts",
  "code-theme-defaults.ts",
  "debounced-callback-scheduler.ts",
  "execution-options.ts",
  "experiments-defaults.ts",
  "feature-flags-defaults.ts",
  "host-list-limits.ts",
  "host-path.ts",
  "item-presentation-helpers.ts",
  "json-value-guard.ts",
  "machine-kind-helpers.ts",
  "mobile-app.ts",
  "pending-interaction-guards.ts",
  "plugin-catalog-categories.ts",
  "plugin-icon.ts",
  "plugin-ids.ts",
  "project-constants.ts",
  "project-path.ts",
  "prompt-attachment-limits.ts",
  "prompt-helpers.ts",
  "prompt-history-helpers.ts",
  "provider-extension-kind-helpers.ts",
  "provider-model-catalog.ts",
  "queued-message-constants.ts",
  "realtime-target-key.ts",
  "reasoning-level.ts",
  "server-move-helpers.ts",
  "service-tier.ts",
  "terminal-helpers.ts",
  "thread-fields.ts",
  "thread-ids.ts",
  "thread-runtime-constants.ts",
  "thread-session-options-helpers.ts",
  "ui-preferences-defaults.ts",
] as const;

function collectRuntimeImportSpecifiers(filePath: string): string[] {
  const source = fs.readFileSync(filePath, "utf8");
  const specifiers: string[] = [];
  const statementRe =
    /(?:import|export)\s+(?!type\b)[\s\S]*?\bfrom\s+["']([^"']+)["']/gu;
  for (const match of source.matchAll(statementRe)) {
    const specifier = match[1];
    if (specifier !== undefined) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

function importsZodTransitively(
  entryFile: string,
  visited = new Set<string>(),
): boolean {
  if (visited.has(entryFile)) return false;
  visited.add(entryFile);
  for (const specifier of collectRuntimeImportSpecifiers(entryFile)) {
    if (specifier === "zod" || specifier.startsWith("zod/")) {
      return true;
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      const resolved = path.resolve(
        path.dirname(entryFile),
        specifier.replace(/\.js$/u, ".ts"),
      );
      if (
        fs.existsSync(resolved) &&
        importsZodTransitively(resolved, visited)
      ) {
        return true;
      }
    }
  }
  return false;
}

describe("@bb/domain subpath exports parity", () => {
  it("preserves identical references between root barrel and re-exported subpaths", () => {
    const modules: readonly [string, Record<string, unknown>][] = [
      ["active-turn-display-defaults", activeTurnDisplayDefaults],
      ["app-keybindings-helpers", appKeybindingsHelpers],
      ["app-settings-defaults", appSettingsDefaults],
      ["app-theme-defaults", appThemeDefaults],
      ["background-task-helpers", backgroundTaskHelpers],
      ["code-theme-defaults", codeThemeDefaults],
      ["debounced-callback-scheduler", debouncedCallbackScheduler],
      ["environment-status", environmentStatus],
      ["execution-options", executionOptions],
      ["experiments-defaults", experimentsDefaults],
      ["feature-flags-defaults", featureFlagsDefaults],
      ["host-list-limits", hostListLimits],
      ["host-path", hostPath],
      ["host-status", hostStatus],
      ["item-presentation-helpers", itemPresentationHelpers],
      ["machine-kind-helpers", machineKindHelpers],
      ["mobile-app", mobileApp],
      ["pending-interaction-guards", pendingInteractionGuards],
      ["plugin-catalog-categories", pluginCatalogCategories],
      ["plugin-icon", pluginIcon],
      ["plugin-ids", pluginIds],
      ["project-constants", projectConstants],
      ["project-path", projectPath],
      ["prompt-attachment-limits", promptAttachmentLimits],
      ["prompt-helpers", promptHelpers],
      ["prompt-history-helpers", promptHistoryHelpers],
      ["provider-extension-kind-helpers", providerExtensionKindHelpers],
      ["provider-model-catalog", providerModelCatalog],
      ["queued-message-constants", queuedMessageConstants],
      ["reasoning-level", reasoningLevel],
      ["server-move-helpers", serverMoveHelpers],
      ["service-tier", serviceTier],
      ["terminal-helpers", terminalHelpers],
      ["thread-ids", threadIds],
      ["thread-runtime-constants", threadRuntimeConstants],
      ["thread-session-options-helpers", threadSessionOptionsHelpers],
      ["ui-preferences-defaults", uiPreferencesDefaults],
    ];

    const rootRecord = rootDomain as Record<string, unknown>;
    for (const [name, mod] of modules) {
      for (const [exportName, value] of Object.entries(mod)) {
        if (exportName in rootRecord) {
          expect(
            rootRecord[exportName],
            `${name}.${exportName} should match root @bb/domain reference`,
          ).toBe(value);
        }
      }
    }
  });

  it("keeps defaultUiPreferences aligned with uiPreferenceDefinitions", () => {
    for (const key of rootDomain.UI_PREFERENCE_KEYS) {
      expect(uiPreferencesDefaults.getUiPreferenceDefault(key)).toEqual(
        rootDomain.uiPreferenceDefinitions[key].defaultValue,
      );
      expect(uiPreferencesDefaults.defaultUiPreferences[key]).toEqual(
        rootDomain.uiPreferenceDefinitions[key].defaultValue,
      );
    }
  });

  it("matches root threadTimelineSubscriptionTargetSchema behavior in realtime-targets", () => {
    const samples: unknown[] = [
      {
        kind: "thread-timeline",
        threadId: "thr_abcdefghij",
        segmentLimit: null,
        deferContent: false,
      },
      {
        kind: "thread-timeline",
        threadId: "thr_abcdefghij",
        segmentLimit: 50,
        deferContent: true,
      },
      {
        kind: "thread-timeline",
        threadId: "",
        segmentLimit: null,
        deferContent: false,
      },
      {
        kind: "thread-timeline",
        threadId: "thr_abcdefghij",
        segmentLimit: 0,
        deferContent: false,
      },
      {
        kind: "thread-timeline",
        threadId: "thr_abcdefghij",
        segmentLimit: null,
        deferContent: false,
        extra: true,
      },
      { kind: "thread-list" },
    ];

    for (const sample of samples) {
      const rootResult =
        rootDomain.threadTimelineSubscriptionTargetSchema.safeParse(sample);
      const narrowResult =
        realtimeTargets.threadTimelineSubscriptionTargetSchema.safeParse(
          sample,
        );
      expect(narrowResult.success).toBe(rootResult.success);
      if (rootResult.success && narrowResult.success) {
        expect(narrowResult.data).toEqual(rootResult.data);
      }
    }
  });

  it("matches root realtimeSubscriptionTargetKey across all target kinds", () => {
    const targets: readonly rootDomain.RealtimeSubscriptionTarget[] = [
      { kind: "thread-detail", threadId: "thr_abcdefghij" },
      {
        kind: "thread-timeline",
        threadId: "thr_abcdefghij",
        segmentLimit: null,
        deferContent: false,
      },
      {
        kind: "thread-timeline",
        threadId: "thr_abcdefghij",
        segmentLimit: 25,
        deferContent: true,
      },
      { kind: "thread-list" },
      { kind: "project-detail", projectId: "proj_1" },
      { kind: "project-list" },
      { kind: "environment-detail", environmentId: "env_1" },
      { kind: "environment-list" },
      { kind: "host-detail", hostId: "host_1" },
      { kind: "host-list" },
      { kind: "plugin", pluginId: "bb--git" },
      {
        kind: "plugin-read",
        pluginId: "bb--git",
        method: "status",
        read: { input: { b: 1, a: [2, { d: 4, c: 3 }] } },
      },
      {
        kind: "plugin-read",
        pluginId: "bb--git",
        method: "status",
        read: { key: "repo:main" },
      },
      { kind: "system" },
    ];

    for (const target of targets) {
      expect(realtimeTargetKey.realtimeSubscriptionTargetKey(target)).toBe(
        rootDomain.realtimeSubscriptionTargetKey(target),
      );
    }
  });

  it("keeps every schema-free subpath free of runtime zod imports", () => {
    for (const file of SCHEMA_FREE_SUBPATHS) {
      expect(
        importsZodTransitively(path.join(srcDir, file)),
        `${file} must not import zod at runtime`,
      ).toBe(false);
    }
  });

  it("keeps realtime-targets decoupled from change-kinds and thread schemas", () => {
    const specifiers = collectRuntimeImportSpecifiers(
      path.join(srcDir, "realtime-targets.ts"),
    );
    expect(specifiers).toEqual(["zod"]);
  });

  it("matches threadWithRuntimeSchema.shape keys in thread-fields", () => {
    expect(Object.keys(threadFields.threadWithRuntimeShape.shape)).toEqual(
      Object.keys(rootDomain.threadWithRuntimeSchema.shape),
    );
    expect([...threadFields.THREAD_WITH_RUNTIME_KEYS]).toEqual(
      Object.keys(rootDomain.threadWithRuntimeSchema.shape),
    );
  });

  it("matches jsonValueSchema behavior in json-value-guard", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const samples: unknown[] = [
      null,
      true,
      false,
      0,
      42.5,
      "hello",
      [],
      [1, "a", null, { nested: [true] }],
      { a: 1, b: null },
      Object.assign(Object.create(null), { k: "v" }),
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      () => {},
      Symbol("s"),
      1n,
      new Date(),
      { bad: undefined },
      [1, Number.NaN],
    ];
    for (const sample of samples) {
      expect(jsonValueGuard.isJsonValue(sample)).toBe(
        rootDomain.jsonValueSchema.safeParse(sample).success,
      );
    }
    expect(jsonValueGuard.isJsonValue(cyclic)).toBe(false);
  });

  it("keeps application-link-approvals-store aligned with application-link-approvals", () => {
    expect(
      applicationLinkApprovalsStore.APPLICATION_LINK_APPROVALS_STORAGE_KEY,
    ).toBe(applicationLinkApprovals.APPLICATION_LINK_APPROVALS_STORAGE_KEY);
    expect(applicationLinkApprovalsStore.createApplicationLinkApprovals).toBe(
      applicationLinkApprovals.createApplicationLinkApprovals,
    );
  });
});
