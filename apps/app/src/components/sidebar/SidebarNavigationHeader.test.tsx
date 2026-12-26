// @vitest-environment jsdom

import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalSidebarHeaderProps } from "@get-bb/plugin-sdk";
import { SidebarProvider } from "@/components/ui/sidebar";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import type { ExperimentalSidebarNavigationSlot } from "@/lib/plugin-slots";
import {
  getNotifications,
  resetNotificationStore,
} from "@/lib/notifications/notification-store";
import { SidebarNavigationHeader } from "./SidebarNavigationHeader";

function HeaderFixture({ width, controlSize }: ExperimentalSidebarHeaderProps) {
  const [crash, setCrash] = useState(false);
  if (crash) throw new Error("header fixture crash");
  return (
    <div data-testid="header-fixture">
      <output data-testid="header-size">
        {width}/{controlSize}
      </output>
      <button type="button" onClick={() => setCrash(true)}>
        Crash header
      </button>
    </div>
  );
}

function navigationSlot(
  headerComponent?: ExperimentalSidebarNavigationSlot["headerComponent"],
): ExperimentalSidebarNavigationSlot {
  return {
    id: "icons",
    title: "Garden icons",
    placement: "list",
    component: () => null,
    ...(headerComponent ? { headerComponent } : {}),
    pluginId: "garden",
    generation: 1,
  };
}

function BundledHeaderFixture() {
  return <div data-testid="bundled-header-fixture" />;
}

const BUNDLED_RAIL: ExperimentalSidebarNavigationSlot = {
  id: "rail",
  title: "Rail",
  placement: "rail",
  component: () => null,
  headerComponent: BundledHeaderFixture,
  pluginId: "navigation",
  generation: 1,
};

function renderHeader(
  slot: ExperimentalSidebarNavigationSlot,
  fallback: ExperimentalSidebarNavigationSlot | null = null,
) {
  return render(
    <Provider store={createStore()}>
      <MemoryRouter>
        <SidebarProvider>
          <SidebarNavigationHeader
            resolved={{ kind: "plugin", slot, fallback }}
          />
        </SidebarProvider>
      </MemoryRouter>
    </Provider>,
  );
}

const resizeCallbacks: ResizeObserverCallback[] = [];

afterEach(() => {
  resizeCallbacks.length = 0;
  vi.unstubAllGlobals();
  cleanup();
  resetAllCrashedPluginSlotsForTest();
  resetNotificationStore();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("SidebarNavigationHeader", () => {
  it("drops a crashing provider and reports it once", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderHeader(navigationSlot(HeaderFixture));

    fireEvent.click(screen.getByRole("button", { name: "Crash header" }));

    expect(screen.queryByTestId("header-fixture")).toBeNull();
    expect(getNotifications()).toEqual([
      expect.objectContaining({
        title: "Sidebar header plugin crashed",
        description: "Garden icons (garden) stopped working.",
      }),
    ]);
  });

  it("draws the bundled header for the same placement when a provider crashes", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderHeader(navigationSlot(HeaderFixture), BUNDLED_RAIL);

    fireEvent.click(screen.getByRole("button", { name: "Crash header" }));

    expect(screen.getByTestId("bundled-header-fixture")).toBeDefined();
    expect(getNotifications()).toEqual([
      expect.objectContaining({
        description:
          "Garden icons (garden) stopped working, so bb drew the Rail header instead.",
      }),
    ]);
  });

  it("defers width measurement to ResizeObserver without synchronous forced layout on mount", () => {
    const observers: {
      callback: ResizeObserverCallback;
      instance: ResizeObserver;
      targets: Set<Element>;
    }[] = [];
    class StubResizeObserver {
      private readonly targets = new Set<Element>();
      constructor(callback: ResizeObserverCallback) {
        observers.push({
          callback,
          instance: this as unknown as ResizeObserver,
          targets: this.targets,
        });
      }
      observe(target: Element) {
        this.targets.add(target);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
    }
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    const clientWidthSpy = vi
      .spyOn(Element.prototype, "clientWidth", "get")
      .mockReturnValue(220);

    renderHeader(navigationSlot(HeaderFixture));
    const slot = screen.getByTestId("sidebar-header-slot");
    expect(clientWidthSpy).not.toHaveBeenCalled();

    act(() => {
      for (const { callback, instance, targets } of observers) {
        if (targets.has(slot)) {
          callback(
            [
              {
                target: slot,
                contentRect: { width: 184 } as DOMRectReadOnly,
                borderBoxSize: [],
                contentBoxSize: [],
                devicePixelContentBoxSize: [],
              },
            ],
            instance,
          );
        }
      }
    });

    expect(screen.getByTestId("header-size").textContent).toBe("184/28");
  });
});
