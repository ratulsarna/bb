import { describe, expect, it } from "vitest";
import * as constants from "../src/constants.js";
import * as rootContract from "../src/index.js";
import * as geometry from "../src/macos-window-chrome.js";

describe("@bb/desktop-contract zero-Zod subpaths", () => {
  it("exports identical geometry constants as root barrel", () => {
    const rootRecord = rootContract as Record<string, unknown>;
    for (const [key, value] of Object.entries(geometry)) {
      expect(rootRecord[key]).toBe(value);
    }
  });

  it("exports identical constants and helpers as root barrel", () => {
    const rootRecord = rootContract as Record<string, unknown>;
    for (const [key, value] of Object.entries(constants)) {
      expect(rootRecord[key]).toBe(value);
    }
  });
});
