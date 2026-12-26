import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  QueryObserver,
  useQuery,
  useQueryClient,
  type DefaultError,
  type UseQueryOptions,
  useMutation,
  useMutationState,
  replaceEqualDeep,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

import { tick } from "./clock.js";
import {
  recordKeyedRead,
  registerKeyedView,
  type KeyedCollection,
  type KeyedView,
} from "./keyed-store.js";
import {
  beginOptimisticMutation,
  subscribeOptimisticQuery,
  getTaggedReadData,
  getTaggedReadDataForQuery,
  markTaggedQueryMeta,
  commitTaggedReadReceipt,
  taggedStructuralSharing,
  type OptimisticUpdate,
} from "./optimistic.js";
export {
  beginOptimisticMutation,
  optimisticKeyedUpdate,
  optimisticQueryUpdate,
  type KeyedOptimisticUpdate,
  type OptimisticUpdate,
  type TaggedOptimisticUpdate,
} from "./optimistic.js";
export {
  KeyedCollection,
  confirmKeyedEntity,
  insertKeyedEntry,
  keyedEntities,
  readKeyedEntity,
  registerKeyedViews,
  writeKeyedEntity,
  type KeyedView,
  type KeyedViewSlot,
} from "./keyed-store.js";

export function useTaggedQuery<
  QueryData = unknown,
  Error = DefaultError,
  Data = QueryData,
  Key extends QueryKey = QueryKey,
>(options: UseQueryOptions<QueryData, Error, Data, Key>, client?: QueryClient) {
  const queryClient = useQueryClient(client);
  const result = useQuery(options, queryClient);
  const query = queryClient
    .getQueryCache()
    .get(queryClient.defaultQueryOptions(options).queryHash);
  const subscribed = options.subscribed !== false;
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribed ? subscribeOptimisticQuery(query, listener) : () => {},
    [query, subscribed],
  );
  const snapshot = useCallback(() => query?.state.data, [query]);
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return result;
}

export interface TaggedQueryRegistration<Data> {
  scope: string;
  tagsOf(data: Data): readonly string[];
  onInvalidate?(data: Data | undefined, tags: readonly string[] | null): void;
}

export interface TaggedMutationOutcome<Result> {
  result: Result;
  invalidated: readonly string[];
}

const registrations = new WeakMap<object, TaggedQueryRegistration<unknown>>();
const reads = new WeakMap<object, { tags: Set<string>; restart: boolean }>();

interface ScopeTagIndex {
  allQueries: Set<Query>;
  byTag: Map<string, Set<Query>>;
  noDataQueries: Set<Query>;
  pendingReadQueries: Set<Query>;
}

interface IndexedQueryRecord {
  scope: string;
  data: unknown;
  hasData: boolean;
  tags: Set<string>;
}

interface ClientTagIndex {
  scopes: Map<string, ScopeTagIndex>;
  records: Map<Query, IndexedQueryRecord>;
}

const tagIndexes = new WeakMap<QueryClient, ClientTagIndex>();

function getOrCreateScopeIndex(
  index: ClientTagIndex,
  scope: string,
): ScopeTagIndex {
  let scopeIndex = index.scopes.get(scope);
  if (scopeIndex === undefined) {
    scopeIndex = {
      allQueries: new Set(),
      byTag: new Map(),
      noDataQueries: new Set(),
      pendingReadQueries: new Set(),
    };
    index.scopes.set(scope, scopeIndex);
  }
  return scopeIndex;
}

function cleanupScopeIfEmpty(
  index: ClientTagIndex,
  scope: string,
  scopeIndex: ScopeTagIndex,
): void {
  if (
    scopeIndex.allQueries.size === 0 &&
    scopeIndex.pendingReadQueries.size === 0
  ) {
    index.scopes.delete(scope);
  }
}

function addQueryTag(
  scopeIndex: ScopeTagIndex,
  tag: string,
  query: Query,
): void {
  let queries = scopeIndex.byTag.get(tag);
  if (queries === undefined) {
    queries = new Set();
    scopeIndex.byTag.set(tag, queries);
  }
  queries.add(query);
}

function removeQueryTag(
  scopeIndex: ScopeTagIndex,
  tag: string,
  query: Query,
): void {
  const queries = scopeIndex.byTag.get(tag);
  if (queries === undefined) return;
  queries.delete(query);
  if (queries.size === 0) scopeIndex.byTag.delete(tag);
}

function removeQueryFromIndex(index: ClientTagIndex, query: Query): void {
  const record = index.records.get(query);
  if (record === undefined) return;
  index.records.delete(query);
  const scopeIndex = index.scopes.get(record.scope);
  if (scopeIndex === undefined) return;
  scopeIndex.allQueries.delete(query);
  scopeIndex.noDataQueries.delete(query);
  scopeIndex.pendingReadQueries.delete(query);
  for (const tag of record.tags) removeQueryTag(scopeIndex, tag, query);
  cleanupScopeIfEmpty(index, record.scope, scopeIndex);
}

function syncQueryInIndex(index: ClientTagIndex, query: Query): void {
  const registration = registrationOf(query);
  if (registration === undefined) {
    removeQueryFromIndex(index, query);
    return;
  }
  const data = getTaggedReadDataForQuery(query);
  const hasData = data !== undefined;
  const existing = index.records.get(query);
  if (
    existing !== undefined &&
    existing.scope === registration.scope &&
    existing.hasData === hasData &&
    Object.is(existing.data, data)
  ) {
    return;
  }
  const scopeChanged =
    existing !== undefined && existing.scope !== registration.scope;
  if (scopeChanged) removeQueryFromIndex(index, query);
  const scopeIndex = getOrCreateScopeIndex(index, registration.scope);
  if (existing === undefined || scopeChanged) {
    const nextTags = hasData
      ? new Set(registration.tagsOf(data))
      : new Set<string>();
    scopeIndex.allQueries.add(query);
    if (!hasData) scopeIndex.noDataQueries.add(query);
    else for (const tag of nextTags) addQueryTag(scopeIndex, tag, query);
    if (reads.has(query)) scopeIndex.pendingReadQueries.add(query);
    index.records.set(query, {
      scope: registration.scope,
      data,
      hasData,
      tags: nextTags,
    });
    return;
  }
  if (existing.hasData && !hasData) {
    for (const tag of existing.tags) removeQueryTag(scopeIndex, tag, query);
    existing.tags.clear();
    scopeIndex.noDataQueries.add(query);
  } else if (!existing.hasData && hasData) {
    scopeIndex.noDataQueries.delete(query);
    const nextTags = new Set(registration.tagsOf(data));
    for (const tag of nextTags) addQueryTag(scopeIndex, tag, query);
    existing.tags = nextTags;
  } else {
    const nextTags = new Set(registration.tagsOf(data));
    for (const tag of existing.tags) {
      if (!nextTags.has(tag)) removeQueryTag(scopeIndex, tag, query);
    }
    for (const tag of nextTags) {
      if (!existing.tags.has(tag)) addQueryTag(scopeIndex, tag, query);
    }
    existing.tags = nextTags;
  }
  existing.data = data;
  existing.hasData = hasData;
}

function ensureTagIndex(client: QueryClient): ClientTagIndex {
  const existing = tagIndexes.get(client);
  if (existing !== undefined) return existing;
  const index: ClientTagIndex = {
    scopes: new Map(),
    records: new Map(),
  };
  tagIndexes.set(client, index);
  for (const query of client.getQueryCache().getAll()) {
    syncQueryInIndex(index, query);
  }
  client.getQueryCache().subscribe((event) => {
    if (event.type === "removed") {
      removeQueryFromIndex(index, event.query);
      return;
    }
    if (
      event.type === "added" ||
      event.type === "updated" ||
      event.type === "observerAdded" ||
      event.type === "observerOptionsUpdated"
    ) {
      syncQueryInIndex(index, event.query);
    }
  });
  return index;
}

export function taggedQueryOptions<Data>(
  client: QueryClient,
  queryKey: QueryKey,
  registration: TaggedQueryRegistration<Data>,
) {
  ensureTagIndex(client);
  const meta = {};
  markTaggedQueryMeta(meta);
  registrations.set(meta, {
    scope: registration.scope,
    tagsOf: (data) => registration.tagsOf(data as Data),
    onInvalidate: (data, tags) =>
      registration.onInvalidate?.(data as Data | undefined, tags),
  });
  return {
    meta,
    structuralSharing: (previous: unknown, next: unknown) =>
      taggedStructuralSharing(client, queryKey, previous, next),
  };
}

function registrationOf(query: Query) {
  return query.meta === undefined ? undefined : registrations.get(query.meta);
}

export async function runTaggedRead<Data>(
  client: QueryClient,
  queryKey: QueryKey,
  read: () => Promise<Data>,
): Promise<Data> {
  const index = ensureTagIndex(client);
  const query = client
    .getQueryCache()
    .get(client.defaultQueryOptions({ queryKey }).queryHash);
  if (query === undefined) return read();
  const registration = registrationOf(query);
  syncQueryInIndex(index, query);
  for (;;) {
    const pending = { tags: new Set<string>(), restart: false };
    reads.set(query, pending);
    const scopeIndex =
      registration === undefined
        ? undefined
        : getOrCreateScopeIndex(index, registration.scope);
    scopeIndex?.pendingReadQueries.add(query);
    const started = tick();
    try {
      const result = await read();
      const overlap = registration
        ?.tagsOf(result)
        .some((tag) => pending.tags.has(tag));
      if (overlap) registration?.onInvalidate?.(result, [...pending.tags]);
      if (pending.restart || overlap) continue;
      commitTaggedReadReceipt(query, result, started);
      return result;
    } catch (error) {
      if (pending.restart) continue;
      throw error;
    } finally {
      if (reads.get(query) === pending) {
        reads.delete(query);
        if (scopeIndex !== undefined && registration !== undefined) {
          scopeIndex.pendingReadQueries.delete(query);
          cleanupScopeIfEmpty(index, registration.scope, scopeIndex);
        }
      }
    }
  }
}

export async function invalidateTags(
  client: QueryClient,
  scope: string,
  tags: readonly string[] | null,
): Promise<void> {
  if (tags?.length === 0) return;
  const scopeIndex = ensureTagIndex(client).scopes.get(scope);
  if (scopeIndex === undefined) return;
  const matched = new Set<Query>();
  const pendingReads: Promise<unknown>[] = [];
  if (tags === null) {
    for (const query of [...scopeIndex.allQueries]) {
      const registration = registrationOf(query);
      if (registration?.scope !== scope) continue;
      const pending = reads.get(query);
      const data = getTaggedReadDataForQuery(query);
      registration.onInvalidate?.(data, null);
      if (pending !== undefined) {
        pending.restart = true;
        if (query.isActive() && query.promise !== undefined)
          pendingReads.push(query.promise);
      }
      matched.add(query);
      if (
        pending === undefined &&
        query.isActive() &&
        query.state.fetchStatus === "fetching" &&
        query.promise !== undefined
      ) {
        const refetch = () =>
          client.invalidateQueries(
            { predicate: (candidate) => candidate === query },
            { cancelRefetch: false },
          );
        pendingReads.push(query.promise.then(refetch, refetch));
      }
    }
  } else {
    for (const tag of tags) {
      const queries = scopeIndex.byTag.get(tag);
      if (queries === undefined) continue;
      for (const query of queries) matched.add(query);
    }
    for (const query of scopeIndex.noDataQueries) {
      if (!reads.has(query)) matched.add(query);
    }
    for (const query of matched) {
      const registration = registrationOf(query);
      if (registration?.scope !== scope) {
        matched.delete(query);
        continue;
      }
      const pending = reads.get(query);
      const data = getTaggedReadDataForQuery(query);
      registration.onInvalidate?.(data, tags);
      if (pending !== undefined) {
        pending.restart = true;
        if (query.isActive() && query.promise !== undefined)
          pendingReads.push(query.promise);
      } else if (
        query.isActive() &&
        query.state.fetchStatus === "fetching" &&
        query.promise !== undefined
      ) {
        const refetch = () =>
          client.invalidateQueries(
            { predicate: (candidate) => candidate === query },
            { cancelRefetch: false },
          );
        pendingReads.push(query.promise.then(refetch, refetch));
      }
    }
    for (const query of [...scopeIndex.pendingReadQueries]) {
      if (matched.has(query)) continue;
      const pending = reads.get(query);
      if (pending === undefined) continue;
      for (const tag of tags) pending.tags.add(tag);
      if (query.isActive() && query.promise !== undefined)
        pendingReads.push(query.promise);
    }
  }
  const tasks: Promise<unknown>[] = [...pendingReads];
  if (matched.size > 0) {
    tasks.push(
      client.invalidateQueries(
        { predicate: (query) => matched.has(query) },
        { cancelRefetch: false },
      ),
    );
  }
  if (tasks.length > 0) await Promise.allSettled(tasks);
}

async function executeTaggedMutation<Result>(
  invalidate: ((tags: readonly string[]) => Promise<void>) | undefined,
  call: () => Promise<TaggedMutationOutcome<Result>>,
  prediction: ReturnType<typeof beginOptimisticMutation>,
): Promise<Result> {
  const { result, invalidated } = await call();
  prediction.accept(result);
  const refresh = async () => {
    try {
      if (invalidate !== undefined && invalidated.length > 0)
        await invalidate(invalidated);
    } finally {
      prediction.settle();
    }
  };
  void refresh().catch(() => {});
  return result;
}

export const pluginTagScope = (pluginId: string): string =>
  `plugin:${pluginId}`;

export function restartTaggedRead(query: object): void {
  const pending = reads.get(query);
  if (pending) pending.restart = true;
}

export interface UseTaggedMutationOptions<Input, Result> {
  client: QueryClient;
  invalidate?(tags: readonly string[]): Promise<void>;
  call(input: Input): Promise<TaggedMutationOutcome<Result>>;
  optimistic?(input: Input): readonly OptimisticUpdate[];
  meta?: Record<string, unknown>;
}

export function useTaggedMutation<Input, Result>({
  client,
  invalidate,
  call,
  optimistic,
  meta,
}: UseTaggedMutationOptions<Input, Result>) {
  const [owner] = useState(() => ({}));
  const predict = useRef(optimistic);
  useEffect(() => {
    predict.current = optimistic;
  }, [optimistic]);
  type Variables = {
    input: Input;
    prediction: ReturnType<typeof beginOptimisticMutation>;
  };
  const mutation = useMutation<Result, Error, Variables>(
    {
      meta: { ...meta, taggedMutationOwner: owner },
      mutationFn: ({ input, prediction }) =>
        executeTaggedMutation(invalidate, () => call(input), prediction),
    },
    client,
  );
  const pendingInputs = useMutationState(
    {
      filters: {
        status: "pending",
        predicate: (entry) => entry.options.meta?.taggedMutationOwner === owner,
      },
      select: (entry) => (entry.state.variables as Variables).input,
    },
    client,
  );
  const { mutateAsync } = mutation;
  const mutate = useCallback(
    (input: Input) => {
      const prediction = beginOptimisticMutation(
        client,
        predict.current?.(input) ?? [],
      );
      return mutateAsync({ input, prediction }).catch((error: unknown) => {
        prediction.rollback();
        throw error;
      });
    },
    [client, mutateAsync],
  );
  return {
    mutate,
    pendingInputs,
    isPending: pendingInputs.length > 0,
    error: mutation.error,
    reset: mutation.reset,
  };
}

type KeyedData<Value> = {
  result: Record<string, Value>;
  tags: string[];
  keyTags: Record<string, string[]>;
};

function hasRows(data: unknown): data is { result: object } {
  return (
    typeof data === "object" &&
    data !== null &&
    "result" in data &&
    typeof data.result === "object" &&
    data.result !== null
  );
}

const rowKey = (item: unknown) =>
  Array.isArray(item) && typeof item[0] === "string" ? item[0] : undefined;
const rowValue = (item: unknown): unknown =>
  Array.isArray(item) ? item[1] : undefined;

function keyedRowsView(
  collection: KeyedCollection<unknown>,
): KeyedView<unknown> {
  return {
    collection,
    slots: (data) =>
      hasRows(data)
        ? [{ key: "result", items: Object.entries(data.result) }]
        : undefined,
    rebuild: (data, items) =>
      hasRows(data)
        ? {
            ...data,
            result: Object.fromEntries(
              (items.get("result") ?? []).flatMap((item) => {
                const key = rowKey(item);
                return key === undefined ? [] : [[key, rowValue(item)]];
              }),
            ),
          }
        : data,
    keyOf: rowKey,
    read: (item, current, fresh) =>
      current === undefined || fresh ? rowValue(item) : current,
    write: rowValue,
    render: (item, entity) =>
      Object.is(rowValue(item), entity) ? item : [rowKey(item), entity],
  };
}

export const MAX_RETAINED_INACTIVE_KEYS = 256;

export function createTaggedKeyedQueryOwner<Value>(options: {
  client: QueryClient;
  queryKey: QueryKey;
  scope: string;
  collection: KeyedCollection<unknown>;
  read(keys: readonly string[]): Promise<KeyedData<Value>>;
  staleTime?: UseQueryOptions<KeyedData<Value>>["staleTime"];
  refetchOnWindowFocus?: UseQueryOptions<
    KeyedData<Value>
  >["refetchOnWindowFocus"];
  refetchOnReconnect?: UseQueryOptions<KeyedData<Value>>["refetchOnReconnect"];
}) {
  const {
    client,
    queryKey,
    scope,
    collection,
    read,
    staleTime,
    refetchOnWindowFocus,
    refetchOnReconnect,
  } = options;
  registerKeyedView(client, queryKey, keyedRowsView(collection));
  const keys = new Map<string, number>();
  let readingKeys = new Set<string>();
  let collecting = false;
  let missingOnly = false;
  let refreshAll = false;
  const dirtyKeys = new Set<string>();
  const inactiveKeys = new Set<string>();
  const isKept = (key: string) => keys.has(key) || inactiveKeys.has(key);
  const release = (key: string) => {
    inactiveKeys.add(key);
    for (const oldest of inactiveKeys) {
      if (inactiveKeys.size <= MAX_RETAINED_INACTIVE_KEYS) break;
      inactiveKeys.delete(oldest);
      dirtyKeys.add(oldest);
    }
  };
  const takeSubscribedKeys = (take: (subscribed: string[]) => string[]) =>
    new Promise<string[]>((resolve) => {
      queueMicrotask(() => {
        readingKeys = new Set(take([...keys.keys()]));
        collecting = false;
        resolve([...readingKeys]);
      });
    });
  const observer = new QueryObserver<KeyedData<Value>>(client, {
    queryKey,
    ...(staleTime === undefined ? {} : { staleTime }),
    ...(refetchOnWindowFocus === undefined ? {} : { refetchOnWindowFocus }),
    ...(refetchOnReconnect === undefined ? {} : { refetchOnReconnect }),
    ...taggedQueryOptions(client, queryKey, {
      scope,
      tagsOf: (data: KeyedData<Value>) => [
        ...data.tags,
        ...Object.values(data.keyTags).flat(),
      ],
      onInvalidate: (data, tags) => {
        if (tags === null || data === undefined) {
          refreshAll = true;
          return;
        }
        const tagSet = new Set(tags);
        if (data.tags.some((tag) => tagSet.has(tag))) {
          refreshAll = true;
        } else {
          for (const [key, ownTags] of Object.entries(data.keyTags))
            if (ownTags.some((tag) => tagSet.has(tag))) dirtyKeys.add(key);
        }
      },
    }),
    queryFn: () => {
      let previous = getTaggedReadData<KeyedData<Value>>(client, queryKey);
      const startedAt = new Map<string, number>();
      let refresh =
        !missingOnly && ![...keys.keys()].some((key) => dirtyKeys.has(key));
      missingOnly = false;
      const refreshedKeys = new Set<string>();
      let refreshedAll = false;
      return runTaggedRead(client, queryKey, async () => {
        collecting = true;
        let all = false;
        const requested = await takeSubscribedKeys((subscribed) => {
          all = refreshAll || refresh;
          refresh = false;
          const dirty = new Set(dirtyKeys);
          refreshedAll ||= all;
          if (all)
            for (const key of Object.keys(previous?.result ?? {}))
              if (isKept(key)) dirtyKeys.add(key);
          refreshAll = false;
          const taken = subscribed.filter(
            (key) =>
              all ||
              dirty.has(key) ||
              !Object.hasOwn(previous?.result ?? {}, key),
          );
          for (const key of taken) {
            refreshedKeys.add(key);
            dirtyKeys.delete(key);
          }
          return taken;
        });
        const started = tick();
        try {
          const results = await Promise.all(
            Array.from(
              { length: Math.ceil(requested.length / 200) },
              async (_, i) => {
                const batch = requested.slice(i * 200, (i + 1) * 200);
                const response = await read(batch);
                for (const key of batch)
                  if (!Object.hasOwn(response.result, key))
                    throw new Error(`Keyed read omitted key ${key}`);
                return response;
              },
            ),
          );
          const retained = (key: string) =>
            !readingKeys.has(key) && isKept(key);
          for (const key of dirtyKeys) if (!isKept(key)) dirtyKeys.delete(key);
          for (const key of requested) startedAt.set(key, started);
          previous = {
            result: Object.fromEntries([
              ...Object.entries(previous?.result ?? {}).filter(([key]) =>
                retained(key),
              ),
              ...results.flatMap((response) => Object.entries(response.result)),
            ]),
            tags: [
              ...new Set([
                ...(all ? [] : (previous?.tags ?? [])),
                ...results.flatMap((r) => r.tags),
              ]),
            ],
            keyTags: Object.fromEntries([
              ...Object.entries(previous?.keyTags ?? {}).filter(([key]) =>
                retained(key),
              ),
              ...results.flatMap((response) =>
                Object.entries(response.keyTags),
              ),
            ]),
          };
          return previous;
        } catch (error) {
          for (const key of refreshedKeys) dirtyKeys.add(key);
          refreshAll ||= refreshedAll;
          throw error;
        }
      }).then((data) => {
        recordKeyedRead(client, queryKey, startedAt);
        return data;
      });
    },
  });
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  return {
    observer,
    async refresh(requested: readonly string[]): Promise<void> {
      const subscribed = requested.filter((key) => keys.has(key));
      if (subscribed.length === 0) return;
      const fetching =
        observer.getCurrentQuery().state.fetchStatus === "fetching";
      const unread =
        fetching && !collecting
          ? subscribed.filter((key) => !readingKeys.has(key))
          : subscribed;
      if (unread.length === 0) return;
      for (const key of unread) dirtyKeys.add(key);
      if (fetching && !collecting)
        restartTaggedRead(observer.getCurrentQuery());
      await observer.refetch({ cancelRefetch: false });
    },
    subscribe(requested: readonly string[], listener: () => void) {
      let added = false;
      for (const key of requested) {
        if (!keys.has(key)) added = true;
        keys.set(key, (keys.get(key) ?? 0) + 1);
        inactiveKeys.delete(key);
      }
      const cached = getTaggedReadData<KeyedData<Value>>(client, queryKey);
      const pending = requested.filter(
        (key) =>
          dirtyKeys.has(key) || !Object.hasOwn(cached?.result ?? {}, key),
      );
      if (!stop) missingOnly = cached === undefined;
      listeners.add(listener);
      if (!stop) {
        stop = observer.subscribe(() => {
          for (const notify of listeners) notify();
        });
      }
      if (added && pending.length > 0) {
        if (observer.getCurrentResult().isFetching) {
          if (!collecting && pending.some((key) => !readingKeys.has(key)))
            restartTaggedRead(observer.getCurrentQuery());
        } else {
          missingOnly = true;
          void observer.refetch({ cancelRefetch: false });
        }
      }
      return () => {
        listeners.delete(listener);
        for (const key of requested) {
          const count = (keys.get(key) ?? 1) - 1;
          if (count > 0) keys.set(key, count);
          else {
            keys.delete(key);
            release(key);
          }
        }
        queueMicrotask(() => {
          if (listeners.size === 0) {
            stop?.();
            stop = undefined;
          }
        });
      };
    },
  };
}

interface CommittedSelection<Selection> {
  current: Selection | undefined;
}

function createSelectionGetter<Snapshot, Selection>(
  getSnapshot: () => Snapshot,
  select: (snapshot: Snapshot) => Selection,
  committed: CommittedSelection<Selection>,
): () => Selection {
  let cached: { snapshot: Snapshot; value: Selection } | undefined;
  return () => {
    const snapshot = getSnapshot();
    if (cached && Object.is(cached.snapshot, snapshot)) return cached.value;
    cached = {
      snapshot,
      value: replaceEqualDeep(
        cached?.value ?? committed.current,
        select(snapshot),
      ),
    };
    return cached.value;
  };
}

function commitSelection<Selection>(
  committed: CommittedSelection<Selection>,
  value: Selection,
): void {
  committed.current = value;
}

export function useQuerySelection<Snapshot, Selection>(
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => Snapshot,
  select: (snapshot: Snapshot) => Selection,
): Selection {
  const [committed] = useState<CommittedSelection<Selection>>(() => ({
    current: undefined,
  }));
  const getSelection = useMemo(
    () => createSelectionGetter(getSnapshot, select, committed),
    [committed, getSnapshot, select],
  );
  const value = useSyncExternalStore(subscribe, getSelection, getSelection);
  useEffect(() => {
    commitSelection(committed, value);
  }, [committed, value]);
  return value;
}
