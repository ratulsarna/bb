import { useLayoutEffect } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import type { PluginThreadRowMetadataSlot } from "@/lib/plugin-slots";

export function slotKey(slot: PluginThreadRowMetadataSlot): string {
  return `${slot.pluginId}/${slot.id}/${slot.generation}`;
}

function createStore<Snapshot>(read: () => Snapshot) {
  const listeners = new Set<() => void>();
  let snapshot = read();
  let queued = false;
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    changed(): void {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        snapshot = read();
        for (const listener of listeners) listener();
      });
    },
  };
}

const lineThreads = new Map<
  string,
  { thread: PluginSidebarThread; lines: number }
>();
export const lineThreadsStore = createStore(() =>
  [...lineThreads.values()].map((entry) => entry.thread),
);

export function useRegisterLineThread(thread: PluginSidebarThread): void {
  useLayoutEffect(() => {
    const entry = lineThreads.get(thread.id);
    lineThreads.set(thread.id, { thread, lines: (entry?.lines ?? 0) + 1 });
    if (entry?.thread !== thread) lineThreadsStore.changed();
    return () => {
      const current = lineThreads.get(thread.id);
      if (current === undefined) return;
      if (current.lines > 1)
        lineThreads.set(thread.id, { ...current, lines: current.lines - 1 });
      else {
        lineThreads.delete(thread.id);
        lineThreadsStore.changed();
      }
    };
  }, [thread]);
}

export interface CollectedEntry {
  data: unknown;
  version: number;
}

export interface CollectedAccessTracker {
  active: boolean;
  keys: Set<unknown>;
  wildcard: boolean;
}

type KeyedCollectionKind = "object" | "map" | "other";

function collectionKind(value: unknown): KeyedCollectionKind {
  if (value instanceof Map) return "map";
  if (typeof value === "object" && value !== null) {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) return "object";
  }
  return "other";
}

function recordTrackedKey(tracker: CollectedAccessTracker, key: unknown): void {
  if (!tracker.active || tracker.wildcard) return;
  tracker.keys.add(key);
}

function markTrackedWildcard(tracker: CollectedAccessTracker): void {
  if (!tracker.active || tracker.wildcard) return;
  tracker.wildcard = true;
}

export function createAccessTracker(): CollectedAccessTracker {
  return {
    active: true,
    keys: new Set(),
    wildcard: false,
  };
}

export function trackCollectedData(
  data: unknown,
  tracker: CollectedAccessTracker,
): unknown {
  const kind = collectionKind(data);
  if (kind === "other") {
    markTrackedWildcard(tracker);
    return data;
  }
  if (kind === "map") {
    const map = data as Map<unknown, unknown>;
    return new Proxy(map, {
      get(target, prop) {
        if (prop === "get") {
          return (key: unknown) => {
            recordTrackedKey(tracker, key);
            return target.get(key);
          };
        }
        if (prop === "has") {
          return (key: unknown) => {
            recordTrackedKey(tracker, key);
            return target.has(key);
          };
        }
        if (prop === "size") {
          markTrackedWildcard(tracker);
          return target.size;
        }
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value === "function") {
          return (...args: unknown[]) => {
            markTrackedWildcard(tracker);
            return Reflect.apply(value, target, args);
          };
        }
        return value;
      },
    });
  }
  const record = data as Record<string, unknown>;
  return new Proxy(record, {
    get(target, prop, receiver) {
      if (
        typeof prop === "string" &&
        (Object.hasOwn(target, prop) || !(prop in Object.prototype))
      ) {
        recordTrackedKey(tracker, prop);
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (typeof prop === "string") recordTrackedKey(tracker, prop);
      return Reflect.has(target, prop);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (typeof prop === "string") recordTrackedKey(tracker, prop);
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    ownKeys(target) {
      markTrackedWildcard(tracker);
      return Reflect.ownKeys(target);
    },
  });
}

function diffCollectionKeys(
  previous: unknown,
  next: unknown,
): Set<unknown> | null {
  const prevKind = collectionKind(previous);
  if (prevKind === "other" || prevKind !== collectionKind(next)) return null;
  if (Object.is(previous, next)) return new Set();
  const changed = new Set<unknown>();
  if (prevKind === "map") {
    const prevMap = previous as Map<unknown, unknown>;
    const nextMap = next as Map<unknown, unknown>;
    for (const [key, value] of nextMap) {
      if (!prevMap.has(key) || !Object.is(prevMap.get(key), value)) {
        changed.add(key);
      }
    }
    for (const key of prevMap.keys()) {
      if (!nextMap.has(key)) changed.add(key);
    }
    return changed;
  }
  const prevObj = previous as Record<string, unknown>;
  const nextObj = next as Record<string, unknown>;
  for (const key in nextObj) {
    if (
      Object.hasOwn(nextObj, key) &&
      (!Object.hasOwn(prevObj, key) || !Object.is(prevObj[key], nextObj[key]))
    ) {
      changed.add(key);
    }
  }
  for (const key in prevObj) {
    if (Object.hasOwn(prevObj, key) && !Object.hasOwn(nextObj, key)) {
      changed.add(key);
    }
  }
  return changed;
}

function keyValueChanged(
  previous: unknown,
  next: unknown,
  key: unknown,
): boolean {
  const prevKind = collectionKind(previous);
  if (prevKind === "other" || prevKind !== collectionKind(next)) return true;
  if (prevKind === "map") {
    const prevMap = previous as Map<unknown, unknown>;
    const nextMap = next as Map<unknown, unknown>;
    return (
      prevMap.has(key) !== nextMap.has(key) ||
      !Object.is(prevMap.get(key), nextMap.get(key))
    );
  }
  if (typeof key !== "string") return false;
  const prevObj = previous as Record<string, unknown>;
  const nextObj = next as Record<string, unknown>;
  return (
    Object.hasOwn(prevObj, key) !== Object.hasOwn(nextObj, key) ||
    !Object.is(prevObj[key], nextObj[key])
  );
}

interface SlotSubscriber {
  listener: (() => void) | null;
  snapshot: CollectedEntry | undefined;
  version: number;
  wildcard: boolean;
  keys: Set<unknown>;
}

interface SlotBucket {
  latest: { data: unknown } | undefined;
  committed: CollectedEntry | undefined;
  version: number;
  allSubscribers: Set<SlotSubscriber>;
  wildcardSubscribers: Set<SlotSubscriber>;
  keyedSubscribers: Map<unknown, Set<SlotSubscriber>>;
}

const slotBuckets = new Map<string, SlotBucket>();
const dirtySlots = new Set<string>();
let flushQueued = false;

function getOrCreateBucket(key: string): SlotBucket {
  let bucket = slotBuckets.get(key);
  if (bucket === undefined) {
    bucket = {
      latest: undefined,
      committed: undefined,
      version: 0,
      allSubscribers: new Set(),
      wildcardSubscribers: new Set(),
      keyedSubscribers: new Map(),
    };
    slotBuckets.set(key, bucket);
  }
  return bucket;
}

function cleanupBucketIfEmpty(key: string, bucket: SlotBucket): void {
  if (
    bucket.latest === undefined &&
    bucket.committed === undefined &&
    bucket.allSubscribers.size === 0
  ) {
    slotBuckets.delete(key);
  }
}

function detachSubscriberRouting(
  bucket: SlotBucket,
  subscriber: SlotSubscriber,
): void {
  if (subscriber.wildcard) {
    bucket.wildcardSubscribers.delete(subscriber);
  } else {
    for (const trackedKey of subscriber.keys) {
      const set = bucket.keyedSubscribers.get(trackedKey);
      if (set === undefined) continue;
      set.delete(subscriber);
      if (set.size === 0) bucket.keyedSubscribers.delete(trackedKey);
    }
  }
}

function attachSubscriberRouting(
  bucket: SlotBucket,
  subscriber: SlotSubscriber,
): void {
  if (subscriber.wildcard) {
    bucket.wildcardSubscribers.add(subscriber);
  } else {
    for (const trackedKey of subscriber.keys) {
      let set = bucket.keyedSubscribers.get(trackedKey);
      if (set === undefined) {
        set = new Set();
        bucket.keyedSubscribers.set(trackedKey, set);
      }
      set.add(subscriber);
    }
  }
}

function notifySubscriber(
  subscriber: SlotSubscriber,
  bucket: SlotBucket,
): void {
  subscriber.snapshot = bucket.committed;
  subscriber.version = bucket.version;
  subscriber.listener?.();
}

function flushCollected(): void {
  flushQueued = false;
  const keys = [...dirtySlots];
  dirtySlots.clear();
  for (const key of keys) {
    const bucket = slotBuckets.get(key);
    if (bucket === undefined) continue;
    const previous = bucket.committed;
    const latest = bucket.latest;
    if (previous === undefined && latest === undefined) {
      cleanupBucketIfEmpty(key, bucket);
      continue;
    }
    if (
      previous !== undefined &&
      latest !== undefined &&
      Object.is(previous.data, latest.data)
    ) {
      continue;
    }
    bucket.version += 1;
    const next: CollectedEntry | undefined =
      latest === undefined
        ? undefined
        : { data: latest.data, version: bucket.version };
    bucket.committed = next;
    if (previous === undefined || next === undefined) {
      for (const subscriber of bucket.allSubscribers) {
        notifySubscriber(subscriber, bucket);
      }
    } else {
      const changedKeys = diffCollectionKeys(previous.data, next.data);
      if (changedKeys === null) {
        for (const subscriber of bucket.allSubscribers) {
          notifySubscriber(subscriber, bucket);
        }
      } else if (changedKeys.size > 0) {
        const targets = new Set<SlotSubscriber>(bucket.wildcardSubscribers);
        for (const changedKey of changedKeys) {
          const subscribers = bucket.keyedSubscribers.get(changedKey);
          if (subscribers === undefined) continue;
          for (const subscriber of subscribers) targets.add(subscriber);
        }
        for (const subscriber of targets) {
          notifySubscriber(subscriber, bucket);
        }
      }
    }
    cleanupBucketIfEmpty(key, bucket);
  }
}

function scheduleFlush(key: string): void {
  dirtySlots.add(key);
  if (flushQueued) return;
  flushQueued = true;
  queueMicrotask(flushCollected);
}

export interface SlotSubscription {
  subscribe(listener: () => void): () => void;
  getSnapshot(): CollectedEntry | undefined;
  commitAccess(
    renderedEntry: CollectedEntry | undefined,
    tracker: CollectedAccessTracker | null,
  ): void;
}

export function createSlotSubscription(key: string): SlotSubscription {
  const initialBucket = slotBuckets.get(key);
  const subscriber: SlotSubscriber = {
    listener: null,
    snapshot: initialBucket?.committed,
    version: initialBucket?.version ?? 0,
    wildcard: true,
    keys: new Set(),
  };

  return {
    subscribe(listener: () => void): () => void {
      const bucket = getOrCreateBucket(key);
      subscriber.listener = listener;
      bucket.allSubscribers.add(subscriber);
      attachSubscriberRouting(bucket, subscriber);
      if (bucket.version !== subscriber.version) {
        notifySubscriber(subscriber, bucket);
      }
      return () => {
        subscriber.listener = null;
        bucket.allSubscribers.delete(subscriber);
        detachSubscriberRouting(bucket, subscriber);
        cleanupBucketIfEmpty(key, bucket);
      };
    },
    getSnapshot: () => subscriber.snapshot,
    commitAccess(
      renderedEntry: CollectedEntry | undefined,
      tracker: CollectedAccessTracker | null,
    ): void {
      if (tracker !== null) tracker.active = false;
      const bucket = slotBuckets.get(key);
      const nextWildcard = tracker === null ? true : tracker.wildcard;
      const nextKeys =
        tracker === null || nextWildcard ? new Set<unknown>() : tracker.keys;

      if (bucket !== undefined && subscriber.listener !== null) {
        detachSubscriberRouting(bucket, subscriber);
      }
      subscriber.wildcard = nextWildcard;
      subscriber.keys = new Set(nextKeys);
      if (bucket !== undefined && subscriber.listener !== null) {
        attachSubscriberRouting(bucket, subscriber);
      }

      if (
        bucket !== undefined &&
        subscriber.listener !== null &&
        renderedEntry !== undefined &&
        bucket.version !== renderedEntry.version
      ) {
        const committed = bucket.committed;
        if (committed === undefined || subscriber.wildcard) {
          notifySubscriber(subscriber, bucket);
        } else {
          for (const trackedKey of subscriber.keys) {
            if (
              keyValueChanged(renderedEntry.data, committed.data, trackedKey)
            ) {
              notifySubscriber(subscriber, bucket);
              break;
            }
          }
        }
      }
    },
  };
}

export function publishCollected(key: string, data: unknown): void {
  const bucket = getOrCreateBucket(key);
  bucket.latest = { data };
  scheduleFlush(key);
}

export function dropCollected(key: string): void {
  const bucket = slotBuckets.get(key);
  if (bucket === undefined) return;
  bucket.latest = undefined;
  scheduleFlush(key);
}
