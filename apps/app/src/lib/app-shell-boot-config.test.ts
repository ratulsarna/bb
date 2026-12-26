// @vitest-environment jsdom
import {
  APP_SHELL_BOOT_CONFIG_ELEMENT_ID,
  type AppShellBootConfig,
} from "@bb/server-contract";
import { defaultExperiments } from "@bb/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAppShellBootConfig,
  getAppShellBootConfig,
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
});
