// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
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
  resetThreadListPreferencesPrefetchForTest();
});

describe("prefetchThreadListPreferencesFromAppShell", () => {
  it("prefetches listPreferences once when thread-list is active in the shell summary", async () => {
    setShellPlugins([
      {
        id: "thread-list",
        enabled: true,
        status: "running",
        app: { hasApp: true, bundle: { compatible: true } },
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
        app: { hasApp: true, bundle: { compatible: true } },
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
        app: { hasApp: true, bundle: { compatible: true } },
      },
    ]);
    expect(prefetchThreadListPreferencesFromAppShell(document, fetchMock)).toBe(
      false,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
