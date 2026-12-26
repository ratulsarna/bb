import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginShellSummaryResponse } from "@bb/server-contract";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  bindAppShellExtraHead,
  getRoutePreloadPluginId,
  priorityPreloadPluginIdsForPath,
  renderPriorityPluginPreloadLinks,
} from "./app-shell-plugin-preloads.js";
import { registerStaticAppRoutes } from "./server.js";

function pluginSummary(
  overrides: Partial<PluginShellSummaryResponse["plugins"][number]> & {
    id: string;
  },
): PluginShellSummaryResponse["plugins"][number] {
  const { id, ...rest } = overrides;
  return {
    id,
    version: "1.0.0",
    name: id,
    provenance: "builtin",
    enabled: true,
    status: "running",
    statusDetail: null,
    hasSettings: false,
    icon: null,
    iconUrl: null,
    logoUrl: null,
    logoDarkUrl: null,
    icons: {},
    update: { tracked: false },
    app: {
      hasApp: true,
      bundle: {
        jsUrl: `/api/v1/plugin-app-assets/${id}/app.js`,
        cssUrl: `/api/v1/plugin-app-assets/${id}/app.css`,
        jsBytes: 1024,
        hash: `${id}-hash`,
        sdkMajor: 1,
        sdkVersion: "1.0.0",
        compatible: true,
        runtimeSlots: [],
        staticChunkUrls: [],
        lazyChunkUrls: [],
        lazyRuntimeSlots: [],
      },
    },
    ...rest,
  };
}

function makeSummary(
  plugins: PluginShellSummaryResponse["plugins"],
): PluginShellSummaryResponse {
  return { version: 1, plugins };
}

describe("app-shell-plugin-preloads", () => {
  it("extracts route-owned plugin IDs for plugin panels and plugin settings", () => {
    expect(getRoutePreloadPluginId("/")).toBeNull();
    expect(getRoutePreloadPluginId("/threads/thr_1")).toBeNull();
    expect(getRoutePreloadPluginId("/plugins/pipeline")).toBeNull();
    expect(getRoutePreloadPluginId("/plugins/pipeline/board")).toBe("pipeline");
    expect(getRoutePreloadPluginId("/plugins/pipeline/board/card/1")).toBe(
      "pipeline",
    );
    expect(getRoutePreloadPluginId("/settings/plugins/bb--git")).toBe(
      "bb--git",
    );
    expect(getRoutePreloadPluginId("/plugins/my%20plugin/panel")).toBe(
      "my plugin",
    );
  });

  it("preloads only thread-list on root shell routes and omits composer and unrelated plugins", () => {
    const summary = makeSummary([
      pluginSummary({
        id: "thread-list",
        app: {
          hasApp: true,
          bundle: {
            jsUrl: "/api/v1/plugin-app-assets/aaaa000011112222/app.js",
            cssUrl: "/api/v1/plugin-app-assets/aaaa000011112222/app.css",
            jsBytes: 86000,
            hash: "aaaa000011112222",
            sdkMajor: 1,
            sdkVersion: "1.0.0",
            compatible: true,
            runtimeSlots: [],
            staticChunkUrls: [
              "/api/v1/plugin-app-assets/aaaa000011112222/chunks/shared.js",
            ],
            lazyChunkUrls: [
              "/api/v1/plugin-app-assets/aaaa000011112222/chunks/lazy.js",
            ],
            lazyRuntimeSlots: [],
          },
        },
      }),
      pluginSummary({ id: "bb--composer" }),
      pluginSummary({ id: "pipeline" }),
    ]);

    const html = renderPriorityPluginPreloadLinks(summary, "/");
    expect(html).toBe(
      '<link rel="preload" as="script" crossorigin fetchpriority="low" href="/api/v1/plugin-app-assets/aaaa000011112222/app.js">' +
        '<link rel="preload" as="script" crossorigin fetchpriority="low" href="/api/v1/plugin-app-assets/aaaa000011112222/chunks/shared.js">',
    );
    expect(html).not.toContain("bb--composer");
    expect(html).not.toContain("pipeline");
    expect(html).not.toContain("lazy.js");
  });

  it("preloads active route plugin before thread-list on plugin routes without duplicates", () => {
    const summary = makeSummary([
      pluginSummary({ id: "thread-list" }),
      pluginSummary({ id: "pipeline" }),
      pluginSummary({ id: "bb--composer" }),
    ]);

    expect(priorityPreloadPluginIdsForPath("/plugins/pipeline/board")).toEqual([
      "pipeline",
      "thread-list",
    ]);
    expect(
      priorityPreloadPluginIdsForPath("/plugins/thread-list/panel"),
    ).toEqual(["thread-list"]);

    expect(
      renderPriorityPluginPreloadLinks(summary, "/plugins/pipeline/board"),
    ).toBe(
      '<link rel="preload" as="script" crossorigin fetchpriority="low" href="/api/v1/plugin-app-assets/pipeline/app.js">' +
        '<link rel="preload" as="script" crossorigin fetchpriority="low" href="/api/v1/plugin-app-assets/thread-list/app.js">',
    );
  });

  it("skips disabled, inactive, incompatible, missing-bundle, and non-relative URLs", () => {
    const summary = makeSummary([
      pluginSummary({ id: "thread-list", enabled: false }),
      pluginSummary({ id: "starting-plugin", status: "starting" }),
      pluginSummary({
        id: "no-bundle",
        app: { hasApp: false, bundle: null },
      }),
      pluginSummary({
        id: "incompatible",
        app: {
          hasApp: true,
          bundle: {
            jsUrl: "/api/v1/plugin-app-assets/incompat/app.js",
            cssUrl: null,
            jsBytes: 100,
            hash: "incompat",
            sdkMajor: 2,
            sdkVersion: "2.0.0",
            compatible: false,
            runtimeSlots: [],
            staticChunkUrls: [],
            lazyChunkUrls: [],
            lazyRuntimeSlots: [],
          },
        },
      }),
      pluginSummary({
        id: "unsafe-url",
        app: {
          hasApp: true,
          bundle: {
            jsUrl: "https://evil.example/app.js",
            cssUrl: null,
            jsBytes: 100,
            hash: "unsafe",
            sdkMajor: 1,
            sdkVersion: "1.0.0",
            compatible: true,
            runtimeSlots: [],
            staticChunkUrls: ["//evil.example/chunk.js"],
            lazyChunkUrls: [],
            lazyRuntimeSlots: [],
          },
        },
      }),
    ]);

    expect(renderPriorityPluginPreloadLinks(summary, "/")).toBe("");
    expect(
      renderPriorityPluginPreloadLinks(summary, "/plugins/starting-plugin/p"),
    ).toBe("");
    expect(
      renderPriorityPluginPreloadLinks(summary, "/plugins/no-bundle/p"),
    ).toBe("");
    expect(
      renderPriorityPluginPreloadLinks(summary, "/plugins/incompatible/p"),
    ).toBe("");
    expect(
      renderPriorityPluginPreloadLinks(summary, "/plugins/unsafe-url/p"),
    ).toBe("");
  });

  it("injects preloads into authenticated shell responses only and rotates ETag", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bb-shell-preloads-"));
    await writeFile(
      join(dir, "index.html"),
      "<!doctype html><html><head><title>bb</title></head><body></body></html>",
    );
    const app = new Hono();
    let authenticated = false;
    let summary = makeSummary([pluginSummary({ id: "thread-list" })]);

    bindAppShellExtraHead(app, (context) =>
      authenticated
        ? renderPriorityPluginPreloadLinks(summary, context.req.path)
        : "",
    );
    registerStaticAppRoutes(app, dir, () => '<meta name="bb" content="1">');

    const unauthRes = await app.request("/");
    expect(await unauthRes.text()).not.toContain('rel="preload"');

    authenticated = true;
    const authRes = await app.request("/");
    const authHtml = await authRes.text();
    const firstEtag = authRes.headers.get("etag") ?? "";
    expect(authHtml).toContain(
      '<link rel="preload" as="script" crossorigin fetchpriority="low" href="/api/v1/plugin-app-assets/thread-list/app.js">',
    );

    summary = makeSummary([
      pluginSummary({
        id: "thread-list",
        app: {
          hasApp: true,
          bundle: {
            jsUrl: "/api/v1/plugin-app-assets/thread-list-v2/app.js",
            cssUrl: null,
            jsBytes: 1024,
            hash: "thread-list-v2",
            sdkMajor: 1,
            sdkVersion: "1.0.0",
            compatible: true,
            runtimeSlots: [],
            staticChunkUrls: [],
            lazyChunkUrls: [],
            lazyRuntimeSlots: [],
          },
        },
      }),
    ]);

    const updatedRes = await app.request("/", {
      headers: { "if-none-match": firstEtag },
    });
    expect(updatedRes.status).toBe(200);
    expect(updatedRes.headers.get("etag")).not.toBe(firstEtag);
    expect(await updatedRes.text()).toContain("thread-list-v2/app.js");
  });
});
