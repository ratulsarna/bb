// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { earlyAdopterExperiments } from "@bb/domain";
import { APP_SHELL_ACCESS_ELEMENT_ID } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import {
  APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID,
  EARLY_SIDEBAR_BOOTSTRAP_GLOBAL,
  buildEarlySidebarBootstrapUrl,
  consumeEarlySidebarBootstrap,
  createEarlySidebarBootstrapFetch,
  getSidebarPaginationShellHint,
  normalizeSidebarBootstrapUrl,
  resetEarlySidebarBootstrapForTest,
  shouldPreloadSidebarBootstrapPath,
  startEarlySidebarBootstrapPreload,
  useSidebarBootstrapSystemConfig,
} from "./early-sidebar-bootstrap";

const INDEX_HTML_PATH = resolve(process.cwd(), "index.html");
const INDEX_HTML = readFileSync(INDEX_HTML_PATH, "utf8");

function extractEarlyPreloadInlineScript(): string {
  const matches = [...INDEX_HTML.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
  const script = matches
    .map((match) => match[1] ?? "")
    .find((body) => body.includes(EARLY_SIDEBAR_BOOTSTRAP_GLOBAL));
  if (script === undefined) {
    throw new Error(
      "Missing early sidebar bootstrap inline script in index.html",
    );
  }
  return script;
}

function appendJsonScript(id: string, value: unknown): void {
  const script = document.createElement("script");
  script.type = "application/json";
  script.id = id;
  script.textContent = JSON.stringify(value);
  document.head.appendChild(script);
}

function clearShellScripts(): void {
  document.getElementById(APP_SHELL_ACCESS_ELEMENT_ID)?.remove();
  document.getElementById("bb-boot-config")?.remove();
  document
    .getElementById(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID)
    ?.remove();
}

afterEach(() => {
  cleanup();
  clearShellScripts();
  resetEarlySidebarBootstrapForTest();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("early-sidebar-bootstrap", () => {
  it("consumes an exact URL match once with zero double fetch", async () => {
    const preloadedResponse = new Response(JSON.stringify({ ok: true }), {
      status: 200,
    });
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    appendJsonScript(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID, {
      sidebarPagination: false,
      childrenSummary: false,
    });
    const earlyFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(preloadedResponse);
    const fallbackFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ fallback: true }), { status: 200 }),
      );

    const entry = startEarlySidebarBootstrapPreload({
      pathname: "/",
      fetchImpl: earlyFetch,
    });
    expect(entry?.url).toBe("/api/v1/sidebar-bootstrap");
    expect(earlyFetch).toHaveBeenCalledTimes(1);
    expect(earlyFetch).toHaveBeenCalledWith(
      "/api/v1/sidebar-bootstrap",
      expect.objectContaining({
        cache: "no-cache",
        priority: "low",
        headers: { "x-bb-app-surface": "web" },
      }),
    );

    const wrappedFetch = createEarlySidebarBootstrapFetch(fallbackFetch);

    const unrelated = await wrappedFetch(
      "http://localhost/api/v1/system/config",
    );
    expect(unrelated.ok).toBe(true);
    expect(fallbackFetch).toHaveBeenCalledTimes(1);

    const first = await wrappedFetch(
      "http://localhost/api/v1/sidebar-bootstrap",
    );
    expect(first).toBe(preloadedResponse);
    expect(fallbackFetch).toHaveBeenCalledTimes(1);

    const second = await wrappedFetch(
      "http://localhost/api/v1/sidebar-bootstrap",
    );
    expect(second).not.toBe(preloadedResponse);
    expect(fallbackFetch).toHaveBeenCalledTimes(2);
  });

  it("matches equivalent query parameter orders including children=summary", async () => {
    const preloadedResponse = new Response(JSON.stringify({ ok: true }), {
      status: 200,
    });
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    appendJsonScript(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID, {
      sidebarPagination: true,
      childrenSummary: true,
    });
    vi.stubGlobal("bbDesktop", { setAttentionThreads: vi.fn() });
    const earlyFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(preloadedResponse);
    const fallbackFetch = vi.fn<typeof fetch>();

    const entry = startEarlySidebarBootstrapPreload({
      pathname: "/threads/thr_123",
      fetchImpl: earlyFetch,
    });
    expect(entry?.url).toBe(
      "/api/v1/sidebar-bootstrap?children=summary&view=compact&attention=ids",
    );
    expect(earlyFetch).toHaveBeenCalledWith(
      "/api/v1/sidebar-bootstrap?children=summary&view=compact&attention=ids",
      expect.objectContaining({
        headers: { "x-bb-app-surface": "desktop" },
      }),
    );

    const wrappedFetch = createEarlySidebarBootstrapFetch(fallbackFetch);
    const response = await wrappedFetch(
      "http://localhost/api/v1/sidebar-bootstrap?attention=ids&view=compact&children=summary",
    );
    expect(response).toBe(preloadedResponse);
    expect(fallbackFetch).not.toHaveBeenCalled();
  });

  it("falls back cleanly when the requested URL differs from the preloaded URL", async () => {
    const preloadedResponse = new Response("stale", { status: 200 });
    const liveResponse = new Response("live", { status: 200 });
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    appendJsonScript(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID, {
      sidebarPagination: false,
      childrenSummary: true,
    });
    const earlyFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(preloadedResponse);
    const fallbackFetch = vi.fn<typeof fetch>().mockResolvedValue(liveResponse);

    startEarlySidebarBootstrapPreload({
      pathname: "/",
      fetchImpl: earlyFetch,
    });

    const wrappedFetch = createEarlySidebarBootstrapFetch(fallbackFetch);
    const response = await wrappedFetch(
      "http://localhost/api/v1/sidebar-bootstrap?children=summary&includeThreadIds=thr_1",
    );
    expect(response).toBe(liveResponse);
    expect(fallbackFetch).toHaveBeenCalledTimes(1);
    expect(
      consumeEarlySidebarBootstrap(
        "/api/v1/sidebar-bootstrap?children=summary",
      ),
    ).toBeNull();
  });

  it("skips preload when signed out or when shell access state is absent", () => {
    const earlyFetch = vi.fn<typeof fetch>();

    expect(
      startEarlySidebarBootstrapPreload({
        pathname: "/",
        fetchImpl: earlyFetch,
      }),
    ).toBeNull();
    expect(earlyFetch).not.toHaveBeenCalled();

    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: false });
    expect(
      startEarlySidebarBootstrapPreload({
        pathname: "/",
        fetchImpl: earlyFetch,
      }),
    ).toBeNull();
    expect(earlyFetch).not.toHaveBeenCalled();
  });

  it("skips /settings, /plugins/*, and /tools/* routes while allowing workspace routes", () => {
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    const earlyFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}"));

    for (const skippedPath of [
      "/settings",
      "/settings/appearance",
      "/plugins",
      "/plugins/automations",
      "/plugins/automations/automations",
      "/tools",
      "/tools/automations",
      "/extensions/plugins",
      "/projects/proj_1/settings",
      "/projects/proj_1/archived",
      "/pair",
    ]) {
      expect(shouldPreloadSidebarBootstrapPath(skippedPath)).toBe(false);
      expect(
        startEarlySidebarBootstrapPreload({
          pathname: skippedPath,
          fetchImpl: earlyFetch,
        }),
      ).toBeNull();
    }
    expect(earlyFetch).not.toHaveBeenCalled();

    for (const allowedPath of [
      "/",
      "/threads/thr_abc",
      "/projects/proj_1",
      "/projects/proj_1/threads/thr_abc",
    ]) {
      expect(shouldPreloadSidebarBootstrapPath(allowedPath)).toBe(true);
    }
  });

  it("recovers via fallback fetch when the preloaded promise rejects", async () => {
    const recoveredResponse = new Response(
      JSON.stringify({ recovered: true }),
      {
        status: 200,
      },
    );
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    const earlyFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("network reset"));
    const fallbackFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(recoveredResponse);

    startEarlySidebarBootstrapPreload({
      pathname: "/",
      fetchImpl: earlyFetch,
    });

    const wrappedFetch = createEarlySidebarBootstrapFetch(fallbackFetch);
    const response = await wrappedFetch(
      "http://localhost/api/v1/sidebar-bootstrap",
    );
    expect(response).toBe(recoveredResponse);
    expect(fallbackFetch).toHaveBeenCalledTimes(1);
  });

  it("respects AbortSignal without falling back when aborted in flight", async () => {
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    const earlyFetch = vi
      .fn<typeof fetch>()
      .mockReturnValue(new Promise<Response>(() => {}));
    const fallbackFetch = vi.fn<typeof fetch>();

    startEarlySidebarBootstrapPreload({
      pathname: "/",
      fetchImpl: earlyFetch,
    });

    const controller = new AbortController();
    const wrappedFetch = createEarlySidebarBootstrapFetch(fallbackFetch);
    const pending = wrappedFetch("http://localhost/api/v1/sidebar-bootstrap", {
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toThrow();
    expect(fallbackFetch).not.toHaveBeenCalled();
  });

  it("runs the index.html inline script cleanly across auth, routes, and surfaces", async () => {
    const inlineScript = extractEarlyPreloadInlineScript();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    window.history.replaceState(null, "", "/plugins/automations");
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    new Function(inlineScript)();
    expect(fetchMock).not.toHaveBeenCalled();

    clearShellScripts();
    window.history.replaceState(null, "", "/");
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: false });
    new Function(inlineScript)();
    expect(fetchMock).not.toHaveBeenCalled();

    clearShellScripts();
    vi.stubGlobal("__BB_MOBILE_BRIDGE__", { native: { post: vi.fn() } });
    appendJsonScript(APP_SHELL_ACCESS_ELEMENT_ID, { authenticated: true });
    appendJsonScript("bb-boot-config", {
      experiments: { sidebarPagination: true },
    });
    appendJsonScript(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID, {
      sidebarPagination: false,
      childrenSummary: true,
    });
    new Function(inlineScript)();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/sidebar-bootstrap?children=summary&view=compact",
      expect.objectContaining({
        cache: "no-cache",
        priority: "low",
        headers: { "x-bb-app-surface": "mobile" },
      }),
    );
    expect(
      consumeEarlySidebarBootstrap(
        "http://localhost/api/v1/sidebar-bootstrap?view=compact&children=summary",
      ),
    ).not.toBeNull();
  });

  it("cancels a pending entry-script observer if sidebar-bootstrap is consumed first", async () => {
    const cancel = vi.fn();
    const liveResponse = new Response(JSON.stringify({ live: true }), {
      status: 200,
    });
    const fallbackFetch = vi.fn<typeof fetch>().mockResolvedValue(liveResponse);
    (window as unknown as Record<string, unknown>)[
      EARLY_SIDEBAR_BOOTSTRAP_GLOBAL
    ] = {
      url: "/api/v1/sidebar-bootstrap",
      cancel,
    };

    const wrappedFetch = createEarlySidebarBootstrapFetch(fallbackFetch);
    const response = await wrappedFetch(
      "http://localhost/api/v1/sidebar-bootstrap",
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(response).toBe(liveResponse);
    expect(fallbackFetch).toHaveBeenCalledTimes(1);
  });

  it("unblocks useSidebarBootstrapSystemConfig with the shell hint until live config arrives", async () => {
    appendJsonScript(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID, {
      sidebarPagination: true,
      childrenSummary: false,
    });
    vi.spyOn(sdk.system, "config").mockReturnValue(new Promise(() => {}));
    const { queryClient, wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(() => useSidebarBootstrapSystemConfig(), {
      wrapper,
    });
    expect(result.current.isPending).toBe(false);
    expect(result.current.data?.experiments.sidebarPagination).toBe(true);
    expect(
      document.getElementById(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID),
    ).toBeNull();
    expect(getSidebarPaginationShellHint()).toBe(true);

    act(() => {
      queryClient.setQueryData(
        systemConfigQueryKey(),
        makeSystemConfig({
          experiments: {
            ...earlyAdopterExperiments,
            sidebarPagination: false,
          },
        }),
      );
    });
    await waitFor(() =>
      expect(result.current.data?.experiments.sidebarPagination).toBe(false),
    );
  });

  it("normalizes and builds sidebar bootstrap URLs consistently", () => {
    expect(buildEarlySidebarBootstrapUrl({ sidebarPagination: false })).toBe(
      "/api/v1/sidebar-bootstrap",
    );
    expect(
      normalizeSidebarBootstrapUrl(
        "http://localhost:3000/api/v1/sidebar-bootstrap?view=compact&children=summary",
      ),
    ).toBe("/api/v1/sidebar-bootstrap?children=summary&view=compact");
    expect(
      normalizeSidebarBootstrapUrl("http://localhost:3000/api/v1/projects"),
    ).toBeNull();
  });
});
