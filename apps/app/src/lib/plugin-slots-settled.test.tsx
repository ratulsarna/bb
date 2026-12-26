// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetPluginSlotStoreForTest,
  setLoadingPluginFrontends,
  setPluginSlotRegistrations,
  settleLoadingPluginFrontend,
  subscribePluginSlots,
  useArePluginFrontendsSettled,
  usePluginFrontendRegistered,
  usePluginFrontendSettled,
  usePluginFrontendsSettledPredicate,
} from "./plugin-slots";
import { resetPluginFrontendBootStateForTest } from "./plugin-frontend-boot-state";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
});

describe("plugin-slots per-plugin settled subscriptions", () => {
  it("does not re-render usePluginFrontendSettled(plugin-a) when plugin-b settles", () => {
    setLoadingPluginFrontends(["plugin-a", "plugin-b", "plugin-c"]);

    let renderCountA = 0;
    let settledA = false;
    let renderCountB = 0;
    let settledB = false;

    function ProbeA() {
      renderCountA += 1;
      settledA = usePluginFrontendSettled("plugin-a");
      return null;
    }

    function ProbeB() {
      renderCountB += 1;
      settledB = usePluginFrontendSettled("plugin-b");
      return null;
    }

    render(
      <>
        <ProbeA />
        <ProbeB />
      </>,
    );

    expect(renderCountA).toBe(1);
    expect(settledA).toBe(false);
    expect(renderCountB).toBe(1);
    expect(settledB).toBe(false);

    act(() => {
      settleLoadingPluginFrontend("plugin-b");
    });

    expect(renderCountA).toBe(1);
    expect(settledA).toBe(false);
    expect(renderCountB).toBe(2);
    expect(settledB).toBe(true);

    act(() => {
      settleLoadingPluginFrontend("plugin-c");
    });

    expect(renderCountA).toBe(1);
    expect(renderCountB).toBe(2);

    act(() => {
      settleLoadingPluginFrontend("plugin-a");
    });

    expect(renderCountA).toBe(2);
    expect(settledA).toBe(true);
    expect(renderCountB).toBe(2);
  });

  it("isolates useArePluginFrontendsSettled and usePluginFrontendsSettledPredicate to awaited ids", () => {
    setLoadingPluginFrontends(["plugin-a", "plugin-b", "plugin-c"]);

    let areSettledRenders = 0;
    let areSettledValue = false;
    let predicateRenders = 0;
    let predicateResultA = false;

    const watchedIds = ["plugin-a"];

    function AreSettledProbe() {
      areSettledRenders += 1;
      areSettledValue = useArePluginFrontendsSettled(watchedIds);
      return null;
    }

    function PredicateProbe() {
      predicateRenders += 1;
      const isSettled = usePluginFrontendsSettledPredicate(watchedIds);
      predicateResultA = isSettled("plugin-a");
      return null;
    }

    render(
      <>
        <AreSettledProbe />
        <PredicateProbe />
      </>,
    );

    expect(areSettledRenders).toBe(1);
    expect(areSettledValue).toBe(false);
    expect(predicateRenders).toBe(1);
    expect(predicateResultA).toBe(false);

    act(() => {
      settleLoadingPluginFrontend("plugin-b");
      settleLoadingPluginFrontend("plugin-c");
    });

    expect(areSettledRenders).toBe(1);
    expect(predicateRenders).toBe(1);

    act(() => {
      settleLoadingPluginFrontend("plugin-a");
    });

    expect(areSettledRenders).toBe(2);
    expect(areSettledValue).toBe(true);
    expect(predicateRenders).toBe(2);
    expect(predicateResultA).toBe(true);
  });

  it("does not notify slot listeners on loading-only updates or unrelated plugin registrations", () => {
    const slotListener = vi.fn();
    const unsubscribe = subscribePluginSlots(slotListener);

    let registeredRendersA = 0;
    let registeredA = false;

    function RegisteredProbeA() {
      registeredRendersA += 1;
      registeredA = usePluginFrontendRegistered("plugin-a");
      return null;
    }

    render(<RegisteredProbeA />);
    expect(registeredRendersA).toBe(1);
    expect(registeredA).toBe(false);

    act(() => {
      setLoadingPluginFrontends(["plugin-a", "plugin-b"]);
      settleLoadingPluginFrontend("plugin-b");
      setPluginSlotRegistrations("plugin-b", makePluginRegistrationSet());
    });

    expect(slotListener).not.toHaveBeenCalled();
    expect(registeredRendersA).toBe(1);
    expect(registeredA).toBe(false);

    act(() => {
      setPluginSlotRegistrations("plugin-a", makePluginRegistrationSet());
    });

    expect(registeredRendersA).toBe(2);
    expect(registeredA).toBe(true);
    unsubscribe();
  });
});
