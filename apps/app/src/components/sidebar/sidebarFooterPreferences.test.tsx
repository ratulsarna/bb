// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sidebarFooterCapacityAtom,
  useMeasureSidebarFooterCapacity,
} from "./sidebarFooterPreferences";

function FooterMeasureHarness() {
  const rowRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  useMeasureSidebarFooterCapacity(rowRef, moreRef);
  return (
    <div ref={rowRef} data-testid="footer-row">
      <button ref={moreRef} type="button" data-testid="footer-more">
        More
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useMeasureSidebarFooterCapacity", () => {
  it("defers layout reads to ResizeObserver without synchronous forced layout on mount", () => {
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
    const rectSpy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function mockRect(this: Element) {
        const testId = this.getAttribute("data-testid");
        return {
          width: testId === "footer-row" ? 180 : 32,
          height: 32,
          top: 0,
          left: 0,
          bottom: 32,
          right: testId === "footer-row" ? 180 : 32,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      });

    const store = createStore();
    render(
      <Provider store={store}>
        <FooterMeasureHarness />
      </Provider>,
    );

    expect(rectSpy).not.toHaveBeenCalled();
    expect(store.get(sidebarFooterCapacityAtom)).toBeNull();

    act(() => {
      for (const { callback, instance } of observers) {
        callback([], instance);
      }
    });

    expect(rectSpy).toHaveBeenCalled();
    expect(store.get(sidebarFooterCapacityAtom)).toBe(4);
  });
});
