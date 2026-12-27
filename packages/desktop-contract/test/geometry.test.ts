import { describe, expect, it } from "vitest";
import * as rootContract from "../src/index.js";
import * as geometry from "../src/macos-window-chrome.js";

describe("@bb/desktop-contract/geometry subpath", () => {
  it("exports identical geometry constants as root barrel", () => {
    const rootRecord = rootContract as Record<string, unknown>;
    for (const [key, value] of Object.entries(geometry)) {
      expect(rootRecord[key]).toBe(value);
    }
  });
});
