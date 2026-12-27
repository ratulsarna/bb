// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { POINTER_COARSE_QUERY } from "@bb/shared-ui/hooks/use-pointer-coarse";
import type {
  DiffFileContentsResult,
  RequestDiffFileContents,
} from "@bb/shared-ui/git-diff/card-body";
import type { DiffFileEntry } from "../../contract.js";
import { DiffFileCard, type DiffFileCardProps } from "./DiffFileCard.js";
import { makeDiffFileEntry } from "./diff-file-fixtures.js";

function findDiffView() {
  return screen.findByTestId("bb-diff");
}

function hasFullFileContents(): boolean {
  return (
    screen
      .getByTestId("bb-diff")
      .getAttribute("data-has-full-file-contents") === "true"
  );
}

const MODIFIED_PATCH = [
  "diff --git a/src/file.ts b/src/file.ts",
  "index 1111111..2222222 100644",
  "--- a/src/file.ts",
  "+++ b/src/file.ts",
  "@@ -2,3 +2,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " const c = 4;",
  "",
].join("\n");

const OLD_FILE_CONTENTS = [
  "// header",
  "const a = 1;",
  "const b = 2;",
  "const c = 4;",
  "// footer",
  "",
].join("\n");
const NEW_FILE_CONTENTS = OLD_FILE_CONTENTS.replace(
  "const b = 2;",
  "const b = 3;",
);

const RENAMED_PATCH = [
  "diff --git a/src/old-file.ts b/src/file.ts",
  "similarity index 80%",
  "rename from src/old-file.ts",
  "rename to src/file.ts",
  "index 1111111..2222222 100644",
  "--- a/src/old-file.ts",
  "+++ b/src/file.ts",
  "@@ -2,3 +2,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " const c = 4;",
  "",
].join("\n");

const SVG_PATCH = [
  "diff --git a/assets/icon.svg b/assets/icon.svg",
  "index 1111111..2222222 100644",
  "--- a/assets/icon.svg",
  "+++ b/assets/icon.svg",
  "@@ -1 +1 @@",
  '-<svg viewBox="0 0 10 10"><rect width="4" height="4" /></svg>',
  '+<svg viewBox="0 0 10 10"><rect width="8" height="8" /></svg>',
  "",
].join("\n");

const OLD_SVG_CONTENTS =
  '<svg viewBox="0 0 10 10"><rect width="4" height="4" /></svg>\n';
const NEW_SVG_CONTENTS =
  '<svg viewBox="0 0 10 10"><rect width="8" height="8" /></svg>\n';

const ADDED_PATCH = [
  "diff --git a/src/new.ts b/src/new.ts",
  "new file mode 100644",
  "index 0000000..2222222",
  "--- /dev/null",
  "+++ b/src/new.ts",
  "@@ -0,0 +1,2 @@",
  "+const a = 1;",
  "+const b = 2;",
  "",
].join("\n");

function buildEntry(overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  return makeDiffFileEntry({
    additions: 1,
    deletions: 1,
    ...overrides,
  });
}

function textResult(contents: string, name: string): DiffFileContentsResult {
  return { kind: "text", file: { name, contents } };
}

function stubPointer(kind: "coarse" | "fine") {
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: kind === "coarse" && query === POINTER_COARSE_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function cardProps(
  entry: DiffFileEntry,
  patch: string,
  onRequestFileContents: RequestDiffFileContents,
): DiffFileCardProps {
  return {
    ignoreWhitespace: false,
    isViewed: false,
    isViewedDisabled: false,
    onViewedChange: () => {},
    entry,
    presentation: {
      view: "unified",
      overflow: "scroll",
      showLineNumbers: true,
    },
    isCollapsed: false,
    onToggleCollapsed: () => {},
    patchState: { status: "loaded", patch, truncated: false },
    onLoadPatch: () => {},
    onRetry: () => {},
    onRequestFileContents,
  };
}

function renderModifiedCard(
  onRequestFileContents: RequestDiffFileContents,
  entryPath?: string,
) {
  renderSlot(
    { component: DiffFileCard },
    cardProps(
      buildEntry(entryPath === undefined ? {} : { path: entryPath }),
      MODIFIED_PATCH,
      onRequestFileContents,
    ),
  );
}

describe("DiffFileCard context expansion", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class IntersectionObserverMock {
        readonly thresholds = [0];
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders a modified text diff from the patch alone on coarse pointers and fetches contents only on demand", async () => {
    stubPointer("coarse");
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(
      async (path, side) =>
        textResult(
          side === "old" ? OLD_FILE_CONTENTS : NEW_FILE_CONTENTS,
          path,
        ),
    );

    renderModifiedCard(onRequestFileContents);

    await findDiffView();
    const expandButton = await screen.findByRole("button", {
      name: "Expand context",
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(onRequestFileContents).not.toHaveBeenCalled();
    expect(hasFullFileContents()).toBe(false);

    fireEvent.click(expandButton);
    fireEvent.click(expandButton);

    await waitFor(() => {
      expect(onRequestFileContents).toHaveBeenCalledTimes(2);
    });
    expect(onRequestFileContents).toHaveBeenCalledWith("src/file.ts", "old");
    expect(onRequestFileContents).toHaveBeenCalledWith("src/file.ts", "new");
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Expand context" }),
      ).toBeNull();
    });
    expect(hasFullFileContents()).toBe(true);
  });

  it("renders a modified text diff from the patch alone on fine pointers without idle prefetching and fetches contents only on demand", async () => {
    stubPointer("fine");
    const idleCallbacks: IdleRequestCallback[] = [];
    vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
      idleCallbacks.push(callback);
      return idleCallbacks.length;
    });
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(
      async (path, side) =>
        textResult(
          side === "old" ? OLD_FILE_CONTENTS : NEW_FILE_CONTENTS,
          path,
        ),
    );

    renderModifiedCard(onRequestFileContents);

    await findDiffView();
    const expandButton = await screen.findByRole("button", {
      name: "Expand context",
    });
    for (const callback of idleCallbacks) {
      callback({ didTimeout: false, timeRemaining: () => 50 });
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(idleCallbacks).toHaveLength(0);
    expect(onRequestFileContents).not.toHaveBeenCalled();
    expect(hasFullFileContents()).toBe(false);

    fireEvent.click(expandButton);
    fireEvent.click(expandButton);

    await waitFor(() => {
      expect(onRequestFileContents).toHaveBeenCalledTimes(2);
    });
    expect(onRequestFileContents).toHaveBeenCalledWith("src/file.ts", "old");
    expect(onRequestFileContents).toHaveBeenCalledWith("src/file.ts", "new");
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Expand context" }),
      ).toBeNull();
    });
    expect(hasFullFileContents()).toBe(true);
  });

  it("defers renamed diff file content fetches until Expand context is clicked on fine pointers", async () => {
    stubPointer("fine");
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(
      async (path, side) =>
        textResult(
          side === "old" ? OLD_FILE_CONTENTS : NEW_FILE_CONTENTS,
          path,
        ),
    );

    renderSlot(
      { component: DiffFileCard },
      cardProps(
        buildEntry({
          path: "src/file.ts",
          previousPath: "src/old-file.ts",
          changeKind: "renamed",
        }),
        RENAMED_PATCH,
        onRequestFileContents,
      ),
    );

    await findDiffView();
    const expandButton = await screen.findByRole("button", {
      name: "Expand context",
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(onRequestFileContents).not.toHaveBeenCalled();
    expect(hasFullFileContents()).toBe(false);

    fireEvent.click(expandButton);
    fireEvent.click(expandButton);

    await waitFor(() => {
      expect(onRequestFileContents).toHaveBeenCalledTimes(2);
    });
    expect(onRequestFileContents).toHaveBeenCalledWith(
      "src/old-file.ts",
      "old",
    );
    expect(onRequestFileContents).toHaveBeenCalledWith("src/file.ts", "new");
    await waitFor(() => expect(hasFullFileContents()).toBe(true));
  });

  it("asks for a labelled repo file by its listed path, not the path inside the patch", async () => {
    stubPointer("fine");
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(
      async (path, side) =>
        textResult(
          side === "old" ? OLD_FILE_CONTENTS : NEW_FILE_CONTENTS,
          path,
        ),
    );

    renderModifiedCard(onRequestFileContents, "api/src/file.ts");

    const expandButton = await screen.findByRole("button", {
      name: "Expand context",
    });
    expect(onRequestFileContents).not.toHaveBeenCalled();

    fireEvent.click(expandButton);
    fireEvent.click(expandButton);

    await waitFor(() => {
      expect(onRequestFileContents).toHaveBeenCalledTimes(2);
    });
    expect(onRequestFileContents).toHaveBeenCalledWith(
      "api/src/file.ts",
      "old",
    );
    expect(onRequestFileContents).toHaveBeenCalledWith(
      "api/src/file.ts",
      "new",
    );
    await waitFor(() => expect(hasFullFileContents()).toBe(true));
  });

  it("offers a retry when the context fetch fails on fine pointers", async () => {
    stubPointer("fine");
    let shouldFail = true;
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(
      async (path, side) => {
        if (shouldFail) {
          throw new Error("offline");
        }
        return textResult(
          side === "old" ? OLD_FILE_CONTENTS : NEW_FILE_CONTENTS,
          path,
        );
      },
    );

    renderModifiedCard(onRequestFileContents);

    fireEvent.click(
      await screen.findByRole("button", { name: "Expand context" }),
    );
    const retryButton = await screen.findByRole("button", { name: "Retry" });
    expect(onRequestFileContents).toHaveBeenCalledTimes(2);

    shouldFail = false;
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(onRequestFileContents).toHaveBeenCalledTimes(4);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });
    expect(hasFullFileContents()).toBe(true);
  });

  it("still loads SVG file contents for preview and preserves raw SVG diff mode", async () => {
    stubPointer("fine");
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(
      async (path, side) =>
        textResult(side === "old" ? OLD_SVG_CONTENTS : NEW_SVG_CONTENTS, path),
    );

    renderSlot(
      { component: DiffFileCard },
      cardProps(
        buildEntry({ path: "assets/icon.svg" }),
        SVG_PATCH,
        onRequestFileContents,
      ),
    );

    await waitFor(() => {
      expect(onRequestFileContents).toHaveBeenCalledTimes(2);
    });
    const rawToggle = await screen.findByRole("button", {
      name: "Show raw SVG diff for assets/icon.svg",
    });
    fireEvent.click(rawToggle);
    await findDiffView();
    expect(hasFullFileContents()).toBe(true);
  });

  it("offers a retry when the context fetch fails", async () => {
    stubPointer("coarse");
    let shouldFail = true;
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(
      async (path, side) => {
        if (shouldFail) {
          throw new Error("offline");
        }
        return textResult(
          side === "old" ? OLD_FILE_CONTENTS : NEW_FILE_CONTENTS,
          path,
        );
      },
    );

    renderModifiedCard(onRequestFileContents);

    fireEvent.click(
      await screen.findByRole("button", { name: "Expand context" }),
    );
    const retryButton = await screen.findByRole("button", { name: "Retry" });
    expect(onRequestFileContents).toHaveBeenCalledTimes(2);

    shouldFail = false;
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(onRequestFileContents).toHaveBeenCalledTimes(4);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });
  });

  it("never fetches contents for an added file, whose patch already carries every line", async () => {
    stubPointer("fine");
    const onRequestFileContents = vi.fn<RequestDiffFileContents>(async (path) =>
      textResult("const a = 1;\nconst b = 2;\n", path),
    );

    renderSlot(
      { component: DiffFileCard },
      cardProps(
        buildEntry({
          path: "src/new.ts",
          changeKind: "added",
          additions: 2,
          deletions: 0,
        }),
        ADDED_PATCH,
        onRequestFileContents,
      ),
    );

    await findDiffView();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(onRequestFileContents).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Expand context" })).toBeNull();
  });
});
