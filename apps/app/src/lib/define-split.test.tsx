// @vitest-environment jsdom
import { Component, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { downloadSplit } from "./split-prefetch";
import { defineSplit } from "./define-split";

vi.unmock("react");
vi.unmock("./define-split");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("downloads bytes without importing and shares an in-flight download with first use", async () => {
  const manifest = document.createElement("script");
  manifest.id = "bb-prefetch-download-only";
  manifest.textContent = JSON.stringify(["/assets/download-only.js"]);
  document.head.append(manifest);
  let finish!: () => void;
  const body = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: () => body }));
  vi.stubGlobal("fetch", fetch);
  const load = vi.fn(async () => () => <p>Downloaded editor</p>);
  const Split = defineSplit({
    id: "download-only",
    load,
    loading: () => <p>Waiting for bytes</p>,
    tier: "intent",
  });
  try {
    const downloading = downloadSplit("download-only");
    await act(async () => {});
    expect(fetch).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
    render(<Split />);
    await act(async () => {});
    expect(screen.getByText("Waiting for bytes")).toBeTruthy();
    expect(load).not.toHaveBeenCalled();
    await act(async () => {
      finish();
      await downloading;
    });
    expect(await screen.findByText("Downloaded editor")).toBeTruthy();
    await downloadSplit("download-only");
    expect(fetch).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
  } finally {
    manifest.remove();
  }
});

it("does not start a speculative download after an import has started", async () => {
  const manifest = document.createElement("script");
  manifest.id = "bb-prefetch-import-first";
  manifest.textContent = JSON.stringify(["/assets/import-first.js"]);
  document.head.append(manifest);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const Split = defineSplit({
    id: "import-first",
    load: async () => {
      await held;
      return () => null;
    },
    loading: () => null,
    tier: "intent",
  });
  try {
    const importing = Split.preload();
    await downloadSplit("import-first");
    expect(fetch).not.toHaveBeenCalled();
    finish();
    await importing;
  } finally {
    manifest.remove();
  }
});

it("shares a pending intent preload with rendering, preserves props, and stays mounted across parent renders", async () => {
  let finish: (
    value: React.ComponentType<{ label: string }>,
  ) => void = () => {};
  const load = vi.fn(
    () =>
      new Promise<React.ComponentType<{ label: string }>>((resolve) => {
        finish = resolve;
      }),
  );
  const Split = defineSplit({
    id: "editor",
    load,
    loading: ({ label }) => <p>Loading {label}</p>,
    tier: "intent",
  });
  const view = render(<button {...Split.intentProps}>Open</button>);
  expect(load).not.toHaveBeenCalled();
  fireEvent.focus(screen.getByRole("button"));
  fireEvent.pointerEnter(screen.getByRole("button"));
  await act(async () => {});
  view.rerender(<Split label="document" />);
  expect(screen.getByText("Loading document")).toBeTruthy();
  expect(load).toHaveBeenCalledOnce();
  await act(async () =>
    finish(({ label }) => <input aria-label={label} defaultValue="draft" />),
  );
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "unsaved" },
  });
  view.rerender(<Split label="renamed" />);
  expect(screen.getByRole("textbox", { name: "renamed" })).toHaveProperty(
    "value",
    "unsaved",
  );
});

it("keeps load failure local and retries a failed import instead of caching the rejection forever", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi.fn<() => Promise<React.ComponentType>>();
  load.mockRejectedValueOnce(new Error("offline"));
  load.mockResolvedValueOnce(() => <p>Editor ready</p>);
  const Split = defineSplit({
    id: "retry",
    load,
    loading: () => <p>Loading</p>,
    tier: "intent",
  });
  render(
    <>
      <p>Shell stays</p>
      <Split />
    </>,
  );
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText("Shell stays")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Editor ready")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});

it("recovers from a rejected speculative preload when the feature is opened", async () => {
  const load = vi.fn<() => Promise<React.ComponentType>>();
  load.mockRejectedValueOnce(new Error("offline"));
  load.mockResolvedValueOnce(() => <p>Ready after preload failure</p>);
  const Split = defineSplit({
    id: "preload-retry",
    load,
    loading: () => null,
    tier: "intent",
  });
  await Split.preload();
  render(<Split />);
  expect(await screen.findByText("Ready after preload failure")).toBeTruthy();
});

it.each(["preload", "previous mount"])(
  "does not commit a loading fallback after %s resolves the component",
  async (warmup) => {
    const fallbackCommitted = vi.fn();
    function Loading() {
      useLayoutEffect(() => {
        fallbackCommitted();
      }, []);
      return <p>Loading cached feature</p>;
    }
    const Split = defineSplit({
      id: "cached-mount",
      load: async () => () => <input aria-label="Cached editor" />,
      loading: Loading,
      tier: "intent",
    });
    if (warmup === "preload") {
      await Split.preload();
    } else {
      const first = render(<Split />);
      await screen.findByRole("textbox", { name: "Cached editor" });
      first.unmount();
      fallbackCommitted.mockClear();
    }
    const second = render(<Split />);
    expect(fallbackCommitted).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Cached editor" })).toBeTruthy();
    second.unmount();
  },
);

it.each([
  new TypeError(
    "Failed to fetch dynamically imported module: /assets/editor.js",
  ),
  new TypeError("error loading dynamically imported module: /assets/editor.js"),
  new TypeError("Importing a module script failed."),
])(
  "shares bounded automatic download retries across preload and render: %s",
  async (error) => {
    vi.useFakeTimers();
    const load = vi
      .fn<() => Promise<React.ComponentType>>()
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockResolvedValue(() => <p>Recovered editor</p>);
    const Split = defineSplit({
      id: "automatic-retry",
      load,
      loading: () => <p>Loading editor</p>,
      tier: "intent",
    });
    const warm = Split.preload();
    render(<Split />);
    await act(async () => {});
    expect(load).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(499));
    expect(load).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Loading editor")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    await warm;
    expect(load).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Recovered editor")).toBeTruthy();
  },
);

it("stops automatic retries after three attempts and permits a new manual attempt", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi
    .fn<() => Promise<React.ComponentType>>()
    .mockRejectedValue(
      new TypeError("Failed to fetch dynamically imported module: /editor.js"),
    );
  const Split = defineSplit({
    id: "exhausted-retry",
    load,
    loading: () => <p>Loading editor</p>,
    tier: "intent",
  });
  render(<Split />);
  await act(async () => vi.runAllTimersAsync());
  expect(load).toHaveBeenCalledTimes(3);
  expect(screen.getByRole("alert")).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(load).toHaveBeenCalledTimes(3);
  load.mockResolvedValue(() => <p>Recovered editor</p>);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(async () => vi.runAllTimersAsync());
  expect(screen.getByText("Recovered editor")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(4);
});

it.each([
  new SyntaxError("Unexpected token in feature module"),
  new Error("Unable to preload CSS for /assets/editor.css"),
])(
  "does not automatically retry non-JavaScript-download failures: %s",
  async (error) => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = vi
      .fn<() => Promise<React.ComponentType>>()
      .mockRejectedValue(error);
    const Split = defineSplit({
      id: "non-download-failure",
      load,
      loading: () => null,
      tier: "intent",
    });
    render(<Split />);
    await act(async () => vi.runAllTimersAsync());
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(load).toHaveBeenCalledOnce();
  },
);

it("mounts only when wanted and keeps a retained split mounted after it closes", async () => {
  const Split = defineSplit<{ open: boolean }>({
    id: "gated",
    load: async () => () => <input aria-label="Gated editor" />,
    loading: () => null,
    unmounted: () => <p>Closed shell</p>,
    mountWhen: ({ open }) => open,
    keepMounted: true,
    tier: "intent",
  });
  const view = render(<Split open={false} />);
  expect(screen.getByText("Closed shell")).toBeTruthy();
  view.rerender(<Split open />);
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Gated editor" }),
    { target: { value: "kept" } },
  );
  view.rerender(<Split open={false} />);
  expect(screen.queryByText("Closed shell")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Gated editor" })).toHaveProperty(
    "value",
    "kept",
  );
});

it.each([true, false])(
  "preloads preload-tier splits at idle once preloading starts, including ones defined later (idle API: %s)",
  async (hasIdleCallback) => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "requestIdleCallback",
      hasIdleCallback
        ? (callback: () => void) => window.setTimeout(callback, 1000)
        : undefined,
    );
    vi.resetModules();
    const { defineSplit: define } = await import("./define-split");
    const { startSplitPreloading: start } = await import("./split-prefetch");
    const load = vi.fn(async () => () => <p>Warm feature</p>);
    const Split = define({
      id: "preload",
      load,
      loading: () => null,
      tier: "preload",
    });
    const intentLoad = vi.fn(async () => () => null);
    define({
      id: "intent",
      load: intentLoad,
      loading: () => null,
      tier: "intent",
    });
    await act(async () => vi.runAllTimersAsync());
    expect(load).not.toHaveBeenCalled();
    start();
    await act(async () => vi.runAllTimersAsync());
    expect(load).toHaveBeenCalledOnce();
    expect(intentLoad).not.toHaveBeenCalled();
    const lateLoad = vi.fn(async () => () => null);
    define({
      id: "late-preload",
      load: lateLoad,
      loading: () => null,
      tier: "preload",
    });
    await act(async () => vi.runAllTimersAsync());
    expect(lateLoad).toHaveBeenCalledOnce();
    render(<Split />);
    expect(screen.getByText("Warm feature")).toBeTruthy();
    expect(load).toHaveBeenCalledOnce();
  },
);

it("holds preload-tier work until rendered splits have loaded", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.resetModules();
  const { defineSplit: define } = await import("./define-split");
  const { startSplitPreloading: start } = await import("./split-prefetch");
  let finishPage!: () => void;
  const Page = define({
    id: "page",
    load: () =>
      new Promise<React.ComponentType>((resolve) => {
        finishPage = () => resolve(() => <p>Page content</p>);
      }),
    loading: () => null,
    tier: "intent",
  });
  const preloadLoad = vi.fn(async () => () => null);
  define({
    id: "later",
    load: preloadLoad,
    loading: () => null,
    tier: "preload",
  });
  render(<Page />);
  start();
  await act(async () => vi.runAllTimersAsync());
  expect(preloadLoad).not.toHaveBeenCalled();
  await act(async () => {
    finishPage();
    await vi.runAllTimersAsync();
  });
  expect(screen.getByText("Page content")).toBeTruthy();
  expect(preloadLoad).toHaveBeenCalledOnce();
});

it("holds preload-tier work until every hold is released, without delaying critical loads", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.resetModules();
  const { defineSplit: define } = await import("./define-split");
  const {
    holdSplitPreloads,
    startSplitPreloading: start,
    whenCriticalLoadsSettled,
  } = await import("./split-prefetch");
  const preloadLoad = vi.fn(async () => () => null);
  define({
    id: "held",
    load: preloadLoad,
    loading: () => null,
    tier: "preload",
  });
  const releaseFirst = holdSplitPreloads();
  const releaseSecond = holdSplitPreloads();
  const settled = vi.fn();
  void whenCriticalLoadsSettled().then(settled);
  start();
  await act(async () => vi.runAllTimersAsync());
  expect(settled).toHaveBeenCalledOnce();
  expect(preloadLoad).not.toHaveBeenCalled();

  releaseFirst();
  releaseFirst();
  await act(async () => vi.runAllTimersAsync());
  expect(preloadLoad).not.toHaveBeenCalled();

  releaseSecond();
  await act(async () => vi.runAllTimersAsync());
  expect(preloadLoad).toHaveBeenCalledOnce();
});

function waitForContainerText(
  container: HTMLElement,
  text: string,
  timeoutMs = 2_000,
): Promise<void> {
  if (container.textContent?.includes(text)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out waiting for "${text}"`));
    }, timeoutMs);
    const observer = new MutationObserver(() => {
      if (!container.textContent?.includes(text)) return;
      window.clearTimeout(timer);
      observer.disconnect();
      resolve();
    });
    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
}

it("mounts a 3ms chunk without React 19's 300ms Suspense JND reveal throttle", async () => {
  const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const FastSplit = defineSplit({
      id: "fast-no-jnd",
      load: () =>
        new Promise<() => React.JSX.Element>((resolve) => {
          window.setTimeout(() => resolve(() => <p>Fast chunk mounted</p>), 3);
        }),
      loading: () => <p>Loading fast chunk</p>,
      tier: "intent",
    });

    const startedAt = performance.now();
    root.render(<FastSplit />);
    await waitForContainerText(container, "Fast chunk mounted");
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(50);
  } finally {
    root.unmount();
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  }
});

it("propagates rejected loads through a throwing error view to an ancestor ErrorBoundary once", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  class OuterErrorBoundary extends Component<
    { children: ReactNode },
    { message: string | null }
  > {
    override state = { message: null };
    static getDerivedStateFromError(error: Error) {
      return { message: error.message };
    }
    override render() {
      return this.state.message === null ? (
        this.props.children
      ) : (
        <p role="alert">Boundary caught: {this.state.message}</p>
      );
    }
  }
  function ThrowOnFailure(): never {
    throw new Error("chunk failed");
  }
  const load = vi
    .fn<() => Promise<React.ComponentType>>()
    .mockRejectedValue(new Error("boom"));
  const Split = defineSplit({
    id: "outer-boundary-error",
    load,
    loading: () => null,
    error: ThrowOnFailure,
    tier: "intent",
  });

  render(
    <OuterErrorBoundary>
      <Split />
    </OuterErrorBoundary>,
  );

  expect(await screen.findByText("Boundary caught: chunk failed")).toBeTruthy();
  expect(load).toHaveBeenCalledOnce();
});

it("catches runtime render errors from a loaded split and retries cleanly", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let shouldThrow = true;
  function FlakyView() {
    if (shouldThrow) throw new Error("render boom");
    return <p>Recovered render</p>;
  }
  const Split = defineSplit({
    id: "runtime-error-recovery",
    load: async () => FlakyView,
    loading: () => <p>Loading</p>,
    tier: "intent",
  });

  render(<Split />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  shouldThrow = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Recovered render")).toBeTruthy();
});

it("supports explicit suspends: true opt-in with loading, reveal, and error retry", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi.fn<() => Promise<React.ComponentType>>();
  load.mockRejectedValueOnce(new Error("offline"));
  load.mockResolvedValueOnce(() => <p>Suspended feature ready</p>);
  const Split = defineSplit({
    id: "explicit-suspends",
    load,
    loading: () => <p>Suspending fallback</p>,
    tier: "intent",
    suspends: true,
  });

  render(<Split />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Suspended feature ready")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});
