// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_SHELL_SUMMARY_VERSION } from "@bb/server-contract";
import { appQueryClient } from "./app-query-client";
import { pluginShellSummaryQueryKey } from "@/hooks/queries/query-keys";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import {
  bootPrioritySidebarPlugins,
  canSatisfyBootRuntimeSlots,
  hydrateBootPluginSdkApp,
  installBootPluginRuntime,
  resetBootPluginRuntimeStateForTest,
} from "./plugin-frontend-boot";
import {
  HOST_LOADED_RUNTIME_SLOTS,
  hasLazyRuntimeGroup,
} from "./plugin-runtime-groups";
import {
  isSlowBootNetwork,
  preloadPluginFrontend,
  resetPluginFrontendLazyStateForTest,
  shouldEagerlyLoadFullPluginFrontend,
  waitForPluginFrontendBootReady,
} from "./plugin-frontend-lazy";
import {
  getPluginSlotSnapshot,
  resetPluginSlotStoreForTest,
} from "./plugin-slots";
import { resetPluginFrontendBootStateForTest } from "./plugin-frontend-boot-state";

type GlobalRuntimeHost = typeof globalThis & {
  __bbPluginRuntime?: Record<string, unknown>;
};

afterEach(() => {
  cleanup();
  delete (globalThis as GlobalRuntimeHost).__bbPluginRuntime;
  resetBootPluginRuntimeStateForTest();
  resetPluginFrontendLazyStateForTest();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  appQueryClient.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("plugin-frontend-boot runtime", () => {
  it("installs lightweight boot slots without heavy non-boot vendor packages", () => {
    const requestFull = vi.fn(async () => {});
    const runtime = installBootPluginRuntime(requestFull);

    expect(runtime.__bbBootOnly).toBe(true);
    expect(runtime.react).toBeDefined();
    expect(runtime.jsxRuntime).toBeDefined();
    expect(runtime.clsx).toBeDefined();
    expect(runtime.tailwindMerge).toBeDefined();
    expect(runtime.radixContextMenu).toBeDefined();
    expect(runtime.radixDropdownMenu).toBeDefined();
    expect(runtime.radixPopover).toBeDefined();
    expect(runtime.radixTooltip).toBeDefined();
    expect(runtime.sharedUiIcon).toBeDefined();
    expect(typeof (runtime.sonner as { toast?: unknown }).toast).toBe(
      "function",
    );
    expect(runtime.vaul).toBeUndefined();
    expect(runtime.radixSelect).toBeUndefined();
    expect(runtime.radixAlertDialog).toBeUndefined();
    expect(runtime.radixMenubar).toBeUndefined();
    expect(runtime.radixNavigationMenu).toBeUndefined();
    expect(requestFull).not.toHaveBeenCalled();
  });

  it("exposes heavy vendor UI slots as lazy host-loaded runtime groups", () => {
    for (const slot of [
      "vaul",
      "radixAlertDialog",
      "radixDialog",
      "radixHoverCard",
      "radixMenubar",
      "radixNavigationMenu",
      "radixSelect",
      "voiceInputTextarea",
    ] as const) {
      expect(HOST_LOADED_RUNTIME_SLOTS).toContain(slot);
      expect(hasLazyRuntimeGroup(slot)).toBe(true);
    }
    expect(
      canSatisfyBootRuntimeSlots([
        "clsx",
        "jsxRuntime",
        "pluginSdkApp",
        "react",
        "sonner",
        "tailwindMerge",
      ]),
    ).toBe(true);
    expect(
      canSatisfyBootRuntimeSlots([
        "classVarianceAuthority",
        "clsx",
        "jsxRuntime",
        "pluginSdkApp",
        "radixContextMenu",
        "radixDialog",
        "radixDropdownMenu",
        "radixTooltip",
        "react",
        "reactDom",
        "sharedUiIcon",
        "sonner",
        "tailwindMerge",
      ]),
    ).toBe(true);
    expect(canSatisfyBootRuntimeSlots(["unknownRuntimeSlot"])).toBe(false);
  });

  it("destructuring non-boot SDK members does not trigger full runtime until rendered and hydrates seamlessly", () => {
    const requestFull = vi.fn(async () => {});
    const runtime = installBootPluginRuntime(requestFull);
    const sdk = runtime.pluginSdkApp as Record<string, unknown>;

    const {
      definePluginApp,
      Markdown,
      experimental_ThreadActionsContextMenu: ContextMenu,
      experimental_ThreadActionsMenu: ActionsMenu,
    } = sdk as {
      definePluginApp: unknown;
      Markdown: React.ComponentType<{ children?: React.ReactNode }>;
      experimental_ThreadActionsContextMenu: React.ComponentType<{
        children?: React.ReactNode;
      }>;
      experimental_ThreadActionsMenu: React.ComponentType<{
        trigger?: React.ReactNode;
      }>;
    };

    expect(typeof definePluginApp).toBe("function");
    expect("default" in sdk).toBe(false);
    expect(requestFull).not.toHaveBeenCalled();

    render(
      <div>
        <ContextMenu>
          <span data-testid="row-child">Row content</span>
        </ContextMenu>
        <ActionsMenu trigger={<button type="button">Menu</button>} />
        <Markdown>Hello</Markdown>
      </div>,
    );

    expect(screen.getByTestId("row-child").textContent).toBe("Row content");
    expect(screen.getByRole("button", { name: "Menu" })).toBeTruthy();
    expect(requestFull).toHaveBeenCalledTimes(1);

    act(() => {
      hydrateBootPluginSdkApp({
        Markdown: ({ children }: { children?: React.ReactNode }) => (
          <div data-testid="hydrated-markdown">{children}</div>
        ),
        experimental_ThreadActionsContextMenu: ({
          children,
        }: {
          children?: React.ReactNode;
        }) => <div data-testid="hydrated-context">{children}</div>,
        experimental_ThreadActionsMenu: ({
          trigger,
        }: {
          trigger?: React.ReactNode;
        }) => <div data-testid="hydrated-menu">{trigger}</div>,
      });
    });

    expect(screen.getByTestId("hydrated-markdown").textContent).toBe("Hello");
    expect(screen.getByTestId("hydrated-context").textContent).toBe(
      "Row content",
    );
    expect(screen.getByTestId("hydrated-menu")).toBeTruthy();
  });

  it("boots sidebar priority plugins and publishes their slots without importing full plugin-frontend", async () => {
    const ThreadListComp = () => <div data-testid="boot-thread-list" />;
    const NavRailComp = () => <div data-testid="boot-nav-rail" />;
    const plugins = [
      makePluginShellSummary({
        id: "thread-list",
        enabled: true,
        status: "running",
        app: {
          bundle: {
            jsUrl: "/plugins/thread-list/app.js",
            cssUrl: null,
            jsBytes: 1_000,
            hash: "tl-hash-1",
            sdkMajor: 0,
            sdkVersion: "0.6.0",
            compatible: true,
            runtimeSlots: [
              "clsx",
              "jsxRuntime",
              "pluginSdkApp",
              "react",
              "sonner",
              "tailwindMerge",
            ],
            staticChunkUrls: [],
            lazyChunkUrls: [],
            lazyRuntimeSlots: [],
          },
        },
      }),
      makePluginShellSummary({
        id: "navigation",
        enabled: true,
        status: "running",
        app: {
          bundle: {
            jsUrl: "/plugins/navigation/app.js",
            cssUrl: null,
            jsBytes: 800,
            hash: "nav-hash-1",
            sdkMajor: 0,
            sdkVersion: "0.6.0",
            compatible: true,
            runtimeSlots: [
              "classVarianceAuthority",
              "clsx",
              "jsxRuntime",
              "pluginSdkApp",
              "radixContextMenu",
              "radixDropdownMenu",
              "radixTooltip",
              "react",
              "sharedUiIcon",
              "tailwindMerge",
            ],
            staticChunkUrls: [],
            lazyChunkUrls: [],
            lazyRuntimeSlots: [],
          },
        },
      }),
      makePluginShellSummary({
        id: "bb--composer",
        enabled: true,
        status: "running",
        app: {
          bundle: {
            jsUrl: "/plugins/composer/app.js",
            cssUrl: null,
            jsBytes: 2_000,
            hash: "comp-hash-1",
            sdkMajor: 0,
            sdkVersion: "0.6.0",
            compatible: true,
            runtimeSlots: ["vaul", "react"],
            staticChunkUrls: [],
            lazyChunkUrls: [],
            lazyRuntimeSlots: [],
          },
        },
      }),
    ];
    appQueryClient.setQueryData(pluginShellSummaryQueryKey(), plugins);

    const importedUrls: string[] = [];
    const onPrimarySidebarModuleImported = vi.fn();
    const result = await bootPrioritySidebarPlugins({
      onPrimarySidebarModuleImported,
      importModule: async (url) => {
        importedUrls.push(url);
        const definePluginApp = (
          (globalThis as GlobalRuntimeHost).__bbPluginRuntime?.pluginSdkApp as {
            definePluginApp: (setup: (app: unknown) => void) => unknown;
          }
        ).definePluginApp;
        if (url === "/plugins/thread-list/app.js") {
          return {
            default: definePluginApp((app) => {
              (
                app as {
                  slots: {
                    experimental_threadList: (
                      reg: Record<string, unknown>,
                    ) => void;
                  };
                }
              ).slots.experimental_threadList({
                id: "default",
                title: "Threads",
                component: ThreadListComp,
              });
            }),
          };
        }
        if (url === "/plugins/navigation/app.js") {
          return {
            default: definePluginApp((app) => {
              (
                app as {
                  slots: {
                    experimental_sidebarNavigation: (
                      reg: Record<string, unknown>,
                    ) => void;
                  };
                }
              ).slots.experimental_sidebarNavigation({
                id: "rail",
                title: "Rail",
                placement: "rail",
                component: NavRailComp,
              });
            }),
          };
        }
        throw new Error(`unexpected import ${url}`);
      },
    });

    expect(result.fetchFailed).toBe(false);
    expect(onPrimarySidebarModuleImported).toHaveBeenCalledTimes(1);
    expect(result.adopted.map((entry) => entry.pluginId).sort()).toEqual([
      "navigation",
      "thread-list",
    ]);
    expect(importedUrls.sort()).toEqual([
      "/plugins/navigation/app.js",
      "/plugins/thread-list/app.js",
    ]);
    const snapshot = getPluginSlotSnapshot();
    expect(snapshot.threadLists).toHaveLength(1);
    expect(snapshot.threadLists[0]?.generation).toBe(1);
    expect(snapshot.experimentalSidebarNavigations).toHaveLength(1);
    expect(snapshot.experimentalSidebarNavigations[0]?.generation).toBe(1);
  });

  it("routes /plugins/*, /settings*, and /tools/* directly to eager full plugin runtime", () => {
    expect(shouldEagerlyLoadFullPluginFrontend("/")).toBe(false);
    expect(shouldEagerlyLoadFullPluginFrontend("/threads/thr_1")).toBe(false);
    expect(shouldEagerlyLoadFullPluginFrontend("/plugins/automations")).toBe(
      true,
    );
    expect(shouldEagerlyLoadFullPluginFrontend("/plugins/tasks/board")).toBe(
      true,
    );
    expect(shouldEagerlyLoadFullPluginFrontend("/settings")).toBe(true);
    expect(shouldEagerlyLoadFullPluginFrontend("/settings/general")).toBe(true);
    expect(
      shouldEagerlyLoadFullPluginFrontend("/settings/plugins/automations"),
    ).toBe(true);
    expect(shouldEagerlyLoadFullPluginFrontend("/tools/plugins")).toBe(true);
  });

  it("detects slow boot scripts via requestStart-to-responseEnd while ignoring localhost queue jitter and cached scripts", () => {
    const spy = vi.spyOn(performance, "getEntriesByType");
    spy.mockReturnValue([
      {
        initiatorType: "script",
        name: "http://127.0.0.1/assets/boot-vendor.js",
        fetchStart: 10,
        requestStart: 280,
        responseEnd: 320,
        transferSize: 160_000,
        decodedBodySize: 600_000,
      } as PerformanceResourceTiming,
    ]);
    expect(isSlowBootNetwork()).toBe(false);

    resetPluginFrontendLazyStateForTest();
    spy.mockReturnValue([
      {
        initiatorType: "script",
        name: "http://127.0.0.1/assets/boot-vendor.js",
        fetchStart: 10,
        requestStart: 20,
        responseEnd: 900,
        transferSize: 0,
        decodedBodySize: 600_000,
      } as PerformanceResourceTiming,
    ]);
    expect(isSlowBootNetwork()).toBe(false);

    resetPluginFrontendLazyStateForTest();
    spy.mockReturnValue([
      {
        initiatorType: "script",
        name: "http://127.0.0.1/assets/boot-vendor.js",
        fetchStart: 170,
        requestStart: 200,
        responseEnd: 2_600,
        transferSize: 160_000,
        decodedBodySize: 600_000,
      } as PerformanceResourceTiming,
    ]);
    expect(isSlowBootNetwork()).toBe(true);
  });

  it("waitForPluginFrontendBootReady resolves immediately outside active boot and releases immediately on /plugins/*", async () => {
    await expect(waitForPluginFrontendBootReady()).resolves.toBeUndefined();

    window.history.replaceState(null, "", "/plugins/automations");
    preloadPluginFrontend();
    await expect(waitForPluginFrontendBootReady()).resolves.toBeUndefined();
  });

  it("upgrades boot-only runtime to full runtime cleanly while preserving lazy slots and adopted plugins", async () => {
    const bootRuntime = installBootPluginRuntime();
    bootRuntime.zod = { version: "test-zod" };

    const pluginFrontend = await import("./plugin-frontend");
    const fullRuntime = pluginFrontend.installPluginRuntime();

    expect(
      (fullRuntime as unknown as { __bbBootOnly?: boolean }).__bbBootOnly,
    ).toBeUndefined();
    expect(fullRuntime.vaul).toBeDefined();
    expect(fullRuntime.radixSelect).toBeDefined();
    expect(fullRuntime.zod).toEqual({ version: "test-zod" });

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            version: PLUGIN_SHELL_SUMMARY_VERSION,
            plugins: [],
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    pluginFrontend.adoptPrebootedPluginFrontends([
      {
        pluginId: "thread-list",
        hash: "tl-adopted",
        module: { default: {} },
      },
    ]);
    const diag = pluginFrontend
      .getPluginFrontendDiagnostics()
      .get("thread-list");
    expect(diag?.status).toBe("active");
    if (diag?.status === "active") {
      expect(diag.active.hash).toBe("tl-adopted");
      expect(diag.active.generation).toBe(1);
    }
  });
});
