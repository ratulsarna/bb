import { useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { isPromptDraftEmpty, parsePromptDraftStorage } from "@bb/client-core";
import type { ThreadListEntry } from "@bb/domain";
import type {
  SidebarBootstrapResponse,
  SidebarThreadSubtreeResponse,
} from "@bb/server-contract";
import type { PluginSidebarChildTreesState } from "@get-bb/plugin-sdk";
import { apiClient } from "@/lib/api-server";
import { request } from "@/lib/api";
import {
  SIDEBAR_NAVIGATION_QUERY_KEY,
  sidebarNavigationQueryKey,
} from "@/hooks/queries/query-keys";
import { readCompactSidebarNavigation } from "@/hooks/queries/compact-sidebar-pages";

const MAX_EXPANDED_SIDEBAR_THREAD_IDS = 200;
const PROMPT_DRAFT_STORAGE_PREFIX = "bb.promptbox.contents-";
const PROMPT_DRAFT_STORAGE_SUFFIX = "-3";
const NON_THREAD_DRAFT_PREFIXES = [
  "automation-edit-",
  "plugin-draft-",
  "plugin-follow-up-",
];
const EMPTY_CHILD_COUNTS: Readonly<Record<string, number>> = Object.freeze({});
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function extractThreadIdFromDraftStorageKey(key: string): string | null {
  if (
    !key.startsWith(PROMPT_DRAFT_STORAGE_PREFIX) ||
    !key.endsWith(PROMPT_DRAFT_STORAGE_SUFFIX)
  ) {
    return null;
  }
  const middle = key.slice(
    PROMPT_DRAFT_STORAGE_PREFIX.length,
    key.length - PROMPT_DRAFT_STORAGE_SUFFIX.length,
  );
  if (
    middle.length === 0 ||
    middle === "draft" ||
    NON_THREAD_DRAFT_PREFIXES.some((prefix) => middle.startsWith(prefix))
  ) {
    return null;
  }
  const threadMarkerIndex = middle.indexOf("-thr_");
  const separatorIndex =
    threadMarkerIndex !== -1 ? threadMarkerIndex : middle.indexOf("-");
  if (separatorIndex <= 0 || separatorIndex >= middle.length - 1) {
    return null;
  }
  try {
    const threadId = decodeURIComponent(
      middle.slice(separatorIndex + 1),
    ).trim();
    return threadId.length > 0 ? threadId : null;
  } catch {
    return null;
  }
}

export function collectSavedPromptDraftThreadIds(): string[] {
  if (typeof window === "undefined") return [];
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return [];
  }
  const threadIds: string[] = [];
  const seen = new Set<string>();
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null) continue;
      const threadId = extractThreadIdFromDraftStorageKey(key);
      if (threadId === null || seen.has(threadId)) continue;
      const rawValue = storage.getItem(key);
      if (rawValue === null) continue;
      if (isPromptDraftEmpty(parsePromptDraftStorage(rawValue))) continue;
      seen.add(threadId);
      threadIds.push(threadId);
      if (threadIds.length >= MAX_EXPANDED_SIDEBAR_THREAD_IDS) break;
    }
  } catch {
    return threadIds;
  }
  return threadIds;
}

function isSidebarBootstrapData(
  value: unknown,
): value is SidebarBootstrapResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "projects" in value &&
    "personalProject" in value &&
    Array.isArray((value as SidebarBootstrapResponse).projects)
  );
}

export function mergeSidebarSubtreeIntoBootstrap(
  navigation: SidebarBootstrapResponse,
  subtreeThreads: readonly ThreadListEntry[],
): SidebarBootstrapResponse {
  if (subtreeThreads.length === 0) return navigation;
  const incomingByProject = new Map<string, Map<string, ThreadListEntry>>();
  for (const thread of subtreeThreads) {
    let projectMap = incomingByProject.get(thread.projectId);
    if (projectMap === undefined) {
      projectMap = new Map();
      incomingByProject.set(thread.projectId, projectMap);
    }
    projectMap.set(thread.id, thread);
  }
  const mergeProject = (
    project: SidebarBootstrapResponse["personalProject"],
  ) => {
    const incoming = incomingByProject.get(project.id);
    if (incoming === undefined || incoming.size === 0) return project;
    const remaining = new Map(incoming);
    let changed = false;
    const updated = project.threads.map((existing) => {
      const replacement = remaining.get(existing.id);
      if (replacement === undefined) return existing;
      remaining.delete(existing.id);
      changed = true;
      return replacement;
    });
    if (remaining.size > 0) {
      changed = true;
      updated.push(...remaining.values());
    }
    return changed ? { ...project, threads: updated } : project;
  };
  let anyChanged = false;
  const nextProjects = navigation.projects.map((project) => {
    const merged = mergeProject(project);
    if (merged !== project) anyChanged = true;
    return merged;
  });
  const nextPersonal = mergeProject(navigation.personalProject);
  if (nextPersonal !== navigation.personalProject) anyChanged = true;
  if (!anyChanged) return navigation;
  return {
    ...navigation,
    projects: nextProjects,
    personalProject: nextPersonal,
  };
}

function readSidebarChildCounts(
  queryClient: QueryClient,
): Readonly<Record<string, number>> {
  const full = queryClient.getQueryData<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  );
  if (full?.childCounts !== undefined) {
    return full.childCounts;
  }
  const compact = readCompactSidebarNavigation(queryClient);
  if (compact?.childCounts !== undefined) {
    return compact.childCounts;
  }
  return EMPTY_CHILD_COUNTS;
}

interface SidebarChildTreeStore {
  getExpandedIds(): string[];
  isLoaded(threadId: string): boolean;
  loadSubtree(
    threadId: string,
    options?: { includeAncestors?: boolean },
  ): Promise<string | null>;
  getSnapshot(): PluginSidebarChildTreesState;
  subscribe(listener: () => void): () => void;
}

function createSidebarChildTreeStore(
  queryClient: QueryClient,
): SidebarChildTreeStore {
  const expandedRootIds: string[] = [];
  const expandedSet = new Set<string>();
  let loadedRootIds: ReadonlySet<string> = EMPTY_STRING_SET;
  let loadingRootIds: ReadonlySet<string> = EMPTY_STRING_SET;
  const inFlightByKey = new Map<string, Promise<string | null>>();
  const listeners = new Set<() => void>();
  let unsubscribeQueryCache: (() => void) | null = null;
  let lastChildCounts: Readonly<Record<string, number>> = EMPTY_CHILD_COUNTS;

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const rememberExpanded = (rootThreadId: string) => {
    if (expandedSet.has(rootThreadId)) return;
    expandedSet.add(rootThreadId);
    expandedRootIds.push(rootThreadId);
    if (expandedRootIds.length > MAX_EXPANDED_SIDEBAR_THREAD_IDS) {
      const evicted = expandedRootIds.shift();
      if (evicted !== undefined) expandedSet.delete(evicted);
    }
  };

  const loadSubtree = (
    threadId: string,
    options?: { includeAncestors?: boolean },
  ): Promise<string | null> => {
    const includeAncestors = options?.includeAncestors === true;
    const key = includeAncestors ? `ancestors:${threadId}` : threadId;
    const existing = inFlightByKey.get(key);
    if (existing !== undefined) return existing;

    const nextLoading = new Set(loadingRootIds);
    nextLoading.add(threadId);
    loadingRootIds = nextLoading;
    rebuildSnapshot();
    notify();

    const promise = request<SidebarThreadSubtreeResponse>(
      apiClient.threads[":id"]["sidebar-subtree"].$get({
        param: { id: threadId },
        query: includeAncestors ? { ancestors: "true" } : {},
      }),
    )
      .then((response) => {
        for (const [queryKey, data] of queryClient.getQueriesData({
          queryKey: sidebarNavigationQueryKey(),
        })) {
          if (!isSidebarBootstrapData(data)) continue;
          const merged = mergeSidebarSubtreeIntoBootstrap(
            data,
            response.threads,
          );
          if (merged !== data) {
            queryClient.setQueryData<SidebarBootstrapResponse>(
              queryKey,
              merged,
            );
          }
        }
        rememberExpanded(response.rootThreadId);
        const nextLoaded = new Set(loadedRootIds);
        nextLoaded.add(response.rootThreadId);
        nextLoaded.add(threadId);
        for (const thread of response.threads) {
          nextLoaded.add(thread.id);
        }
        loadedRootIds = nextLoaded;
        return response.rootThreadId;
      })
      .catch(() => null)
      .finally(() => {
        inFlightByKey.delete(key);
        const nextLoadingAfter = new Set(loadingRootIds);
        nextLoadingAfter.delete(threadId);
        loadingRootIds =
          nextLoadingAfter.size === 0 ? EMPTY_STRING_SET : nextLoadingAfter;
        rebuildSnapshot();
        notify();
      });

    inFlightByKey.set(key, promise);
    return promise;
  };

  let snapshot: PluginSidebarChildTreesState = {
    childCounts: lastChildCounts,
    loadedRootIds,
    loadingRootIds,
    loadSubtree,
  };

  const rebuildSnapshot = () => {
    const nextCounts = readSidebarChildCounts(queryClient);
    if (
      nextCounts === snapshot.childCounts &&
      loadedRootIds === snapshot.loadedRootIds &&
      loadingRootIds === snapshot.loadingRootIds
    ) {
      return false;
    }
    lastChildCounts = nextCounts;
    snapshot = {
      childCounts: nextCounts,
      loadedRootIds,
      loadingRootIds,
      loadSubtree,
    };
    return true;
  };

  const connect = () => {
    if (unsubscribeQueryCache !== null) return;
    rebuildSnapshot();
    unsubscribeQueryCache = queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] !== SIDEBAR_NAVIGATION_QUERY_KEY) return;
      if (rebuildSnapshot()) {
        notify();
      }
    });
  };

  const disconnectIfIdle = () => {
    if (listeners.size > 0) return;
    unsubscribeQueryCache?.();
    unsubscribeQueryCache = null;
  };

  return {
    getExpandedIds: () => [...expandedRootIds],
    isLoaded: (threadId) => loadedRootIds.has(threadId),
    loadSubtree,
    getSnapshot() {
      if (unsubscribeQueryCache === null) {
        rebuildSnapshot();
      }
      return snapshot;
    },
    subscribe(listener) {
      connect();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        disconnectIfIdle();
      };
    },
  };
}

const storesByQueryClient = new WeakMap<QueryClient, SidebarChildTreeStore>();

function sidebarChildTreeStoreFor(
  queryClient: QueryClient,
): SidebarChildTreeStore {
  let store = storesByQueryClient.get(queryClient);
  if (store === undefined) {
    store = createSidebarChildTreeStore(queryClient);
    storesByQueryClient.set(queryClient, store);
  }
  return store;
}

export function getExpandedSidebarThreadIds(
  queryClient: QueryClient,
): string[] {
  return sidebarChildTreeStoreFor(queryClient).getExpandedIds();
}

export function isSidebarSubtreeLoaded(
  queryClient: QueryClient,
  threadId: string,
): boolean {
  return sidebarChildTreeStoreFor(queryClient).isLoaded(threadId);
}

export function hasUnloadedSidebarChildren(
  queryClient: QueryClient,
  navigation: SidebarBootstrapResponse | undefined,
): boolean {
  const childCounts = navigation?.childCounts;
  if (childCounts === undefined) return false;
  for (const [parentId, count] of Object.entries(childCounts)) {
    if (count > 0 && !isSidebarSubtreeLoaded(queryClient, parentId)) {
      return true;
    }
  }
  return false;
}

export function loadSidebarThreadSubtree(
  queryClient: QueryClient,
  threadId: string,
  options?: { includeAncestors?: boolean },
): Promise<string | null> {
  return sidebarChildTreeStoreFor(queryClient).loadSubtree(threadId, options);
}

export function useSidebarChildTrees(): PluginSidebarChildTreesState {
  const queryClient = useQueryClient();
  const store = sidebarChildTreeStoreFor(queryClient);
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}
