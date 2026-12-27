// @vitest-environment jsdom

import { systemProviderCatalogEntrySchema } from "@bb/server-contract/system-provider-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseCachedProviderCatalog,
  readCachedProviderCatalog,
  writeCachedProviderCatalog,
} from "./provider-catalog-cache";

const zodCatalogSchema = systemProviderCatalogEntrySchema.array();

const BASE_INFO = {
  id: "codex",
  pluginId: "provider-codex",
  displayName: "Codex",
  family: "openai",
  icon: { glyph: "C" },
  logoUrl: "https://example.com/codex.svg",
  maintenance: { health: true, usage: true, installation: false },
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
    {
      kind: "goal",
      command: { trigger: "/", name: "goal", trailingText: "" },
    },
  ],
  completedTurnDisplay: "collapse",
  activeTurnDisplay: "rows",
  available: true,
  placement: "host",
  strings: {
    signInHint: "Sign in",
    expiredHint: "Expired",
    installUrl: "https://example.com/install",
    brandPrefix: "OpenAI",
    planModeCopy: "Plan",
    iconTint: { light: "#000", dark: "#fff" },
  },
  serviceTiers: [{ id: "flex", label: "Flex", description: "Fast" }],
  reasoningLevels: [{ id: "high", label: "High", icon: "Zap" }],
  extensionKinds: { "provider-codex/tool": { item: true, state: false } },
};

const BASE_ENTRY = {
  id: "codex",
  displayName: "Codex",
  pluginId: "provider-codex",
  pluginName: "Codex Plugin",
  pluginEnabled: true,
  enabled: true,
  available: true,
  logoUrl: null,
  info: BASE_INFO,
};

afterEach(() => {
  window.localStorage.clear();
});

describe("provider-catalog-cache", () => {
  it("matches systemProviderCatalogEntrySchema.array() across valid and invalid payloads", () => {
    const cases: unknown[] = [
      [],
      [BASE_ENTRY],
      [{ ...BASE_ENTRY, info: null, extra: "stripped" }],
      [
        {
          ...BASE_ENTRY,
          info: {
            ...BASE_INFO,
            family: undefined,
            icon: undefined,
            logoUrl: null,
            activeTurnDisplay: "rollup",
            completedTurnDisplay: "flat",
            placement: "server",
            strings: undefined,
            serviceTiers: undefined,
            reasoningLevels: undefined,
            extensionKinds: undefined,
            extraInfo: true,
          },
        },
      ],
      null,
      {},
      [{ ...BASE_ENTRY, enabled: "yes" }],
      [{ ...BASE_ENTRY, info: { ...BASE_INFO, pluginId: "" } }],
      [{ ...BASE_ENTRY, info: { ...BASE_INFO, logoUrl: "" } }],
      [
        {
          ...BASE_ENTRY,
          info: {
            ...BASE_INFO,
            capabilities: { ...BASE_INFO.capabilities, permissionModes: [] },
          },
        },
      ],
      [
        {
          ...BASE_ENTRY,
          info: {
            ...BASE_INFO,
            composerActions: [
              {
                kind: "plan",
                command: { trigger: "/", name: "bad name", trailingText: "" },
              },
            ],
          },
        },
      ],
      [
        {
          ...BASE_ENTRY,
          info: {
            ...BASE_INFO,
            extensionKinds: { INVALID: { item: true, state: false } },
          },
        },
      ],
      [
        {
          ...BASE_ENTRY,
          info: {
            ...BASE_INFO,
            strings: {
              ...BASE_INFO.strings,
              iconTint: { light: "", dark: "#fff" },
            },
          },
        },
      ],
    ];

    for (const candidate of cases) {
      const expected = zodCatalogSchema.safeParse(candidate);
      const actual = parseCachedProviderCatalog(candidate);
      const label = JSON.stringify(candidate).slice(0, 120);
      if (expected.success) {
        expect(actual, label).toEqual(expected.data);
      } else {
        expect(actual, label).toBeNull();
      }
    }
  });

  it("reads and writes cached provider catalog entries", () => {
    const valid = zodCatalogSchema.parse([BASE_ENTRY]);
    writeCachedProviderCatalog(valid);
    expect(readCachedProviderCatalog()).toEqual(valid);

    window.localStorage.setItem("bb.provider-catalog.1", JSON.stringify([{}]));
    expect(readCachedProviderCatalog()).toBeNull();
  });
});
