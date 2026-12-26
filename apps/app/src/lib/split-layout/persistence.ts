import { MAX_PANES, countPanes, listPanes } from "./ops";
import type {
  LayoutNode,
  PaneContent,
  PaneNode,
  SplitLayout,
  SplitNode,
} from "./types";

export const SPLIT_LAYOUT_SCHEMA_VERSION = 1;
export const SPLIT_LAYOUT_STORAGE_KEY = "bb.splitLayout";

const SEARCH_PATTERN = /^\?[^#]*$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) return false;
  }
  return true;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function parsePaneContent(value: unknown): PaneContent | null {
  if (!isPlainRecord(value)) return null;
  const kind = value.kind;
  switch (kind) {
    case "thread": {
      if (!hasOnlyKeys(value, ["kind", "projectId", "threadId"])) return null;
      if (
        !isNonEmptyString(value.projectId) ||
        !isNonEmptyString(value.threadId)
      ) {
        return null;
      }
      return {
        kind: "thread",
        projectId: value.projectId,
        threadId: value.threadId,
      };
    }
    case "new-thread": {
      if (!hasOnlyKeys(value, ["kind"])) return null;
      return { kind: "new-thread" };
    }
    case "plugin-panel": {
      if (
        !hasOnlyKeys(value, [
          "kind",
          "pluginId",
          "panelPath",
          "subPath",
          "search",
        ])
      ) {
        return null;
      }
      if (
        !isNonEmptyString(value.pluginId) ||
        !isNonEmptyString(value.panelPath) ||
        typeof value.subPath !== "string"
      ) {
        return null;
      }
      const search = value.search;
      if (
        search !== undefined &&
        (typeof search !== "string" || !SEARCH_PATTERN.test(search))
      ) {
        return null;
      }
      return search === undefined
        ? {
            kind: "plugin-panel",
            pluginId: value.pluginId,
            panelPath: value.panelPath,
            subPath: value.subPath,
          }
        : {
            kind: "plugin-panel",
            pluginId: value.pluginId,
            panelPath: value.panelPath,
            subPath: value.subPath,
            search,
          };
    }
    case "plugin-detail": {
      if (!hasOnlyKeys(value, ["kind", "pluginId"])) return null;
      if (!isNonEmptyString(value.pluginId)) return null;
      return { kind: "plugin-detail", pluginId: value.pluginId };
    }
    default:
      return null;
  }
}

function parsePaneNode(value: Record<string, unknown>): PaneNode | null {
  if (!hasOnlyKeys(value, ["type", "paneId", "content"])) return null;
  if (!isNonEmptyString(value.paneId)) return null;
  const content = parsePaneContent(value.content);
  if (content === null) return null;
  return { type: "pane", paneId: value.paneId, content };
}

function parseSplitNode(value: Record<string, unknown>): SplitNode | null {
  if (!hasOnlyKeys(value, ["type", "dir", "sizes", "children"])) return null;
  const dir = value.dir;
  if (dir !== "row" && dir !== "col") return null;
  if (!Array.isArray(value.sizes) || !Array.isArray(value.children)) {
    return null;
  }
  if (
    value.children.length < 2 ||
    value.sizes.length !== value.children.length
  ) {
    return null;
  }
  const sizes: number[] = [];
  let total = 0;
  for (const size of value.sizes) {
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
      return null;
    }
    sizes.push(size);
    total += size;
  }
  if (Math.abs(total - 1) > 1e-9) return null;
  const children: LayoutNode[] = [];
  for (const child of value.children) {
    const parsedChild = parseLayoutNode(child);
    if (parsedChild === null) return null;
    children.push(parsedChild);
  }
  return { type: "split", dir, sizes, children };
}

function parseLayoutNode(value: unknown): LayoutNode | null {
  if (!isPlainRecord(value)) return null;
  if (value.type === "pane") return parsePaneNode(value);
  if (value.type === "split") return parseSplitNode(value);
  return null;
}

function parseSplitLayout(value: unknown): SplitLayout | null {
  if (!isPlainRecord(value)) return null;
  if (!hasOnlyKeys(value, ["root", "focusedPaneId"])) return null;
  if (!isNonEmptyString(value.focusedPaneId)) return null;
  const root = parseLayoutNode(value.root);
  if (root === null) return null;
  const panes = listPanes(root);
  if (countPanes(root) > MAX_PANES) return null;
  if (!panes.some((pane) => pane.paneId === value.focusedPaneId)) return null;
  if (new Set(panes.map((pane) => pane.paneId)).size !== panes.length) {
    return null;
  }
  return { root, focusedPaneId: value.focusedPaneId };
}

function parseStoredSplitLayout(value: unknown): SplitLayout | null {
  if (!isPlainRecord(value)) return null;
  if (!hasOnlyKeys(value, ["version", "layout"])) return null;
  if (value.version !== SPLIT_LAYOUT_SCHEMA_VERSION) return null;
  return parseSplitLayout(value.layout);
}

export function serializeSplitLayout(layout: SplitLayout): string {
  return JSON.stringify({ version: SPLIT_LAYOUT_SCHEMA_VERSION, layout });
}

export function deserializeSplitLayout(
  storedValue: string | null,
): SplitLayout | null {
  if (storedValue === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(storedValue);
    return parseStoredSplitLayout(parsed);
  } catch {
    return null;
  }
}
