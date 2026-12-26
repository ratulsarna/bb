// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "./plugin-frontend-boot-state";
import {
  expectedSurfaceProviderIds,
  frontendPriorityPluginIds,
  useRememberSurfaceProvider,
  type PluginSurface,
} from "./plugin-surface-providers";

function renderProvider(surface: PluginSurface, pluginId: string | null) {
  return renderHook(
    ({ pluginId }) => useRememberSurfaceProvider(surface, pluginId),
    { initialProps: { pluginId } },
  );
}

afterEach(() => {
  cleanup();
  resetPluginFrontendBootStateForTest();
  window.localStorage.clear();
});

describe("expectedSurfaceProviderIds", () => {
  it("lists each remembered provider once in place of the default", () => {
    renderProvider("composer", "lists");
    renderProvider("thread-list", "lists");
    renderProvider("sidebar-navigation", "lists");

    expect(expectedSurfaceProviderIds()).toEqual(["lists"]);
  });

  it("keeps the provider while plugins are still loading, and expects none once boot completes without one", () => {
    renderProvider("thread-list", "my-thread-list").unmount();
    markPluginFrontendBootStarted();

    renderProvider("thread-list", null);
    expect(expectedSurfaceProviderIds()).toEqual([
      "bb--composer",
      "my-thread-list",
      "navigation",
    ]);

    act(() => markPluginFrontendsSettled());
    expect(expectedSurfaceProviderIds()).toEqual([
      "bb--composer",
      "navigation",
    ]);
  });

  it("includes bb--composer in boot priority on composer routes and defers it on plugin panel and settings routes", () => {
    expect(frontendPriorityPluginIds("/")).toContain("bb--composer");
    expect(frontendPriorityPluginIds("/threads/thr_123")).toContain(
      "bb--composer",
    );
    expect(
      frontendPriorityPluginIds("/projects/proj_1/threads/thr_123"),
    ).toContain("bb--composer");

    expect(frontendPriorityPluginIds("/plugins/pipeline/board")).toEqual([
      "pipeline",
      "thread-list",
      "navigation",
    ]);
    expect(
      frontendPriorityPluginIds("/plugins/pipeline/board/settings"),
    ).toEqual(["pipeline", "thread-list", "navigation"]);
    expect(frontendPriorityPluginIds("/settings")).toEqual([
      "thread-list",
      "navigation",
    ]);
    expect(frontendPriorityPluginIds("/settings/plugins/memory")).toEqual([
      "memory",
      "thread-list",
      "navigation",
    ]);
    expect(frontendPriorityPluginIds("/settings/plugins/bb--composer")).toEqual(
      ["bb--composer", "thread-list", "navigation"],
    );
  });
});
