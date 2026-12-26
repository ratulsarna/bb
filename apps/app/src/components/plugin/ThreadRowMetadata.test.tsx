// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExperimentalThreadRowMetadataDataInput,
  ExperimentalThreadRowMetadataProps,
} from "@get-bb/plugin-sdk";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { toPluginSidebarThread } from "@/lib/plugin-sidebar-threads";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { ThreadRowMetadata } from "./ThreadRowMetadata";
import { ThreadRowMetadataCollectorsView } from "./ThreadRowMetadataCollectorsView";

const thread = toPluginSidebarThread(makeThreadListEntry({ id: "thr_row" }));
const otherThread = toPluginSidebarThread(
  makeThreadListEntry({ id: "thr_other" }),
);

vi.mock("@/lib/plugin-sidebar-hooks", () => ({
  useSidebarThreads: () => ({ threads: [thread, otherThread] }),
}));

const archivedThread = toPluginSidebarThread(
  makeThreadListEntry({ id: "thr_archived" }),
);

function item(label: string) {
  return function Item({
    thread,
  }: ExperimentalThreadRowMetadataProps<unknown>) {
    return <span data-testid={label}>{thread.id}</span>;
  };
}

function Crashes(): never {
  throw new Error("row metadata crashed");
}

function renderRow() {
  const view = render(
    <div data-testid="row">
      <ThreadRowMetadata thread={thread} />
    </div>,
  );
  return { ...view, row: screen.getByTestId("row") };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  removePluginSlotRegistrations("demo");
  resetAllCrashedPluginSlotsForTest();
  vi.useRealTimers();
});

describe("thread row metadata", () => {
  it("mounts every row's items at once, whether or not the row is on screen", () => {
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadRowMetadata: [{ id: "badge", component: item("badge") }],
      }),
    );
    render(
      <>
        <ThreadRowMetadata thread={thread} />
        <ThreadRowMetadata thread={otherThread} />
      </>,
    );
    expect(
      screen.getAllByTestId("badge").map((badge) => badge.textContent),
    ).toEqual([thread.id, otherThread.id]);
  });

  it("runs useData once for every listable thread while a line is mounted, and draws rows from its result", async () => {
    const calls: string[][] = [];
    function useData({ threads }: ExperimentalThreadRowMetadataDataInput) {
      calls.push(threads.map((listed) => listed.id));
      return new Map(threads.map((listed) => [listed.id, `pr:${listed.id}`]));
    }
    function Badge({
      thread,
      data,
    }: ExperimentalThreadRowMetadataProps<unknown>) {
      const label = data instanceof Map ? data.get(thread.id) : undefined;
      return <span data-testid="badge">{String(label)}</span>;
    }
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadRowMetadata: [{ id: "badge", useData, component: Badge }],
      }),
    );
    render(<ThreadRowMetadataCollectorsView />);
    await act(async () => {});
    expect(calls).toEqual([]);

    const line = render(<ThreadRowMetadata thread={archivedThread} />);
    expect(screen.queryByTestId("badge")).toBeNull();
    await act(async () => {});
    expect(calls.at(-1)).toEqual([
      thread.id,
      otherThread.id,
      archivedThread.id,
    ]);
    expect(screen.getByTestId("badge").textContent).toBe("pr:thr_archived");

    line.unmount();
    await act(async () => {});
    const settled = calls.length;
    render(<ThreadRowMetadata thread={thread} />);
    await act(async () => {});
    expect(calls.slice(settled).at(-1)).toEqual([thread.id, otherThread.id]);
  });

  it("shows the metadata line only while one of them draws something, including updates the item makes itself", async () => {
    function Late() {
      const [ready, setReady] = useState(false);
      useEffect(() => {
        const timer = setTimeout(() => setReady(true), 50);
        return () => clearTimeout(timer);
      }, []);
      return ready ? <span data-testid="late">late</span> : null;
    }
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadRowMetadata: [{ id: "late", component: Late }],
      }),
    );
    const { row } = renderRow();
    const container = row.querySelector("[data-thread-row-metadata]")!;
    expect(container.className).toContain(
      "has-[>[data-bb-plugin-root]:not(:empty)]:flex",
    );
    expect(
      [...container.querySelectorAll(":scope > [data-bb-plugin-root]")].some(
        (root) => root.hasChildNodes(),
      ),
    ).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.getByTestId("late")).toBeTruthy();
    expect(
      [...container.querySelectorAll(":scope > [data-bb-plugin-root]")].some(
        (root) => root.hasChildNodes(),
      ),
    ).toBe(true);
  });

  it("re-renders only the affected row when a single thread's collected data changes and creates no MutationObservers", async () => {
    const observeSpy = vi.spyOn(globalThis, "MutationObserver");
    const renderCounts = new Map<string, number>();
    const setters: { rows?: (next: Record<string, string>) => void } = {};
    function useData() {
      const [rows, setState] = useState<Record<string, string>>({
        [thread.id]: "pr:1",
        [otherThread.id]: "pr:2",
      });
      useEffect(() => {
        setters.rows = setState;
      }, []);
      return rows;
    }
    function Badge({
      thread: rowThread,
      data,
    }: ExperimentalThreadRowMetadataProps<unknown>) {
      renderCounts.set(rowThread.id, (renderCounts.get(rowThread.id) ?? 0) + 1);
      const record = data as Record<string, string> | undefined;
      const value = record?.[rowThread.id];
      return value ? (
        <span data-testid={`badge-${rowThread.id}`}>{value}</span>
      ) : null;
    }
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadRowMetadata: [{ id: "scoped", useData, component: Badge }],
      }),
    );
    render(
      <>
        <ThreadRowMetadataCollectorsView />
        <ThreadRowMetadata thread={thread} />
        <ThreadRowMetadata thread={otherThread} />
      </>,
    );
    await act(async () => {});
    expect(screen.getByTestId(`badge-${thread.id}`).textContent).toBe("pr:1");
    expect(screen.getByTestId(`badge-${otherThread.id}`).textContent).toBe(
      "pr:2",
    );
    expect(observeSpy).not.toHaveBeenCalled();

    renderCounts.clear();
    await act(async () => {
      setters.rows?.({
        [thread.id]: "pr:1-updated",
        [otherThread.id]: "pr:2",
      });
    });
    await act(async () => {});
    expect(screen.getByTestId(`badge-${thread.id}`).textContent).toBe(
      "pr:1-updated",
    );
    expect(renderCounts.get(thread.id)).toBe(1);
    expect(renderCounts.get(otherThread.id)).toBeUndefined();
    observeSpy.mockRestore();
  });

  it("scopes Map updates per row and still updates rows that enumerate all collected keys", async () => {
    const mapRenderCounts = new Map<string, number>();
    const setters: {
      map?: (next: Map<string, string>) => void;
      record?: (next: Record<string, string>) => void;
    } = {};
    function useMapData() {
      const [rows, setState] = useState(
        () =>
          new Map<string, string>([
            [thread.id, "m1"],
            [otherThread.id, "m2"],
          ]),
      );
      useEffect(() => {
        setters.map = setState;
      }, []);
      return rows;
    }
    function MapBadge({
      thread: rowThread,
      data,
    }: ExperimentalThreadRowMetadataProps<unknown>) {
      mapRenderCounts.set(
        rowThread.id,
        (mapRenderCounts.get(rowThread.id) ?? 0) + 1,
      );
      const label = data instanceof Map ? data.get(rowThread.id) : undefined;
      return label ? (
        <span data-testid={`map-${rowThread.id}`}>{label}</span>
      ) : null;
    }
    function useRecordData() {
      const [rows, setState] = useState<Record<string, string>>({ a: "1" });
      useEffect(() => {
        setters.record = setState;
      }, []);
      return rows;
    }
    function EnumBadge({
      thread: rowThread,
      data,
    }: ExperimentalThreadRowMetadataProps<unknown>) {
      const count =
        typeof data === "object" && data !== null
          ? Object.keys(data).length
          : 0;
      return <span data-testid={`enum-${rowThread.id}`}>{count}</span>;
    }
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadRowMetadata: [
          { id: "map-slot", useData: useMapData, component: MapBadge },
          { id: "enum-slot", useData: useRecordData, component: EnumBadge },
        ],
      }),
    );
    render(
      <>
        <ThreadRowMetadataCollectorsView />
        <ThreadRowMetadata thread={thread} />
        <ThreadRowMetadata thread={otherThread} />
      </>,
    );
    await act(async () => {});
    expect(screen.getByTestId(`map-${thread.id}`).textContent).toBe("m1");
    expect(screen.getByTestId(`enum-${thread.id}`).textContent).toBe("1");

    mapRenderCounts.clear();
    await act(async () => {
      setters.map?.(
        new Map<string, string>([
          [thread.id, "m1-next"],
          [otherThread.id, "m2"],
        ]),
      );
    });
    await act(async () => {});
    expect(screen.getByTestId(`map-${thread.id}`).textContent).toBe("m1-next");
    expect(mapRenderCounts.get(thread.id)).toBe(1);
    expect(mapRenderCounts.get(otherThread.id)).toBeUndefined();

    await act(async () => {
      setters.record?.({ a: "1", b: "2" });
    });
    await act(async () => {});
    expect(screen.getByTestId(`enum-${thread.id}`).textContent).toBe("2");
    expect(screen.getByTestId(`enum-${otherThread.id}`).textContent).toBe("2");
  });

  it("orders items, renders nothing without contributions, and drops only a crashing item", () => {
    const empty = renderRow();
    expect(empty.row.querySelector("[data-thread-row-metadata]")).toBeNull();
    empty.unmount();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadRowMetadata: [
          { id: "unordered", component: item("unordered") },
          { id: "crash", order: 1, component: Crashes },
          { id: "second", order: 2, component: item("second") },
          { id: "first", order: 0, component: item("first") },
        ],
      }),
    );
    const { row } = renderRow();
    expect(
      [...row.querySelectorAll("[data-testid]")].map((element) =>
        element.getAttribute("data-testid"),
      ),
    ).toEqual(["first", "second", "unordered"]);
  });
});
