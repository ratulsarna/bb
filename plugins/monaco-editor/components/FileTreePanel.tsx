import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { observeSharedResize } from "@/lib/shared-resize-observer";
import {
  ancestorsOf,
  buildTree,
  filterTree,
  flattenVisibleTree,
  type FlatEntry,
  type FlatVisibleRow,
  type TreeNode,
  absoluteTreePath,
} from "../lib/file-tree.js";
import { copy } from "../lib/editor-commands.js";
import {
  clampTreeHeight,
  readStoredTreeHeight,
  storeTreeHeight,
} from "../lib/file-tree-height.js";
import { ContextMenu, type ContextMenuState } from "./ContextMenu.js";
import { cn } from "@/lib/utils";
import { isNonImeKey } from "@/lib/ime-keyboard";

export interface FileTreePanelProps {
  entries: readonly FlatEntry[];
  root: string;
  isLoading: boolean;
  error: string | null;
  truncated: boolean;
  activePath: string;
  background: string | null;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}

const INDENT_PER_LEVEL_PX = 12;
const ROW_HEIGHT_PX = 24;
const HEADER_HEIGHT_PX = 36;
const OVERSCAN_ROWS = 8;

export function FileTreePanel({
  background,
  entries,
  root,
  isLoading,
  error,
  truncated,
  activePath,
  onOpenFile,
  onClose,
}: FileTreePanelProps) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(ancestorsOf(activePath)),
  );
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pendingFocusPathRef = useRef<string | null>(null);
  const pendingScrollPathRef = useRef<string | null>(
    activePath === "" ? null : activePath,
  );
  const [scrollTop, setScrollTop] = useState(0);
  const [measuredViewportHeight, setMeasuredViewportHeight] = useState(0);
  const [height, setHeight] = useState(readStoredTreeHeight);
  const heightRef = useRef(height);
  heightRef.current = height;
  const requestedHeightRef = useRef(height);
  const dragStartHeightRef = useRef<number | null>(null);

  const availableHeight = (): number =>
    panelRef.current?.parentElement?.clientHeight ?? window.innerHeight;

  const applyHeight = (requested: number) => {
    requestedHeightRef.current = requested;
    setHeight(clampTreeHeight(requested, availableHeight()));
  };

  const startResize = () => {
    dragStartHeightRef.current = heightRef.current;
  };

  const resizeBy = (deltaY: number) => {
    applyHeight((dragStartHeightRef.current ?? heightRef.current) + deltaY);
  };

  const commitHeight = () => {
    dragStartHeightRef.current = null;
    storeTreeHeight(heightRef.current);
  };

  useLayoutEffect(() => {
    const parent = panelRef.current?.parentElement;
    if (parent === null || parent === undefined) return;
    const readFit = () =>
      clampTreeHeight(requestedHeightRef.current, parent.clientHeight);
    const applyFit = (next: number) => {
      if (next !== heightRef.current) setHeight(next);
    };
    applyFit(readFit());
    return observeSharedResize(parent, { read: readFit, write: applyFit });
  }, []);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const readViewport = (entry?: ResizeObserverEntry) => {
      const observed = entry?.contentRect?.height;
      if (observed !== undefined && observed > 0) return observed;
      return scroller.clientHeight;
    };
    const applyViewport = (next: number) => {
      if (next > 0) {
        setMeasuredViewportHeight((current) =>
          current === next ? current : next,
        );
      }
    };
    applyViewport(readViewport());
    return observeSharedResize(scroller, {
      read: readViewport,
      write: applyViewport,
    });
  }, []);

  const openMenu = (event: React.MouseEvent, node: TreeNode) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          label: "Copy absolute path",
          onSelect: () =>
            void copy(
              absoluteTreePath(root, node.path),
              "Absolute path copied",
            ),
        },
        {
          label: "Copy relative path",
          onSelect: () => void copy(node.path, "Relative path copied"),
        },
        {
          label: "Copy filename",
          onSelect: () => void copy(node.name, "Filename copied"),
        },
      ],
    });
  };

  const tree = useMemo(() => buildTree(entries), [entries]);
  const filtered = useMemo(
    () => filterTree(tree, deferredQuery),
    [tree, deferredQuery],
  );

  useEffect(() => {
    setExpanded((current) => {
      const ancestors = ancestorsOf(activePath);
      if (ancestors.every((ancestor) => current.has(ancestor))) return current;
      const next = new Set(current);
      for (const ancestor of ancestors) next.add(ancestor);
      return next;
    });
  }, [activePath]);

  useEffect(() => {
    pendingScrollPathRef.current = activePath === "" ? null : activePath;
  }, [activePath, entries.length]);

  const effectiveExpanded = useMemo(() => {
    if (filtered.expand.size === 0) return expanded;
    const next = new Set(expanded);
    for (const path of filtered.expand) next.add(path);
    return next;
  }, [expanded, filtered.expand]);

  const visibleRows = useMemo(
    () => flattenVisibleTree(filtered.nodes, effectiveExpanded),
    [filtered.nodes, effectiveExpanded],
  );

  const viewportHeight =
    measuredViewportHeight > 0
      ? measuredViewportHeight
      : Math.max(ROW_HEIGHT_PX, height - HEADER_HEIGHT_PX);
  const totalHeight = visibleRows.length * ROW_HEIGHT_PX;
  const maxScrollTop = Math.max(0, totalHeight - viewportHeight);
  const effectiveScrollTop = Math.min(scrollTop, maxScrollTop);
  const firstVisibleIndex = Math.floor(effectiveScrollTop / ROW_HEIGHT_PX);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT_PX);
  const startIndex = Math.max(0, firstVisibleIndex - OVERSCAN_ROWS);
  const endIndex = Math.min(
    visibleRows.length,
    firstVisibleIndex + visibleCount + OVERSCAN_ROWS,
  );
  const windowedRows = visibleRows.slice(startIndex, endIndex);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller !== null && scroller.scrollTop > maxScrollTop) {
      scroller.scrollTop = maxScrollTop;
      setScrollTop(maxScrollTop);
    }
  }, [maxScrollTop]);

  const scrollIndexIntoView = useCallback((index: number) => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const rowTop = index * ROW_HEIGHT_PX;
    const rowBottom = rowTop + ROW_HEIGHT_PX;
    const currentTop = scroller.scrollTop;
    const currentViewport =
      scroller.clientHeight > 0
        ? scroller.clientHeight
        : Math.max(ROW_HEIGHT_PX, heightRef.current - HEADER_HEIGHT_PX);
    if (rowTop < currentTop) {
      scroller.scrollTop = rowTop;
      setScrollTop(rowTop);
    } else if (rowBottom > currentTop + currentViewport) {
      const nextTop = Math.max(0, rowBottom - currentViewport);
      scroller.scrollTop = nextTop;
      setScrollTop(nextTop);
    }
  }, []);

  useEffect(() => {
    const targetPath = pendingScrollPathRef.current;
    if (targetPath === null) return;
    const activeIndex = visibleRows.findIndex(
      (row) => row.node.kind === "file" && row.node.path === targetPath,
    );
    if (activeIndex === -1) return;
    pendingScrollPathRef.current = null;
    scrollIndexIntoView(activeIndex);
  }, [activePath, entries.length, scrollIndexIntoView, visibleRows]);

  useLayoutEffect(() => {
    const pendingPath = pendingFocusPathRef.current;
    if (pendingPath === null) return;
    const button = rowButtonsRef.current.get(pendingPath);
    if (button !== undefined) {
      pendingFocusPathRef.current = null;
      button.focus();
    }
  }, [endIndex, startIndex, visibleRows]);

  const registerRowButton = useCallback(
    (path: string, node: HTMLButtonElement | null) => {
      if (node === null) rowButtonsRef.current.delete(path);
      else rowButtonsRef.current.set(path, node);
    },
    [],
  );

  const toggle = useCallback((path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const focusRowAt = useCallback(
    (index: number) => {
      const target = visibleRows[index];
      if (target === undefined) return;
      scrollIndexIntoView(index);
      const button = rowButtonsRef.current.get(target.node.path);
      if (button !== undefined) {
        pendingFocusPathRef.current = null;
        button.focus();
      } else {
        pendingFocusPathRef.current = target.node.path;
      }
    },
    [scrollIndexIntoView, visibleRows],
  );

  const handleRowKeyDown = useCallback(
    (
      event: React.KeyboardEvent<HTMLButtonElement>,
      row: FlatVisibleRow,
      rowIndex: number,
    ) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusRowAt(rowIndex + 1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusRowAt(rowIndex - 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        focusRowAt(0);
      } else if (event.key === "End") {
        event.preventDefault();
        focusRowAt(visibleRows.length - 1);
      } else if (event.key === "ArrowRight") {
        if (row.node.kind !== "directory") return;
        event.preventDefault();
        if (!row.isOpen) {
          toggle(row.node.path);
        } else {
          const nextRow = visibleRows[rowIndex + 1];
          if (nextRow !== undefined && nextRow.level > row.level) {
            focusRowAt(rowIndex + 1);
          }
        }
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        if (row.node.kind === "directory" && row.isOpen) {
          toggle(row.node.path);
        } else if (row.level > 0) {
          for (let index = rowIndex - 1; index >= 0; index -= 1) {
            if (visibleRows[index]!.level === row.level - 1) {
              focusRowAt(index);
              break;
            }
          }
        }
      }
    },
    [focusRowAt, toggle, visibleRows],
  );

  return (
    <div
      ref={panelRef}
      style={{
        height,
        ...(background === null ? {} : { backgroundColor: background }),
      }}
      className={cn(
        "flex shrink-0 flex-col",
        background === null && "bg-surface-recessed",
      )}
    >
      <div className="flex h-9 shrink-0 items-center gap-1.5 bg-surface-raised px-4">
        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (!isNonImeKey(event, "Escape")) return;
            event.stopPropagation();
            if (query !== "") setQuery("");
            else onClose();
          }}
          placeholder="Filter files…"
          aria-label="Filter files"
          spellCheck={false}
          className={cn(
            "h-6 min-w-0 flex-1 rounded-sm bg-state-hover px-2 text-sm text-foreground",
            "placeholder:text-muted-foreground",
            "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
          )}
        />
        <button
          type="button"
          onClick={onClose}
          title="Hide files"
          aria-label="Hide files"
          className={cn(
            "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md",
            "text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground",
            "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
          )}
        >
          <svg viewBox="0 0 24 24" fill="none" className="size-3.5" aria-hidden>
            <path
              d="M18 6L6 18M6 6l12 12"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
      <div
        ref={scrollRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-y-auto pb-1"
      >
        {error !== null ? (
          <Message tone="error">{error}</Message>
        ) : isLoading ? (
          <Message>Loading files…</Message>
        ) : visibleRows.length === 0 ? (
          <Message>
            {deferredQuery.trim() === ""
              ? "No files"
              : `No files match “${deferredQuery}”`}
          </Message>
        ) : (
          <div style={{ height: totalHeight, position: "relative" }}>
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${startIndex * ROW_HEIGHT_PX}px)`,
              }}
            >
              <VirtualRows
                activePath={activePath}
                onContextMenu={openMenu}
                onKeyDown={handleRowKeyDown}
                onOpenFile={onOpenFile}
                onToggle={toggle}
                registerRowButton={registerRowButton}
                rows={windowedRows}
                startIndex={startIndex}
              />
            </div>
          </div>
        )}
        {truncated && error === null ? (
          <Message>
            Showing the first {entries.length.toLocaleString()} entries; this
            project is larger.
          </Message>
        ) : null}
      </div>
      <ContextMenu state={menu} onClose={() => setMenu(null)} />
      <ResizeHandle
        onResize={resizeBy}
        onResizeEnd={commitHeight}
        onResizeStart={startResize}
      />
    </div>
  );
}

function ResizeHandle({
  onResize,
  onResizeEnd,
  onResizeStart,
}: {
  onResize: (deltaY: number) => void;
  onResizeEnd: () => void;
  onResizeStart: () => void;
}) {
  const dividerRef = useRef<HTMLDivElement | null>(null);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    const startY = event.clientY;
    const divider = dividerRef.current;
    if (divider !== null) divider.dataset.dragging = "true";
    onResizeStart();
    target.setPointerCapture(pointerId);

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      onResize(moveEvent.clientY - startY);
    };
    const finish = (finishEvent: PointerEvent) => {
      if (finishEvent.pointerId !== pointerId) return;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      if (target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
      if (divider !== null) delete divider.dataset.dragging;
      onResizeEnd();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
  };

  return (
    <div
      ref={dividerRef}
      role="separator"
      aria-label="Resize the file tree"
      aria-orientation="horizontal"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "ArrowUp") onResize(-KEYBOARD_RESIZE_STEP_PX);
        else if (event.key === "ArrowDown") onResize(KEYBOARD_RESIZE_STEP_PX);
        else return;
        event.preventDefault();
        onResizeEnd();
      }}
      className={cn(
        "relative z-10 h-px shrink-0 cursor-row-resize bg-border transition-colors",
        "hover:bg-ring/40 data-[dragging]:bg-ring/40",
        "focus-visible:bg-ring focus-visible:outline-none",
      )}
    >
      <div
        aria-hidden
        onPointerDown={handlePointerDown}
        className="absolute -top-1.5 left-0 h-3 w-full cursor-row-resize touch-none bg-transparent"
      />
    </div>
  );
}

const KEYBOARD_RESIZE_STEP_PX = 24;

function VirtualRows({
  activePath,
  onContextMenu,
  onKeyDown,
  onOpenFile,
  onToggle,
  registerRowButton,
  rows,
  startIndex,
}: {
  activePath: string;
  onContextMenu: (event: React.MouseEvent, node: TreeNode) => void;
  onKeyDown: (
    event: React.KeyboardEvent<HTMLButtonElement>,
    row: FlatVisibleRow,
    rowIndex: number,
  ) => void;
  onOpenFile: (path: string) => void;
  onToggle: (path: string) => void;
  registerRowButton: (path: string, node: HTMLButtonElement | null) => void;
  rows: readonly FlatVisibleRow[];
  startIndex: number;
}) {
  return (
    <>
      {rows.map((row, offset) => {
        const { node, level, isOpen } = row;
        const isDirectory = node.kind === "directory";
        const isActive = !isDirectory && node.path === activePath;
        const rowIndex = startIndex + offset;
        return (
          <button
            key={node.path}
            type="button"
            ref={(element) => registerRowButton(node.path, element)}
            onClick={() =>
              isDirectory ? onToggle(node.path) : onOpenFile(node.path)
            }
            onKeyDown={(event) => onKeyDown(event, row, rowIndex)}
            onContextMenu={(event) => onContextMenu(event, node)}
            title={node.path}
            aria-expanded={isDirectory ? isOpen : undefined}
            aria-current={isActive ? "true" : undefined}
            style={{ paddingLeft: 8 + level * INDENT_PER_LEVEL_PX }}
            className={cn(
              "flex h-6 w-full cursor-pointer items-center gap-1 pr-2 text-left text-sm",
              "hover:bg-state-hover",
              isActive
                ? "bg-state-hover font-medium text-file-accent"
                : "text-foreground",
            )}
          >
            <span className="flex size-3 shrink-0 items-center justify-center text-subtle-foreground">
              {isDirectory ? <Chevron isOpen={isOpen} /> : null}
            </span>
            <span className="truncate">{node.name}</span>
          </button>
        );
      })}
    </>
  );
}

function Chevron({ isOpen }: { isOpen: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3 transition-transform", isOpen && "rotate-90")}
      aria-hidden
    >
      <path
        d="M9 6l6 6-6 6"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Message({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: "error";
}) {
  return (
    <p
      className={cn(
        "px-3 py-2 text-sm",
        tone === "error" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}
