// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getBootPreloadRoutePluginId,
  prefetchPriorityBootPluginsFromAppShell,
  prefetchThreadListPreferencesFromAppShell,
  resetThreadListPreferencesPrefetchForTest,
} from "./thread-list-preferences-prefetch";

function setShellPlugins(plugins: unknown): void {
  document.getElementById("bb-plugin-list")?.remove();
  const script = document.createElement("script");
  script.type = "application/json";
  script.id = "bb-plugin-list";
  script.textContent = JSON.stringify({ version: 1, plugins });
  document.head.appendChild(script);
}

afterEach(() => {
  document.getElementById("bb-plugin-list")?.remove();
  for (const link of document.head.querySelectorAll("link")) {
    link.remove();
  }
  resetThreadListPreferencesPrefetchForTest();
});

describe("prefetchPriorityBootPluginsFromAppShell", () => {
  it("extracts route-owned plugin IDs for plugin panels and plugin settings", () => {
    expect(getBootPreloadRoutePluginId("/")).toBeNull();
    expect(getBootPreloadRoutePluginId("/threads/thr_1")).toBeNull();
    expect(getBootPreloadRoutePluginId("/plugins/pipeline")).toBeNull();
    expect(getBootPreloadRoutePluginId("/plugins/pipeline/board")).toBe(
      "pipeline",
    );
    expect(getBootPreloadRoutePluginId("/settings/plugins/bb--git")).toBe(
      "bb--git",
    );
  });

  it("preloads only thread-list on root routes with script preload and omits composer", () => {
    setShellPlugins([
      {
        id: "thread-list",
        enabled: true,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/aaaa/app.js",
            staticChunkUrls: [
              "/api/v1/plugin-app-assets/aaaa/chunks/shared.js",
            ],
          },
        },
      },
      {
        id: "bb--composer",
        enabled: true,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/comp/app.js",
            staticChunkUrls: [],
          },
        },
      },
    ]);

    const urls = prefetchPriorityBootPluginsFromAppShell("/", document);
    expect(urls).toEqual([
      "/api/v1/plugin-app-assets/aaaa/app.js",
      "/api/v1/plugin-app-assets/aaaa/chunks/shared.js",
    ]);

    const links = Array.from(document.head.querySelectorAll("link"));
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("rel")).toBe("preload");
    expect(links[0]?.getAttribute("as")).toBe("script");
    expect(links[0]?.getAttribute("crossorigin")).toBe("anonymous");
    expect(links[0]?.getAttribute("fetchpriority")).toBeNull();
  });

  it("preloads only the active route plugin on plugin and settings routes without thread-list", () => {
    setShellPlugins([
      {
        id: "thread-list",
        enabled: true,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/tl/app.js",
            staticChunkUrls: [],
          },
        },
      },
      {
        id: "pipeline",
        enabled: true,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/pl/app.js",
            staticChunkUrls: [],
          },
        },
      },
    ]);

    expect(
      prefetchPriorityBootPluginsFromAppShell(
        "/plugins/pipeline/board",
        document,
      ),
    ).toEqual(["/api/v1/plugin-app-assets/pl/app.js"]);

    const links = Array.from(document.head.querySelectorAll("link"));
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe(
      "/api/v1/plugin-app-assets/pl/app.js",
    );
    expect(links[0]?.getAttribute("rel")).toBe("preload");
    expect(links[0]?.getAttribute("as")).toBe("script");
    expect(links[0]?.getAttribute("crossorigin")).toBe("anonymous");

    for (const link of links) link.remove();
    expect(
      prefetchPriorityBootPluginsFromAppShell("/settings", document),
    ).toEqual([]);
    expect(
      prefetchPriorityBootPluginsFromAppShell("/plugins/pipeline", document),
    ).toEqual([]);
    expect(
      prefetchPriorityBootPluginsFromAppShell(
        "/settings/plugins/pipeline",
        document,
      ),
    ).toEqual(["/api/v1/plugin-app-assets/pl/app.js"]);
  });

  it("skips disabled, inactive, incompatible, and unsafe URLs", () => {
    setShellPlugins([
      {
        id: "thread-list",
        enabled: false,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/tl/app.js",
            staticChunkUrls: [],
          },
        },
      },
      {
        id: "pipeline",
        enabled: true,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "https://evil.example/app.js",
            staticChunkUrls: [],
          },
        },
      },
    ]);

    expect(
      prefetchPriorityBootPluginsFromAppShell(
        "/plugins/pipeline/board",
        document,
      ),
    ).toEqual([]);
    expect(document.head.querySelectorAll("link")).toHaveLength(0);
  });
});

describe("prefetchThreadListPreferencesFromAppShell", () => {
  it("prefetches listPreferences once when thread-list is active in the shell summary", async () => {
    setShellPlugins([
      {
        id: "thread-list",
        enabled: true,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/tl/app.js",
            staticChunkUrls: [],
          },
        },
      },
    ]);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            result: { preferences: { organizationMode: "project" } },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    expect(prefetchThreadListPreferencesFromAppShell(document, fetchMock)).toBe(
      true,
    );
    expect(prefetchThreadListPreferencesFromAppShell(document, fetchMock)).toBe(
      false,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/plugins/thread-list/rpc/listPreferences",
      expect.objectContaining({ method: "POST", body: "null" }),
    );

    const prefetchSymbol = Symbol.for("bb.thread-list.preferencesPrefetch");
    const host = globalThis as typeof globalThis & {
      [prefetchSymbol]?: { pluginId: string; promise: Promise<unknown> };
    };
    const entry = host[prefetchSymbol];
    expect(entry?.pluginId).toBe("thread-list");
    expect(await entry?.promise).toEqual({
      preferences: { organizationMode: "project" },
    });
  });

  it("skips prefetch when thread-list is disabled, inactive, or absent", () => {
    const fetchMock = vi.fn();
    expect(prefetchThreadListPreferencesFromAppShell(document, fetchMock)).toBe(
      false,
    );

    setShellPlugins([
      {
        id: "thread-list",
        enabled: false,
        status: "running",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/tl/app.js",
            staticChunkUrls: [],
          },
        },
      },
    ]);
    expect(prefetchThreadListPreferencesFromAppShell(document, fetchMock)).toBe(
      false,
    );

    setShellPlugins([
      {
        id: "thread-list",
        enabled: true,
        status: "starting",
        app: {
          hasApp: true,
          bundle: {
            compatible: true,
            jsUrl: "/api/v1/plugin-app-assets/tl/app.js",
            staticChunkUrls: [],
          },
        },
      },
    ]);
    expect(prefetchThreadListPreferencesFromAppShell(document, fetchMock)).toBe(
      false,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
