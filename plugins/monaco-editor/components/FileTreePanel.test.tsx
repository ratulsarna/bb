// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FlatEntry } from "../lib/file-tree.js";
import { FileTreePanel } from "./FileTreePanel.js";

afterEach(cleanup);

function makeLargeEntries(count: number): FlatEntry[] {
  const entries: FlatEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    const group = String(Math.floor(index / 50)).padStart(3, "0");
    const file = String(index).padStart(5, "0");
    entries.push({ path: `pkg-${group}/alpha-${file}.ts`, kind: "file" });
  }
  return entries;
}

function rowButtons(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.getAttribute("aria-label") !== "Hide files",
  );
}

describe("FileTreePanel virtualization", () => {
  it("mounts a bounded window of rows when filtering 10,000 files and updates on scroll", () => {
    const entries = makeLargeEntries(10_000);
    const { container } = render(
      <FileTreePanel
        activePath=""
        background={null}
        entries={entries}
        error={null}
        isLoading={false}
        onClose={() => {}}
        onOpenFile={() => {}}
        root="/repo"
        truncated={false}
      />,
    );

    const input = screen.getByLabelText("Filter files");
    fireEvent.change(input, { target: { value: "a" } });

    const initialRows = rowButtons(container);
    expect(initialRows.length).toBeGreaterThan(0);
    expect(initialRows.length).toBeLessThan(50);
    expect(initialRows[0]!.getAttribute("title")).toBe("pkg-000");

    const scroller =
      container.querySelector<HTMLDivElement>(".overflow-y-auto")!;
    scroller.scrollTop = 24 * 500;
    fireEvent.scroll(scroller);

    const scrolledRows = rowButtons(container);
    expect(scrolledRows.length).toBeGreaterThan(0);
    expect(scrolledRows.length).toBeLessThan(50);
    expect(
      scrolledRows.map((button) => button.getAttribute("title")),
    ).not.toContain("pkg-000");
  });

  it("expands and collapses directories and reports file selection", () => {
    const onOpenFile = vi.fn();
    const entries: FlatEntry[] = [
      { path: "src/index.ts", kind: "file" },
      { path: "src/utils/math.ts", kind: "file" },
      { path: "README.md", kind: "file" },
    ];
    render(
      <FileTreePanel
        activePath="README.md"
        background={null}
        entries={entries}
        error={null}
        isLoading={false}
        onClose={() => {}}
        onOpenFile={onOpenFile}
        root="/repo"
        truncated={false}
      />,
    );

    const srcButton = screen.getByRole("button", { name: "src" });
    expect(srcButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "index.ts" })).toBeNull();

    fireEvent.click(srcButton);
    expect(srcButton.getAttribute("aria-expanded")).toBe("true");
    const indexButton = screen.getByRole("button", { name: "index.ts" });
    fireEvent.click(indexButton);
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("src/index.ts");

    fireEvent.click(srcButton);
    expect(srcButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "index.ts" })).toBeNull();
  });

  it("scrolls a distant active file into the virtual window and supports keyboard navigation", () => {
    const entries = makeLargeEntries(500);
    const deepActivePath = "pkg-008/alpha-00420.ts";
    const { container } = render(
      <FileTreePanel
        activePath={deepActivePath}
        background={null}
        entries={entries}
        error={null}
        isLoading={false}
        onClose={() => {}}
        onOpenFile={() => {}}
        root="/repo"
        truncated={false}
      />,
    );

    const scroller =
      container.querySelector<HTMLDivElement>(".overflow-y-auto")!;
    expect(scroller.scrollTop).toBeGreaterThan(0);
    const activeButton = screen.getByRole("button", {
      name: "alpha-00420.ts",
    });
    expect(activeButton.getAttribute("aria-current")).toBe("true");

    activeButton.focus();
    fireEvent.keyDown(activeButton, { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("title")).toBe(
      "pkg-008/alpha-00421.ts",
    );

    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement?.getAttribute("title")).toBe("pkg-000");

    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");

    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
  });
});
