import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  createBbSdk,
  createBuiltinPlanCommandTextInput as coreCreateBuiltinPlanCommandTextInput,
} from "../src/core.js";
import {
  createBrowserBbSdk,
  createBrowserTransport,
  createBuiltinPlanCommandTextInput,
} from "../src/browser.js";

function collectShape(value: unknown): unknown {
  if (typeof value === "function") {
    return "fn";
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, member]) => [key, collectShape(member)]),
    );
  }
  return typeof value;
}

describe("createBrowserBbSdk lazy areas", () => {
  it("matches every area, nested sub-area, and enumerable own key of createBbSdk", () => {
    const eager = createBbSdk({
      transport: createBrowserTransport({ baseUrl: "http://localhost" }),
    });
    const browser = createBrowserBbSdk({ baseUrl: "http://localhost" });
    expect(collectShape(browser)).toEqual(collectShape(eager));
  });

  it("preserves spread semantics for plugin-bound SDK areas", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const sdk = createBrowserBbSdk({
      baseUrl: "http://localhost",
      fetch: fetchMock as unknown as typeof fetch,
    });
    const spreadSections = { ...sdk.threadSections };
    expect(typeof spreadSections.list).toBe("function");
    expect(await spreadSections.list()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sdk.threads.get).toBe(sdk.threads.get);
  });

  it("supports synchronous mobileAppDownloads and eager boot reads", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/v1/system/config")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const sdk = createBrowserBbSdk({
      baseUrl: "http://localhost",
      fetch: fetchMock as unknown as typeof fetch,
    });
    const downloads = sdk.system.mobileAppDownloads();
    expect(downloads.ios).toContain("https://");
    expect(downloads.android).toContain("https://");
    expect(await sdk.system.config()).toEqual({ ok: true });
    expect(await sdk.hosts.list()).toEqual([]);
  });

  it("keeps browser.ts and browser-areas.ts free of static core, Zod, and server-contract runtime imports", () => {
    const browserAreasSource = readFileSync(
      new URL("../src/browser-areas.ts", import.meta.url),
      "utf8",
    );
    const browserSource = readFileSync(
      new URL("../src/browser.ts", import.meta.url),
      "utf8",
    );
    for (const source of [browserAreasSource, browserSource]) {
      const runtimeImportSpecifiers = [
        ...source.matchAll(/^import\s+(?!type\b)[\s\S]*?from\s+"([^"]+)"/gm),
      ].map((match) => match[1]);
      for (const specifier of runtimeImportSpecifiers) {
        expect(specifier).not.toBe("./core.js");
        expect(specifier).not.toBe("zod");
        expect(specifier).not.toMatch(/^@bb\/server-contract/);
        expect(specifier).not.toBe("@bb/domain");
      }
    }
    expect(createBuiltinPlanCommandTextInput("")).toEqual(
      coreCreateBuiltinPlanCommandTextInput(""),
    );
    expect(createBuiltinPlanCommandTextInput("ship it")).toEqual(
      coreCreateBuiltinPlanCommandTextInput("ship it"),
    );
  });
});
