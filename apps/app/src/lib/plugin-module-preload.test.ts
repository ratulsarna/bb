// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { prefetchPluginModule } from "./plugin-module-preload";

afterEach(() => {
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

  it("adds a modulepreload link when no preload exists yet", () => {
    prefetchPluginModule("/api/v1/plugin-app-assets/fresh1/app.js");

    const links = document.head.querySelectorAll(
      'link[rel="modulepreload"][href="/api/v1/plugin-app-assets/fresh1/app.js"]',
    );
    expect(links).toHaveLength(1);
  });
});
