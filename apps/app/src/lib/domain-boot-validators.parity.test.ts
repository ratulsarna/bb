import {
  availableModelSchema,
  promptTextMentionSchema,
  providerInfoSchema,
  resolvedThreadExecutionOptionsSchema,
  sessionOptionSelectionsSchema,
} from "@bb/domain";
import {
  parseBridgeServers,
  parseNativeShellHandshake,
  parseShellToPageEvent,
  safeAreaInsetsSchema,
} from "@bb/mobile-bridge";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { initialPromptSeedSchema } from "@/components/promptbox/mentions/initial-prompt-draft";
import { parseSessionOptionSelections } from "@/hooks/thread-creation-options/persisted-selection-fields";
import { parseCachedModelCatalog } from "./model-catalog-cache";
import {
  parseBridgeServersValue,
  parseNativeShellHandshakeValue,
  parseSafeAreaInsets,
  parseShellToPageEventValue,
} from "./native-shell/native-shell";
import { parseProviderList } from "./provider-list-cache";
import { parseResolvedThreadExecutionOptions } from "./thread-execution-options-cache";

describe("boot zero-Zod validator parity", () => {
  it("matches availableModelSchema for model catalog cache", () => {
    const zodSchema = z.object({
      models: z.array(availableModelSchema),
      selectedOnlyModels: z.array(availableModelSchema),
    });
    const validModel = {
      id: "m1",
      model: "gpt-test",
      displayName: "GPT Test",
      description: "Desc",
      supportedReasoningEfforts: [
        { reasoningEffort: "high", description: "High", label: "High" },
      ],
      defaultReasoningEffort: "high",
      supportedServiceTiers: [{ id: "fast", label: "Fast" }],
      sessionOptions: [
        {
          id: "mode",
          label: "Mode",
          type: "select",
          value: "a",
          values: [{ id: "a", label: "A" }],
        },
        {
          id: "flag",
          label: "Flag",
          type: "boolean",
          value: true,
          fixed: false,
        },
      ],
      isDefault: true,
    };
    const samples: unknown[] = [
      { models: [validModel], selectedOnlyModels: [] },
      {
        models: [{ ...validModel, reasoningDiscovery: "unknown" }],
        selectedOnlyModels: [validModel],
      },
      {
        models: [{ ...validModel, reasoningDiscovery: "bogus" }],
        selectedOnlyModels: [],
      },
      { models: [{ ...validModel, isDefault: "yes" }], selectedOnlyModels: [] },
      { models: "bad", selectedOnlyModels: [] },
      null,
    ];
    for (const sample of samples) {
      const zRes = zodSchema.safeParse(sample);
      const pRes = parseCachedModelCatalog(sample);
      expect(pRes !== null).toBe(zRes.success);
      if (zRes.success) expect(pRes).toEqual(zRes.data);
    }
  });

  it("matches providerInfoSchema for provider list cache", () => {
    const zodSchema = z.array(providerInfoSchema);
    const validProvider = {
      id: "codex",
      pluginId: "provider-codex",
      displayName: "Codex",
      logoUrl: null,
      maintenance: { health: true, usage: false, installation: true },
      capabilities: {
        supportsThreadArchive: true,
        supportsThreadRename: true,
        supportsServiceTier: true,
        supportsNativeUserQuestion: false,
        supportsFork: true,
        supportsSessionRewind: false,
        permissionModes: ["accept-edits", "auto", "full"],
        modelCatalogScope: "host",
      },
      composerActions: [
        { kind: "skills", trigger: "$" },
        {
          kind: "plan",
          command: { trigger: "/", name: "plan", trailingText: " " },
        },
      ],
      completedTurnDisplay: "collapse",
      activeTurnDisplay: "rows",
      available: true,
      placement: "host",
      strings: {
        signInHint: "Sign in",
        expiredHint: "Expired",
        installUrl: "https://example.com",
        iconTint: { light: "#000", dark: "#fff" },
      },
      serviceTiers: [{ id: "fast", label: "Fast" }],
      reasoningLevels: [{ id: "high", label: "High" }],
      extensionKinds: { "bb/test": { item: true, state: false } },
    };
    const samples: unknown[] = [
      [validProvider],
      [{ ...validProvider, pluginId: "" }],
      [
        {
          ...validProvider,
          capabilities: { ...validProvider.capabilities, permissionModes: [] },
        },
      ],
      [
        {
          ...validProvider,
          extensionKinds: { INVALID: { item: true, state: false } },
        },
      ],
      "not-an-array",
    ];
    for (const sample of samples) {
      const zRes = zodSchema.safeParse(sample);
      const pRes = parseProviderList(sample);
      expect(pRes !== null).toBe(zRes.success);
      if (zRes.success) expect(pRes).toEqual(zRes.data);
    }
  });

  it("matches resolvedThreadExecutionOptionsSchema", () => {
    const samples: unknown[] = [
      {
        model: "gpt-test",
        serviceTier: "default",
        reasoningLevel: "high",
        permissionMode: "full",
        source: "client/turn/start",
        seq: 3,
      },
      {
        model: "gpt-test",
        serviceTier: "default",
        reasoningLevel: "high",
        permissionMode: "invalid",
        source: "client/turn/start",
      },
      {
        model: "",
        serviceTier: "default",
        reasoningLevel: "high",
        permissionMode: "auto",
        source: "client/turn/start",
      },
      null,
    ];
    for (const sample of samples) {
      const zRes = resolvedThreadExecutionOptionsSchema.safeParse(sample);
      const pRes = parseResolvedThreadExecutionOptions(sample);
      expect(pRes !== null).toBe(zRes.success);
      if (zRes.success) expect(pRes).toEqual(zRes.data);
    }
  });

  it("matches @bb/mobile-bridge parsers for handshake, servers, safe area, and events", () => {
    const handshakes: unknown[] = [
      {
        bridgeVersion: 6,
        appVersion: "1.0.0",
        platform: "ios",
        profileMode: "connect",
        secureContext: true,
        safeArea: { top: 44, right: 0, bottom: 34, left: 0 },
        capabilities: ["haptic", "unknown-future-cap", "badge"],
        nativeDownloads: true,
        deviceAccess: "adopt",
      },
      {
        bridgeVersion: 0,
        appVersion: "1.0.0",
        platform: "ios",
        profileMode: "connect",
        secureContext: true,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
        capabilities: [],
      },
      {
        bridgeVersion: 1,
        appVersion: "1.0.0",
        platform: "ios",
        profileMode: "connect",
        secureContext: true,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
        capabilities: [],
        extra: 1,
      },
    ];
    for (const h of handshakes) {
      expect(parseNativeShellHandshakeValue(h)).toEqual(
        parseNativeShellHandshake(h),
      );
    }

    const serverLists: unknown[] = [
      [
        {
          id: "s1",
          name: "Local",
          origin: "http://127.0.0.1:3000",
          kind: "local",
          active: true,
        },
      ],
      [
        {
          id: "s1",
          name: "Bad",
          origin: "not-a-url",
          kind: "local",
          active: true,
        },
      ],
      [
        {
          id: "s1",
          name: "Extra",
          origin: "https://example.com",
          kind: "custom",
          active: false,
          extra: true,
        },
      ],
    ];
    for (const s of serverLists) {
      expect(parseBridgeServersValue(s)).toEqual(parseBridgeServers(s));
    }

    const insets: unknown[] = [
      { top: 10, right: 0, bottom: 20, left: 0 },
      { top: -1, right: 0, bottom: 0, left: 0 },
      { top: 10, right: 0, bottom: 20, left: 0, extra: 1 },
    ];
    for (const inset of insets) {
      const zRes = safeAreaInsetsSchema.safeParse(inset);
      expect(parseSafeAreaInsets(inset)).toEqual(
        zRes.success ? zRes.data : null,
      );
    }

    const events: unknown[] = [
      { type: "resume" },
      { type: "resume", extra: 1 },
      { type: "safe-area", safeArea: { top: 1, right: 2, bottom: 3, left: 4 } },
      { type: "voice-level", level: 0.5 },
      { type: "voice-level", level: 1.5 },
      { type: "navigate", path: "/threads/1" },
      { type: "navigate", path: "//evil.com" },
      {
        type: "servers",
        servers: [
          {
            id: "1",
            name: "Main",
            origin: "https://example.com",
            kind: "account",
            active: true,
          },
        ],
      },
      {
        type: "response",
        id: "req1",
        response: { ok: true, result: { a: 1 } },
      },
      { type: "response", id: "req1", response: { ok: false, error: "boom" } },
      { type: "response", id: "", response: { ok: true } },
    ];
    for (const evt of events) {
      expect(parseShellToPageEventValue(evt)).toEqual(
        parseShellToPageEvent(evt),
      );
    }
  });

  it("matches initialPromptSeedSchema and sessionOptionSelectionsSchema", () => {
    const zodSeedSchema = z.union([
      z.string().min(1),
      z.object({
        text: z.string().min(1),
        mentions: z.array(promptTextMentionSchema),
      }),
    ]);
    const seeds: unknown[] = [
      "hello",
      "",
      { text: "check @foo", mentions: [] },
      {
        text: "check @foo",
        mentions: [
          {
            start: 6,
            end: 10,
            resource: {
              kind: "folder",
              folderId: "sec_1",
              label: "Inbox",
            },
          },
          {
            start: 0,
            end: 5,
            resource: {
              kind: "plugin",
              pluginId: "git",
              itemId: "pr:1",
              label: "#1",
              icon: null,
            },
          },
        ],
      },
      { text: "", mentions: [] },
      { text: "bad", mentions: [{ start: -1, end: 1, resource: {} }] },
      null,
      123,
    ];
    for (const seed of seeds) {
      const zRes = zodSeedSchema.safeParse(seed);
      const pRes = initialPromptSeedSchema.safeParse(seed);
      expect(pRes.success).toBe(zRes.success);
      if (zRes.success && pRes.success) {
        expect(pRes.data).toEqual(zRes.data);
      }
    }

    const sessionOptionSamples: unknown[] = [
      {},
      { mode: "fast", verbose: true },
      { "": "bad" },
      { count: 1 },
      null,
      [],
      "invalid",
    ];
    for (const sample of sessionOptionSamples) {
      const zRes = sessionOptionSelectionsSchema.safeParse(sample);
      const pRes = parseSessionOptionSelections(sample);
      if (zRes.success) {
        expect(pRes).toEqual(zRes.data);
      } else {
        expect(pRes).toBeNull();
      }
    }
  });
});
