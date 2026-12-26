import { createContext, useContext } from "react";
import type { SidebarThread } from "../model/sidebar-thread.js";

export interface SidebarChildTreesContextValue {
  childCounts: Readonly<Record<string, number>>;
  loadingRootIds: ReadonlySet<string>;
}

const EMPTY_CHILD_COUNTS: Readonly<Record<string, number>> = Object.freeze({});
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

export const DEFAULT_SIDEBAR_CHILD_TREES_CONTEXT: SidebarChildTreesContextValue =
  {
    childCounts: EMPTY_CHILD_COUNTS,
    loadingRootIds: EMPTY_STRING_SET,
  };

export const SidebarChildTreesContext =
  createContext<SidebarChildTreesContextValue>(
    DEFAULT_SIDEBAR_CHILD_TREES_CONTEXT,
  );

export function useSidebarChildTreesContext(): SidebarChildTreesContextValue {
  return useContext(SidebarChildTreesContext);
}

export function findUnloadedParentThreadIds({
  threads,
  effectivePinnedThreadIds,
  childCounts,
  loadedRootIds,
}: {
  threads: readonly SidebarThread[];
  effectivePinnedThreadIds: ReadonlySet<string>;
  childCounts: Readonly<Record<string, number>>;
  loadedRootIds: ReadonlySet<string>;
}): Set<string> {
  const entries = Object.entries(childCounts);
  if (entries.length === 0) return new Set();
  const visibleThreads = threads.filter((thread) => !thread.isHidden);
  const byId = new Map(visibleThreads.map((thread) => [thread.id, thread]));
  const childrenByParent = new Map<string, SidebarThread[]>();
  for (const thread of visibleThreads) {
    if (thread.parentThreadId === null || !byId.has(thread.parentThreadId)) {
      continue;
    }
    const bucket = childrenByParent.get(thread.parentThreadId);
    if (bucket === undefined) {
      childrenByParent.set(thread.parentThreadId, [thread]);
    } else {
      bucket.push(thread);
    }
  }
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const countLoadedDescendants = (id: string): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const inPinned = effectivePinnedThreadIds.has(id);
    let total = 0;
    for (const child of childrenByParent.get(id) ?? []) {
      if (!inPinned && effectivePinnedThreadIds.has(child.id)) continue;
      if (visiting.has(child.id)) continue;
      total += 1 + countLoadedDescendants(child.id);
    }
    visiting.delete(id);
    memo.set(id, total);
    return total;
  };
  const unloaded = new Set<string>();
  for (const [threadId, expectedCount] of entries) {
    if (expectedCount <= 0 || loadedRootIds.has(threadId)) continue;
    if (!byId.has(threadId)) continue;
    if (countLoadedDescendants(threadId) < expectedCount) {
      unloaded.add(threadId);
    }
  }
  return unloaded;
}
