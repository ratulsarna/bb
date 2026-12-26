import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSidebarScrollArea } from "../ui/sidebar.js";
import {
  encodeSidebarWindowedNavigationEntries,
  SIDEBAR_WINDOWED_NAV_ATTRIBUTE,
  type SidebarWindowedNavigationEntry,
} from "./sidebarThreadShortcuts.js";
import { observeSharedResize } from "@/lib/shared-resize-observer";

const WINDOW_VIEWPORT_MARGIN_PX = 240;
const DEFAULT_ROW_HEIGHT_PX = 30;
const LINEAR_SCAN_THRESHOLD = 32;
const MAX_CACHED_PLACEHOLDER_STYLES = 256;

interface MeasuredItemHeight {
  height: number;
  rows: number;
}

interface SidebarWindowedItemsProps {
  itemKeys: readonly string[];
  focusItemKey?: string;
  estimateRows: (index: number) => number;
  alwaysMountedKeys?: ReadonlySet<string>;
  getNavigationEntries?: (
    index: number,
  ) => readonly SidebarWindowedNavigationEntry[];
  renderItem: (index: number) => ReactNode;
}

const EMPTY_KEY_SET: ReadonlySet<string> = new Set();
const placeholderStyleCache = new Map<number, { readonly height: number }>();

function getPlaceholderStyle(height: number): { readonly height: number } {
  const existing = placeholderStyleCache.get(height);
  if (existing !== undefined) {
    return existing;
  }
  const style = { height };
  if (placeholderStyleCache.size < MAX_CACHED_PLACEHOLDER_STYLES) {
    placeholderStyleCache.set(height, style);
  }
  return style;
}

function areStringArraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function encodeNavigationAttribute(
  entries: readonly SidebarWindowedNavigationEntry[] | undefined,
): string | undefined {
  if (!entries || entries.length === 0) return undefined;
  if (entries.length === 1) {
    const entry = entries[0]!;
    return `${entry.threadId}:${entry.projectId}`;
  }
  return encodeSidebarWindowedNavigationEntries(entries);
}

function createIndexedRowCache(
  estimateRows: (index: number) => number,
): (index: number) => number {
  const cache = new Map<number, number>();
  return (index: number) => {
    const cached = cache.get(index);
    if (cached !== undefined) return cached;
    const rows = Math.max(1, estimateRows(index));
    cache.set(index, rows);
    return rows;
  };
}

function createIndexedNavCache(
  getNavigationEntries:
    | ((index: number) => readonly SidebarWindowedNavigationEntry[])
    | undefined,
): ((index: number) => string | undefined) | null {
  if (!getNavigationEntries) return null;
  const cache = new Map<number, string | undefined>();
  return (index: number) => {
    if (cache.has(index)) return cache.get(index);
    const value = encodeNavigationAttribute(getNavigationEntries(index));
    cache.set(index, value);
    return value;
  };
}

function hasLayoutBox(rect: DOMRectReadOnly): boolean {
  return rect.width > 0 || rect.height > 0;
}

function collectVisibleKeysInViewport(
  itemKeys: readonly string[],
  wrapperByKey: ReadonlyMap<string, HTMLDivElement>,
  alreadyRealized: ReadonlySet<string>,
  viewportTop: number,
  viewportBottom: number,
): Set<string> {
  const promoted = new Set<string>();
  const count = itemKeys.length;
  if (count === 0) return promoted;

  if (count <= LINEAR_SCAN_THRESHOLD) {
    for (let index = 0; index < count; index += 1) {
      const key = itemKeys[index]!;
      if (alreadyRealized.has(key)) continue;
      const element = wrapperByKey.get(key);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (rect.bottom >= viewportTop && rect.top <= viewportBottom) {
        promoted.add(key);
      }
    }
    return promoted;
  }

  const rectAt = (index: number): DOMRect | null => {
    const element = wrapperByKey.get(itemKeys[index]!);
    return element ? element.getBoundingClientRect() : null;
  };

  const firstRect = rectAt(0);
  if (
    firstRect !== null &&
    hasLayoutBox(firstRect) &&
    firstRect.top > viewportBottom
  ) {
    return promoted;
  }

  let startIndex = 0;
  if (
    firstRect === null ||
    !hasLayoutBox(firstRect) ||
    firstRect.bottom < viewportTop
  ) {
    const lastRect = rectAt(count - 1);
    if (
      lastRect !== null &&
      hasLayoutBox(lastRect) &&
      lastRect.bottom < viewportTop
    ) {
      return promoted;
    }
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const midRect = rectAt(mid);
      if (
        midRect !== null &&
        hasLayoutBox(midRect) &&
        midRect.bottom < viewportTop
      ) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    startIndex = low;
  }

  for (let index = startIndex; index < count; index += 1) {
    const key = itemKeys[index]!;
    const rect = index === 0 && firstRect !== null ? firstRect : rectAt(index);
    if (rect === null) continue;
    if (hasLayoutBox(rect) && rect.top > viewportBottom) {
      break;
    }
    if (
      !alreadyRealized.has(key) &&
      rect.bottom >= viewportTop &&
      rect.top <= viewportBottom
    ) {
      promoted.add(key);
    }
  }

  return promoted;
}

interface SidebarWindowedRowProps {
  wrapperRef: (node: HTMLDivElement | null) => void;
  isRealized: boolean;
  navigationValue: string | undefined;
  style: { readonly height: number } | undefined;
  children: ReactNode;
}

const SidebarWindowedRow = memo(function SidebarWindowedRow({
  wrapperRef,
  isRealized,
  navigationValue,
  style,
  children,
}: SidebarWindowedRowProps) {
  return (
    <div
      ref={wrapperRef}
      data-sidebar-windowed-item=""
      {...(!isRealized && navigationValue !== undefined
        ? { [SIDEBAR_WINDOWED_NAV_ATTRIBUTE]: navigationValue }
        : undefined)}
      style={isRealized ? undefined : style}
    >
      {isRealized ? children : null}
    </div>
  );
});

function mergeRealizedKeys(
  previous: ReadonlySet<string>,
  {
    add,
    remove,
    retain,
  }: {
    add?: ReadonlySet<string> | readonly string[];
    remove?: ReadonlySet<string> | readonly string[];
    retain?: ReadonlySet<string>;
  },
): ReadonlySet<string> {
  let next: Set<string> | null = null;
  const current = () => next ?? previous;
  if (retain) {
    for (const key of previous) {
      if (!retain.has(key)) {
        next ??= new Set(previous);
        next.delete(key);
      }
    }
  }
  for (const key of remove ?? EMPTY_KEY_SET) {
    if (current().has(key)) {
      next ??= new Set(previous);
      next.delete(key);
    }
  }
  for (const key of add ?? EMPTY_KEY_SET) {
    if (!current().has(key)) {
      next ??= new Set(previous);
      next.add(key);
    }
  }
  return next ?? previous;
}

export function SidebarWindowedItems({
  itemKeys,
  focusItemKey,
  estimateRows,
  alwaysMountedKeys = EMPTY_KEY_SET,
  getNavigationEntries,
  renderItem,
}: SidebarWindowedItemsProps) {
  const scrollArea = useSidebarScrollArea();
  const windowingEnabled = itemKeys.length > 0 && scrollArea.kind === "sidebar";
  const scrollElement =
    scrollArea.kind === "sidebar" ? scrollArea.element : null;

  const [realizedKeys, setRealizedKeys] =
    useState<ReadonlySet<string>>(EMPTY_KEY_SET);
  const realizedKeysRef = useRef(realizedKeys);
  realizedKeysRef.current = realizedKeys;
  const measuredHeightsRef = useRef(new Map<string, MeasuredItemHeight>());
  const rowHeightRef = useRef(DEFAULT_ROW_HEIGHT_PX);
  const wrapperByKeyRef = useRef(new Map<string, HTMLDivElement>());
  const keyByWrapperRef = useRef(new Map<Element, string>());
  const wrapperRefCallbacksRef = useRef(
    new Map<string, (node: HTMLDivElement | null) => void>(),
  );
  const observerRef = useRef<IntersectionObserver | null>(null);
  const alwaysMountedKeysRef = useRef(alwaysMountedKeys);
  alwaysMountedKeysRef.current = alwaysMountedKeys;
  const rowsByKeyRef = useRef(new Map<string, number>());
  const hasPreviousKeysRef = useRef(false);

  const [keyState, setKeyState] = useState<{
    keys: readonly string[];
    revision: number;
  }>(() => ({ keys: itemKeys, revision: 0 }));
  let keysRevision = keyState.revision;
  if (!areStringArraysEqual(keyState.keys, itemKeys)) {
    keysRevision = keyState.revision + 1;
    setKeyState({ keys: itemKeys, revision: keysRevision });
  }

  const getCachedEstimatedRows = useMemo(
    () => createIndexedRowCache(estimateRows),
    // oxlint-disable-next-line react/exhaustive-deps
    [estimateRows, keysRevision],
  );
  const getCachedNavigationValue = useMemo(
    () => createIndexedNavCache(getNavigationEntries),
    // oxlint-disable-next-line react/exhaustive-deps
    [getNavigationEntries, keysRevision],
  );

  useLayoutEffect(() => {
    if (!focusItemKey) return;
    const wrapper = wrapperByKeyRef.current.get(focusItemKey);
    const target = wrapper?.querySelector<HTMLElement>(
      "a[data-sidebar-thread-id], button[aria-expanded]",
    );
    target?.focus();
  }, [focusItemKey]);

  const getWrapperRefCallback = useCallback((key: string) => {
    const callbacks = wrapperRefCallbacksRef.current;
    let callback = callbacks.get(key);
    if (!callback) {
      callback = (node: HTMLDivElement | null) => {
        const previous = wrapperByKeyRef.current.get(key);
        if (previous && previous !== node) {
          keyByWrapperRef.current.delete(previous);
          observerRef.current?.unobserve(previous);
        }
        if (node) {
          wrapperByKeyRef.current.set(key, node);
          keyByWrapperRef.current.set(node, key);
          observerRef.current?.observe(node);
        } else {
          wrapperByKeyRef.current.delete(key);
        }
      };
      callbacks.set(key, callback);
    }
    return callback;
  }, []);

  const recordMeasuredHeight = useCallback((key: string, height: number) => {
    if (height <= 0) {
      return;
    }
    const rows = rowsByKeyRef.current.get(key) ?? 0;
    measuredHeightsRef.current.set(key, { height, rows });
    if (rows > 0) {
      const perRow = height / rows;
      if (perRow >= 20 && perRow <= 80) {
        rowHeightRef.current = perRow;
      }
    }
  }, []);

  useLayoutEffect(() => {
    if (!windowingEnabled) {
      hasPreviousKeysRef.current = false;
      setRealizedKeys((previous) =>
        previous.size > 0 ? EMPTY_KEY_SET : previous,
      );
      return;
    }

    const hadPreviousKeys = hasPreviousKeysRef.current;
    hasPreviousKeysRef.current = true;
    const keySet =
      hadPreviousKeys || realizedKeysRef.current.size > 0
        ? new Set(itemKeys)
        : undefined;
    if (keySet !== undefined && hadPreviousKeys) {
      for (const staleMap of [
        measuredHeightsRef.current,
        rowsByKeyRef.current,
        wrapperRefCallbacksRef.current,
      ] as const) {
        for (const key of staleMap.keys()) {
          if (!keySet.has(key)) {
            staleMap.delete(key);
          }
        }
      }
    }

    if (scrollElement === null) {
      return;
    }
    const promoteAll = typeof IntersectionObserver === "undefined";

    let promoted: Set<string>;
    if (promoteAll) {
      promoted = new Set(itemKeys);
    } else if (scrollElement.clientHeight > 0) {
      const viewport = scrollElement.getBoundingClientRect();
      const viewportTop = viewport.top - WINDOW_VIEWPORT_MARGIN_PX;
      const viewportBottom = viewport.bottom + WINDOW_VIEWPORT_MARGIN_PX;
      promoted = collectVisibleKeysInViewport(
        itemKeys,
        wrapperByKeyRef.current,
        realizedKeysRef.current,
        viewportTop,
        viewportBottom,
      );
    } else {
      promoted = new Set<string>();
    }

    setRealizedKeys((previous) =>
      mergeRealizedKeys(previous, { add: promoted, retain: keySet }),
    );

    const observer = observerRef.current;
    if (observer) {
      for (const element of wrapperByKeyRef.current.values()) {
        observer.observe(element);
      }
    }
    // oxlint-disable-next-line react/exhaustive-deps
  }, [windowingEnabled, keysRevision, scrollElement]);

  useEffect(() => {
    if (
      !windowingEnabled ||
      scrollElement === null ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    let observer: IntersectionObserver | null = null;
    let unobserveSize: (() => void) | null = null;

    const connect = () => {
      if (observer || scrollElement.clientHeight === 0) {
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          const intended = new Map<string, boolean>();
          for (const entry of entries) {
            const key = keyByWrapperRef.current.get(entry.target);
            if (key === undefined) {
              continue;
            }
            if (entry.isIntersecting) {
              intended.set(key, true);
            } else if (
              !alwaysMountedKeysRef.current.has(key) &&
              hasLayoutBox(entry.boundingClientRect)
            ) {
              intended.set(key, false);
              recordMeasuredHeight(key, entry.boundingClientRect.height);
            }
          }
          if (intended.size === 0) {
            return;
          }
          const entering: string[] = [];
          const leaving: string[] = [];
          for (const [key, isEntering] of intended) {
            (isEntering ? entering : leaving).push(key);
          }
          startTransition(() =>
            setRealizedKeys((previous) =>
              mergeRealizedKeys(previous, { add: entering, remove: leaving }),
            ),
          );
        },
        {
          root: scrollElement,
          rootMargin: `${WINDOW_VIEWPORT_MARGIN_PX}px 0px`,
        },
      );
      observerRef.current = observer;
      for (const element of wrapperByKeyRef.current.values()) {
        observer.observe(element);
      }
      unobserveSize?.();
      unobserveSize = null;
    };

    connect();
    if (!observer && typeof ResizeObserver !== "undefined") {
      unobserveSize = observeSharedResize(scrollElement, {
        read: () => scrollElement.clientHeight,
        write: () => connect(),
      });
    }

    return () => {
      unobserveSize?.();
      observerRef.current = null;
      observer?.disconnect();
    };
  }, [windowingEnabled, scrollElement, recordMeasuredHeight]);

  return (
    <>
      {itemKeys.map((key, index) => {
        const isRealized =
          !windowingEnabled ||
          realizedKeys.has(key) ||
          alwaysMountedKeys.has(key) ||
          focusItemKey === key;
        const rows = getCachedEstimatedRows(index);
        rowsByKeyRef.current.set(key, rows);
        let placeholderStyle: { readonly height: number } | undefined;
        let navigationValue: string | undefined;
        if (!isRealized) {
          const measured = measuredHeightsRef.current.get(key);
          const placeholderHeight =
            measured && measured.rows === rows
              ? measured.height
              : rows * rowHeightRef.current;
          placeholderStyle = getPlaceholderStyle(placeholderHeight);
          if (getCachedNavigationValue !== null) {
            navigationValue = getCachedNavigationValue(index);
          }
        }
        return (
          <SidebarWindowedRow
            key={key}
            wrapperRef={getWrapperRefCallback(key)}
            isRealized={isRealized}
            navigationValue={navigationValue}
            style={placeholderStyle}
          >
            {isRealized ? renderItem(index) : null}
          </SidebarWindowedRow>
        );
      })}
    </>
  );
}
