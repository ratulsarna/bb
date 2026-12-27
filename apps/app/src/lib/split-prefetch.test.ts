// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("split-prefetch pacing and interaction gating", () => {
  it("drains queued preloads one at a time across idle slices instead of firing all synchronously", async () => {
    vi.useFakeTimers();
    const idleCallbacks: Array<(deadline?: IdleDeadline) => void> = [];
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn((callback: (deadline?: IdleDeadline) => void) => {
        idleCallbacks.push(callback);
        return idleCallbacks.length;
      }),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    vi.resetModules();

    const { queueSplitPreload, startSplitPreloading } =
      await import("./split-prefetch");

    const started: number[] = [];
    const resolvers: Array<() => void> = [];
    for (let index = 0; index < 4; index += 1) {
      queueSplitPreload(
        () =>
          new Promise<void>((resolve) => {
            started.push(index);
            resolvers.push(resolve);
          }),
      );
    }

    startSplitPreloading();
    await vi.advanceTimersByTimeAsync(50);
    expect(idleCallbacks).toHaveLength(1);
    expect(started).toEqual([]);

    idleCallbacks[0]?.();
    await Promise.resolve();
    expect(started).toEqual([0]);

    await vi.advanceTimersByTimeAsync(31);
    expect(idleCallbacks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(idleCallbacks).toHaveLength(2);
    expect(started).toEqual([0]);

    idleCallbacks[1]?.();
    await Promise.resolve();
    expect(started).toEqual([0, 1]);

    await vi.advanceTimersByTimeAsync(100);
    expect(idleCallbacks).toHaveLength(2);
    expect(started).toEqual([0, 1]);

    resolvers[0]?.();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(32);
    expect(idleCallbacks).toHaveLength(3);
    idleCallbacks[2]?.();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);

    resolvers[1]?.();
    resolvers[2]?.();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(32);
    expect(idleCallbacks).toHaveLength(4);
    idleCallbacks[3]?.();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2, 3]);

    resolvers[3]?.();
    await vi.runAllTimersAsync();
    expect(idleCallbacks).toHaveLength(4);
  });

  it("defers draining when requestIdleCallback reports insufficient remaining time", async () => {
    vi.useFakeTimers();
    const idleCallbacks: Array<(deadline?: IdleDeadline) => void> = [];
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn((callback: (deadline?: IdleDeadline) => void) => {
        idleCallbacks.push(callback);
        return idleCallbacks.length;
      }),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    vi.resetModules();

    const { queueSplitPreload, startSplitPreloading } =
      await import("./split-prefetch");

    const warm = vi.fn(async () => {});
    queueSplitPreload(warm);
    startSplitPreloading();
    await vi.advanceTimersByTimeAsync(50);
    expect(idleCallbacks).toHaveLength(1);

    idleCallbacks[0]?.({
      didTimeout: false,
      timeRemaining: () => 2,
    });
    await Promise.resolve();
    expect(warm).not.toHaveBeenCalled();
    expect(idleCallbacks).toHaveLength(2);

    idleCallbacks[1]?.({
      didTimeout: false,
      timeRemaining: () => 16,
    });
    await Promise.resolve();
    expect(warm).toHaveBeenCalledOnce();
  });

  it.each(["pointerdown", "keydown"] as const)(
    "pauses queued preloads during a %s quiet window and resumes once idle",
    async (eventType) => {
      vi.useFakeTimers();
      vi.stubGlobal("requestIdleCallback", undefined);
      vi.resetModules();

      const { queueSplitPreload, startSplitPreloading } =
        await import("./split-prefetch");

      const first = vi.fn(async () => {});
      const second = vi.fn(async () => {});
      queueSplitPreload(first);
      queueSplitPreload(second);

      startSplitPreloading();
      await vi.advanceTimersByTimeAsync(1050);
      expect(first).toHaveBeenCalledOnce();
      expect(second).not.toHaveBeenCalled();

      window.dispatchEvent(new Event(eventType));
      await vi.advanceTimersByTimeAsync(350);
      expect(second).not.toHaveBeenCalled();

      window.dispatchEvent(new Event(eventType));
      await vi.advanceTimersByTimeAsync(350);
      expect(second).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(200);
      expect(second).toHaveBeenCalledOnce();
    },
  );

  it("pauses draining while a critical load is active and drains everything once settled", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.resetModules();

    const { queueSplitPreload, startSplitPreloading, trackCriticalLoad } =
      await import("./split-prefetch");

    const ran: string[] = [];
    queueSplitPreload(async () => {
      ran.push("a");
    });
    queueSplitPreload(async () => {
      ran.push("b");
    });
    queueSplitPreload(async () => {
      ran.push("c");
    });

    startSplitPreloading();
    await vi.advanceTimersByTimeAsync(1050);
    expect(ran).toEqual(["a"]);

    let finishCritical!: () => void;
    const critical = trackCriticalLoad(
      new Promise<void>((resolve) => {
        finishCritical = resolve;
      }),
    );

    await vi.advanceTimersByTimeAsync(2000);
    expect(ran).toEqual(["a"]);

    finishCritical();
    await critical;
    await vi.runAllTimersAsync();
    expect(ran).toEqual(["a", "b", "c"]);
  });

  it("bounds concurrent asset fetches inside downloadSplit and releases immediately on prepareSplitImport", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.resetModules();

    const manifest = document.createElement("script");
    manifest.id = "bb-prefetch-bounded-manifest";
    manifest.textContent = JSON.stringify([
      "/assets/a.js",
      "/assets/b.js",
      "/assets/c.js",
      "/assets/d.js",
    ]);
    document.head.append(manifest);

    const pendingBodies: Array<() => void> = [];
    const fetchMock = vi.fn(async () => ({
      ok: true,
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((resolve) => {
          pendingBodies.push(() => resolve(new ArrayBuffer(0)));
        }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      const { downloadSplit, prepareSplitImport } =
        await import("./split-prefetch");

      const downloading = downloadSplit("bounded-manifest");
      await Promise.resolve();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const imported = prepareSplitImport("bounded-manifest");
      pendingBodies[0]?.();
      pendingBodies[1]?.();
      await imported;
      await downloading;
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        new URL("/assets/a.js", document.baseURI).href,
        {
          mode: "cors",
          credentials: "same-origin",
          cache: "force-cache",
          priority: "low",
        },
      );
    } finally {
      manifest.remove();
    }
  });

  it("uses crossorigin modulepreload links when supported so prefetches share the ES module CORS cache key", async () => {
    vi.resetModules();

    const originalCreateElement = document.createElement.bind(document);
    const createdLinks: HTMLLinkElement[] = [];
    vi.spyOn(document, "createElement").mockImplementation(((
      tagName: string,
      options?: ElementCreationOptions,
    ) => {
      const element = originalCreateElement(tagName, options);
      if (tagName.toLowerCase() === "link") {
        const link = element as HTMLLinkElement;
        Object.defineProperty(link, "relList", {
          configurable: true,
          value: {
            supports: (token: string) => token === "modulepreload",
          },
        });
        createdLinks.push(link);
      }
      return element;
    }) as typeof document.createElement);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const manifest = document.createElement("script");
    manifest.id = "bb-prefetch-modulepreload-manifest";
    manifest.textContent = JSON.stringify([
      "/assets/mod-a.js",
      "/assets/mod-b.js",
      "/assets/mod-c.js",
    ]);
    document.head.append(manifest);

    try {
      const { downloadSplit } = await import("./split-prefetch");
      const downloading = downloadSplit("modulepreload-manifest");
      await Promise.resolve();

      const activeLinks = createdLinks.filter(
        (link) => link.rel === "modulepreload",
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(activeLinks).toHaveLength(2);
      expect(activeLinks[0]?.crossOrigin).toBe("anonymous");
      expect(activeLinks[0]?.getAttribute("fetchpriority")).toBe("low");
      expect(activeLinks[0]?.href).toBe(
        new URL("/assets/mod-a.js", document.baseURI).href,
      );
      expect(activeLinks[1]?.href).toBe(
        new URL("/assets/mod-b.js", document.baseURI).href,
      );

      activeLinks[0]?.onload?.(new Event("load"));
      await vi.waitFor(() => {
        expect(
          createdLinks.filter((link) => link.rel === "modulepreload"),
        ).toHaveLength(3);
      });
      const updatedLinks = createdLinks.filter(
        (link) => link.rel === "modulepreload",
      );
      expect(updatedLinks[2]?.href).toBe(
        new URL("/assets/mod-c.js", document.baseURI).href,
      );

      activeLinks[1]?.onload?.(new Event("load"));
      updatedLinks[2]?.onload?.(new Event("load"));
      await downloading;
      expect(
        document.head.querySelectorAll('link[rel="modulepreload"]'),
      ).toHaveLength(0);
    } finally {
      manifest.remove();
    }
  });
});
