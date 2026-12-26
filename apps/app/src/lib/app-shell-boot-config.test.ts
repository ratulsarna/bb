// @vitest-environment jsdom
import {
  APP_SHELL_BOOT_CONFIG_ELEMENT_ID as CONTRACT_ELEMENT_ID,
  appShellBootConfigSchema,
  type AppShellBootConfig,
} from "@bb/server-contract";
import { defaultExperiments, earlyAdopterExperiments } from "@bb/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_SHELL_BOOT_CONFIG_ELEMENT_ID,
  clearAppShellBootConfig,
  getAppShellBootConfig,
  parseAppShellBootConfig,
  readAppShellBootConfig,
} from "./app-shell-boot-config";

function createDocumentWithBootConfig(text: string | null): Document {
  const doc = document.implementation.createHTMLDocument("bb");
  if (text === null) return doc;
  const script = doc.createElement("script");
  script.type = "application/json";
  script.id = APP_SHELL_BOOT_CONFIG_ELEMENT_ID;
  script.textContent = text;
  doc.head.append(script);
  return doc;
}

const VALID_BOOT_CONFIG: AppShellBootConfig = {
  onboardingCompleted: true,
  experiments: defaultExperiments,
  realtime: {
    serverEpoch: "epoch-1",
    stateRevision: 4,
    pluginsRevision: 1,
  },
};

afterEach(() => {
  clearAppShellBootConfig();
  vi.restoreAllMocks();
});

describe("readAppShellBootConfig", () => {
  it("matches the contract element id constant", () => {
    expect(APP_SHELL_BOOT_CONFIG_ELEMENT_ID).toBe(CONTRACT_ELEMENT_ID);
  });

  it("parses valid boot config, strips the script tag, and clears on sign-out", () => {
    const doc = createDocumentWithBootConfig(JSON.stringify(VALID_BOOT_CONFIG));

    expect(readAppShellBootConfig(doc)).toEqual(VALID_BOOT_CONFIG);
    expect(getAppShellBootConfig()).toEqual(VALID_BOOT_CONFIG);
    expect(doc.getElementById(APP_SHELL_BOOT_CONFIG_ELEMENT_ID)).toBeNull();

    clearAppShellBootConfig();
    expect(getAppShellBootConfig()).toBeNull();
  });

  it("returns null when absent or unreadable", () => {
    expect(
      readAppShellBootConfig(createDocumentWithBootConfig(null)),
    ).toBeNull();
    expect(getAppShellBootConfig()).toBeNull();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const invalidDoc = createDocumentWithBootConfig("{bad json");
    expect(readAppShellBootConfig(invalidDoc)).toBeNull();
    expect(getAppShellBootConfig()).toBeNull();
    expect(
      invalidDoc.getElementById(APP_SHELL_BOOT_CONFIG_ELEMENT_ID),
    ).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("matches appShellBootConfigSchema parity across valid and invalid inputs", () => {
    const { sidebarPagination: _omitted, ...missingExperiment } =
      defaultExperiments;
    const cases: unknown[] = [
      VALID_BOOT_CONFIG,
      {
        onboardingCompleted: false,
        experiments: earlyAdopterExperiments,
        realtime: {
          serverEpoch: "epoch-2",
          stateRevision: 0,
          pluginsRevision: 0,
        },
      },
      null,
      undefined,
      "string",
      42,
      [],
      {},
      { ...VALID_BOOT_CONFIG, extra: true },
      { ...VALID_BOOT_CONFIG, onboardingCompleted: "true" },
      { ...VALID_BOOT_CONFIG, experiments: null },
      { ...VALID_BOOT_CONFIG, experiments: [] },
      { ...VALID_BOOT_CONFIG, experiments: missingExperiment },
      {
        ...VALID_BOOT_CONFIG,
        experiments: { ...defaultExperiments, unknownFlag: true },
      },
      {
        ...VALID_BOOT_CONFIG,
        experiments: { ...defaultExperiments, sidebarPagination: 1 },
      },
      { ...VALID_BOOT_CONFIG, realtime: null },
      { ...VALID_BOOT_CONFIG, realtime: [] },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { ...VALID_BOOT_CONFIG.realtime, extra: 1 },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { ...VALID_BOOT_CONFIG.realtime, serverEpoch: "" },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { ...VALID_BOOT_CONFIG.realtime, serverEpoch: 123 },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { ...VALID_BOOT_CONFIG.realtime, stateRevision: -1 },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { ...VALID_BOOT_CONFIG.realtime, stateRevision: 1.5 },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: {
          ...VALID_BOOT_CONFIG.realtime,
          stateRevision: Number.NaN,
        },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: {
          ...VALID_BOOT_CONFIG.realtime,
          stateRevision: Number.POSITIVE_INFINITY,
        },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { ...VALID_BOOT_CONFIG.realtime, pluginsRevision: -1 },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { ...VALID_BOOT_CONFIG.realtime, pluginsRevision: 2.2 },
      },
      {
        ...VALID_BOOT_CONFIG,
        realtime: { serverEpoch: "e", stateRevision: 0 },
      },
    ];

    for (const candidate of cases) {
      const schemaResult = appShellBootConfigSchema.safeParse(candidate);
      const plainResult = parseAppShellBootConfig(candidate);
      if (schemaResult.success) {
        expect(plainResult).toEqual(schemaResult.data);
      } else {
        expect(plainResult).toBeNull();
      }
    }
  });
});
