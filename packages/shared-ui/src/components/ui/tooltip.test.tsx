// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./tooltip";
import { ResourceActionButton } from "./resource/row";

interface ReactFiberNode {
  tag: number;
  child: ReactFiberNode | null;
  sibling: ReactFiberNode | null;
  return: ReactFiberNode | null;
}

const CONTEXT_PROVIDER_TAG = 10;

function rootFiberFromContainer(container: Element): ReactFiberNode | null {
  const target = container.firstElementChild ?? container;
  const key = Object.getOwnPropertyNames(target).find(
    (prop) =>
      prop.startsWith("__reactFiber$") || prop.startsWith("__reactContainer$"),
  );
  if (key === undefined) return null;
  const value: unknown = Reflect.get(target, key);
  if (typeof value !== "object" || value === null) return null;
  let cursor = value as ReactFiberNode;
  while (cursor.return !== null) {
    cursor = cursor.return;
  }
  return cursor;
}

function countContextProviders(container: Element): number {
  const root = rootFiberFromContainer(container);
  if (root === null) return 0;
  let count = 0;
  const stack: ReactFiberNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) continue;
    if (node.tag === CONTEXT_PROVIDER_TAG) count += 1;
    if (node.sibling !== null) stack.push(node.sibling);
    if (node.child !== null) stack.push(node.child);
  }
  return count;
}

afterEach(cleanup);

describe("TooltipProvider deduplication", () => {
  it("skips mounting nested Radix providers when already inside a TooltipProvider", () => {
    const single = render(
      <TooltipProvider delayDuration={0}>
        <span>leaf</span>
      </TooltipProvider>,
    );
    const baselineProviders = countContextProviders(single.container);
    single.unmount();

    const nested = render(
      <TooltipProvider delayDuration={0}>
        <TooltipProvider delayDuration={250}>
          <TooltipProvider delayDuration={300}>
            <TooltipProvider delayDuration={200}>
              <span>leaf</span>
            </TooltipProvider>
          </TooltipProvider>
        </TooltipProvider>
      </TooltipProvider>,
    );
    const nestedProviders = countContextProviders(nested.container);

    expect(baselineProviders).toBeGreaterThan(0);
    expect(nestedProviders).toBe(baselineProviders);
  });

  it("renders tooltips cleanly standalone without an ancestor TooltipProvider", async () => {
    render(
      <ResourceActionButton
        label="Refresh item"
        icon="Refresh"
        onClick={() => {}}
      />,
    );

    const button = screen.getByRole("button", { name: "Refresh item" });
    fireEvent.keyDown(document.body, { key: "Tab" });
    fireEvent.focus(button);

    await waitFor(() => {
      expect(screen.getAllByRole("tooltip")[0]?.textContent?.trim()).toBe(
        "Refresh item",
      );
    });
  });

  it("shares the outer TooltipProvider delay when nested", async () => {
    render(
      <TooltipProvider delayDuration={0}>
        <TooltipProvider delayDuration={5000}>
          <Tooltip>
            <TooltipTrigger>Hover me</TooltipTrigger>
            <TooltipContent>Nested tip</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </TooltipProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Hover me" });
    fireEvent.pointerDown(document.body, { pointerType: "mouse" });
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });

    await waitFor(() => {
      expect(screen.getAllByRole("tooltip")[0]?.textContent?.trim()).toBe(
        "Nested tip",
      );
    });
  });
});
