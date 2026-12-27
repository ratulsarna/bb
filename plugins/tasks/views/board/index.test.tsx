// @vitest-environment jsdom

import { Profiler } from "react";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { makeTask, rpcInput } from "../../test-fixtures.js";
import { dropIndexForPointer } from "./drop-position.js";
import {
  BoardView,
  binarySearchDropIndex,
  findDropTargetFromSnapshot,
} from "./index.js";

const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeDomRect(
  left: number,
  top: number,
  width: number,
  height: number,
): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  };
}

describe("binarySearchDropIndex", () => {
  it("matches linear dropIndexForPointer across boundaries, duplicates, and large lists", () => {
    const cases: readonly (readonly number[])[] = [
      [],
      [25],
      [10, 30, 50],
      [20, 20, 20, 60],
      Array.from({ length: 600 }, (_, index) => 50 + index * 92),
    ];
    for (const centers of cases) {
      const probes = [-10, 0, 10, 19, 20, 21, 25, 30, 40, 50, 60, 25000, 60000];
      for (const y of probes) {
        expect(binarySearchDropIndex(centers, y)).toBe(
          dropIndexForPointer(centers, y),
        );
      }
    }
  });

  it("resolves column and slot from a geometry snapshot", () => {
    const snapshot = {
      boardRect: { left: 0, right: 600, top: 0, bottom: 500 },
      columns: [
        {
          status: "todo" as const,
          left: 10,
          right: 240,
          cardCenterYs: [50, 150],
        },
        {
          status: "in_progress" as const,
          left: 260,
          right: 490,
          cardCenterYs: [50, 150, 250],
        },
      ],
    };

    expect(findDropTargetFromSnapshot(snapshot, 100, 20)).toEqual({
      status: "todo",
      index: 0,
    });
    expect(findDropTargetFromSnapshot(snapshot, 300, 180)).toEqual({
      status: "in_progress",
      index: 2,
    });
    expect(findDropTargetFromSnapshot(snapshot, 700, 100)).toBeNull();
  });
});

describe("BoardView drag performance and drop parity", () => {
  it("snapshots geometry once per drag, throttles pointermove via rAF, updates ghost transform without full-board rerenders, and commits drops", async () => {
    const tasks = [
      makeTask({
        id: "task-1",
        key: "TSK-1",
        title: "Dragged task",
        status: "todo",
        position: 1024,
      }),
      makeTask({
        id: "task-2",
        key: "TSK-2",
        title: "Second todo",
        status: "todo",
        position: 2048,
      }),
      makeTask({
        id: "task-3",
        key: "TSK-3",
        title: "First in progress",
        status: "in_progress",
        position: 1024,
      }),
      makeTask({
        id: "task-4",
        key: "TSK-4",
        title: "Second in progress",
        status: "in_progress",
        position: 2048,
      }),
    ];
    const boardMoves: Record<string, unknown>[] = [];
    const onProfilerRender = vi.fn();

    let nextRafId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextRafId;
      nextRafId += 1;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafCallbacks.delete(id);
    });
    const flushRaf = () => {
      const callbacks = [...rafCallbacks.values()];
      rafCallbacks.clear();
      for (const cb of callbacks) cb(16);
    };

    function Harness() {
      return (
        <Profiler id="board" onRender={onProfilerRender}>
          <BoardView projectId={PROJECT_ID} />
        </Profiler>
      );
    }

    const slot = renderSlot(
      { component: Harness },
      {},
      {
        rpc: {
          listProjects: () => ({ projects: [] }),
          listAllTasks: () => ({ tasks }),
          listLabels: () => ({ labels: [] }),
          listTaskCardMeta: () => ({ cards: [] }),
          boardMove: (raw: unknown) => {
            boardMoves.push(rpcInput(raw));
            return { ok: true };
          },
        },
      },
    );

    await waitFor(() =>
      expect(
        slot.container.querySelector('[data-task-key="TSK-1"]'),
      ).not.toBeNull(),
    );

    const boardEl = slot.container.querySelector("[data-board-column='todo']")!
      .parentElement!.parentElement!;
    const todoCol = slot.container.querySelector("[data-board-column='todo']")!;
    const inProgressCol = slot.container.querySelector(
      "[data-board-column='in_progress']",
    )!;
    const card1 = slot.container.querySelector('[data-task-key="TSK-1"]')!;
    const card2 = slot.container.querySelector('[data-task-key="TSK-2"]')!;
    const card3 = slot.container.querySelector('[data-task-key="TSK-3"]')!;
    const card4 = slot.container.querySelector('[data-task-key="TSK-4"]')!;

    let rectReads = 0;
    const mockRect = (el: Element, rect: DOMRect) => {
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => {
        rectReads += 1;
        return rect;
      });
    };

    mockRect(boardEl, makeDomRect(0, 0, 1200, 600));
    mockRect(todoCol, makeDomRect(10, 40, 230, 500));
    mockRect(inProgressCol, makeDomRect(260, 40, 230, 500));
    mockRect(card1, makeDomRect(15, 50, 220, 80));
    mockRect(card2, makeDomRect(15, 140, 220, 80));
    mockRect(card3, makeDomRect(265, 50, 220, 80));
    mockRect(card4, makeDomRect(265, 140, 220, 80));

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    onProfilerRender.mockClear();
    rectReads = 0;

    act(() => {
      fireEvent.pointerDown(card1, { button: 0, clientX: 50, clientY: 80 });
      fireEvent(
        window,
        new MouseEvent("pointermove", { clientX: 60, clientY: 90 }),
      );
    });

    const readsAfterActivation = rectReads;
    const rendersAfterActivation = onProfilerRender.mock.calls.length;
    expect(readsAfterActivation).toBeGreaterThan(0);
    expect(onProfilerRender.mock.calls.map((call) => call[1])).toEqual([
      "update",
    ]);

    const ghost = slot.container.querySelector(
      "[data-board-drag-ghost]",
    ) as HTMLDivElement | null;
    expect(ghost).not.toBeNull();
    expect(ghost!.style.transform).toBe("translate3d(25px, 60px, 0)");

    act(() => {
      for (let step = 1; step <= 20; step += 1) {
        fireEvent(
          window,
          new MouseEvent("pointermove", {
            clientX: 60 + step,
            clientY: 90 + step,
          }),
        );
      }
      flushRaf();
    });

    expect(rectReads).toBe(readsAfterActivation);
    expect(onProfilerRender.mock.calls.length).toBe(rendersAfterActivation);
    expect(ghost!.style.transform).toBe("translate3d(45px, 80px, 0)");

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointermove", { clientX: 320, clientY: 135 }),
      );
      flushRaf();
    });

    expect(rectReads).toBe(readsAfterActivation);
    expect(onProfilerRender.mock.calls.length).toBe(rendersAfterActivation + 1);
    expect(ghost!.style.transform).toBe("translate3d(285px, 105px, 0)");

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 320, clientY: 135 }),
      );
    });

    expect(boardMoves).toEqual([
      {
        taskId: "task-1",
        status: "in_progress",
        beforeTaskId: "task-3",
        afterTaskId: "task-4",
        authorName: "You",
      },
    ]);

    const inProgressKeys = Array.from(
      inProgressCol.querySelectorAll("[data-task-key]"),
    ).map((node) => node.getAttribute("data-task-key"));
    expect(inProgressKeys).toEqual(["TSK-3", "TSK-1", "TSK-4"]);
  });

  it("refreshes cached geometry after a column scroll event mid-drag", async () => {
    const tasks = [
      makeTask({
        id: "task-1",
        key: "TSK-1",
        title: "Dragged task",
        status: "todo",
        position: 1024,
      }),
      makeTask({
        id: "task-2",
        key: "TSK-2",
        title: "In progress card",
        status: "in_progress",
        position: 1024,
      }),
    ];
    const boardMoves: Record<string, unknown>[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(16);
      return 1;
    });

    function Harness() {
      return <BoardView projectId={PROJECT_ID} />;
    }

    const slot = renderSlot(
      { component: Harness },
      {},
      {
        rpc: {
          listProjects: () => ({ projects: [] }),
          listAllTasks: () => ({ tasks }),
          listLabels: () => ({ labels: [] }),
          listTaskCardMeta: () => ({ cards: [] }),
          boardMove: (raw: unknown) => {
            boardMoves.push(rpcInput(raw));
            return { ok: true };
          },
        },
      },
    );

    await waitFor(() =>
      expect(
        slot.container.querySelector('[data-task-key="TSK-1"]'),
      ).not.toBeNull(),
    );

    const todoCol = slot.container.querySelector("[data-board-column='todo']")!;
    const inProgressCol = slot.container.querySelector(
      "[data-board-column='in_progress']",
    )!;
    const boardEl = todoCol.parentElement!.parentElement!;
    const card1 = slot.container.querySelector('[data-task-key="TSK-1"]')!;
    const card2 = slot.container.querySelector('[data-task-key="TSK-2"]')!;

    let card2Top = 200;
    vi.spyOn(boardEl, "getBoundingClientRect").mockReturnValue(
      makeDomRect(0, 0, 1200, 600),
    );
    vi.spyOn(todoCol, "getBoundingClientRect").mockReturnValue(
      makeDomRect(10, 40, 230, 500),
    );
    vi.spyOn(inProgressCol, "getBoundingClientRect").mockReturnValue(
      makeDomRect(260, 40, 230, 500),
    );
    vi.spyOn(card1, "getBoundingClientRect").mockReturnValue(
      makeDomRect(15, 50, 220, 80),
    );
    vi.spyOn(card2, "getBoundingClientRect").mockImplementation(() =>
      makeDomRect(265, card2Top, 220, 80),
    );

    act(() => {
      fireEvent.pointerDown(card1, { button: 0, clientX: 50, clientY: 80 });
      fireEvent(
        window,
        new MouseEvent("pointermove", { clientX: 300, clientY: 180 }),
      );
    });

    card2Top = 60;
    act(() => {
      fireEvent.scroll(inProgressCol);
      fireEvent(
        window,
        new MouseEvent("pointermove", { clientX: 300, clientY: 180 }),
      );
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 300, clientY: 180 }),
      );
    });

    expect(boardMoves).toEqual([
      {
        taskId: "task-1",
        status: "in_progress",
        beforeTaskId: "task-2",
        afterTaskId: null,
        authorName: "You",
      },
    ]);
  });
});
