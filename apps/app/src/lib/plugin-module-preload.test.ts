// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  prefetchPluginModule,
  resetPluginModulePreloadForTest,
} from "./plugin-module-preload";

afterEach(() => {
  resetPluginModulePreloadForTest();
  window.history.replaceState(null, "", "/");
  for (const link of document.head.querySelectorAll("link")) {
    link.remove();
  }
});

describe("prefetchPluginModule", () => {
  it("skips creating a duplicate link when a script preload already exists in head", () => {
    const existing = document.createElement("link");
    existing.rel = "preload";
    existing.as = "script";
    existing.href = "/api/v1/plugin-app-assets/dedupe1/app.js";
    document.head.appendChild(existing);

    prefetchPluginModule("/api/v1/plugin-app-assets/dedupe1/app.js");

    expect(
      document.head.querySelectorAll(
        'link[href="/api/v1/plugin-app-assets/dedupe1/app.js"]',
      ),
    ).toHaveLength(1);
  });

  it("adds a modulepreload link on non-plugin routes when no preload exists yet", () => {
    prefetchPluginModule("/api/v1/plugin-app-assets/fresh1/app.js");

    const links = document.head.querySelectorAll(
      'link[rel="modulepreload"][href="/api/v1/plugin-app-assets/fresh1/app.js"]',
    );
    expect(links).toHaveLength(1);
  });

  it("uses network-only script preload instead of modulepreload on plugin and settings routes", () => {
    window.history.replaceState(null, "", "/plugins/pipeline/board");
    prefetchPluginModule("/api/v1/plugin-app-assets/tl1/app.js");

    const pluginRouteLink = document.head.querySelector(
      'link[href="/api/v1/plugin-app-assets/tl1/app.js"]',
    );
    expect(pluginRouteLink?.getAttribute("rel")).toBe("preload");
    expect(pluginRouteLink?.getAttribute("as")).toBe("script");
    expect(pluginRouteLink?.getAttribute("crossorigin")).toBe("anonymous");

    window.history.replaceState(null, "", "/settings/plugins/pipeline");
    prefetchPluginModule("/api/v1/plugin-app-assets/tl2/app.js");

    const settingsRouteLink = document.head.querySelector(
      'link[href="/api/v1/plugin-app-assets/tl2/app.js"]',
    );
    expect(settingsRouteLink?.getAttribute("rel")).toBe("preload");
    expect(settingsRouteLink?.getAttribute("as")).toBe("script");
    expect(settingsRouteLink?.getAttribute("crossorigin")).toBe("anonymous");
  });
});
