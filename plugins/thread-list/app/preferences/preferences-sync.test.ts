import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyRemotePreferenceSignal,
  attachPreferencesStore,
  flushPreferenceWritesForTest,
  hydratePreferences,
  hydratePreferencesFromMirror,
  preferencesMirrorStorageKey,
  preferencesReadyAtom,
  resetPreferencesSyncForTest,
  setPreferencesMirrorStorageForTest,
  type PreferencesRpc,
} from "./preferences-sync.js";
import { createSyncedPreferenceAtom } from "./synced-preference-atom.js";
import { defaultPreferences } from "../../shared/preferences.js";

function fakeRpc(
  preferences: Record<string, unknown> = {},
): PreferencesRpc & { calls: { method: string; input: unknown }[] } {
  const calls: { method: string; input: unknown }[] = [];
  return {
    calls,
    async call(method: string, input: unknown) {
      calls.push({ method, input });
      if (method === "listPreferences") {
        return { preferences: { ...defaultPreferences(), ...preferences } };
      }
      return input;
    },
  };
}

function deferredRpc(): PreferencesRpc & {
  writes: { key: string; value: unknown; origin: string }[];
  settleNextWrite: () => Promise<void>;
} {
  const writes: { key: string; value: unknown; origin: string }[] = [];
  const settlers: (() => void)[] = [];
  return {
    writes,
    async settleNextWrite() {
      settlers.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    },
    async call(method: string, input: unknown) {
      if (method === "listPreferences") {
        return { preferences: defaultPreferences() };
      }
      writes.push(input as { key: string; value: unknown; origin: string });
      return new Promise((resolve) => settlers.push(() => resolve(input)));
    },
  };
}

function memoryStorage(): Storage {
  const rows = new Map<string, string>();
  return {
    get length() {
      return rows.size;
    },
    clear: () => rows.clear(),
    getItem: (key) => rows.get(key) ?? null,
    key: (index) => [...rows.keys()][index] ?? null,
    removeItem: (key) => {
      rows.delete(key);
    },
    setItem: (key, value) => {
      rows.set(key, String(value));
    },
  };
}

const MIRROR_KEY = preferencesMirrorStorageKey("thread-list");

let mirror: Storage;

beforeEach(() => {
  vi.useFakeTimers();
  mirror = memoryStorage();
  setPreferencesMirrorStorageForTest(mirror);
  attachPreferencesStore(getDefaultStore(), "thread-list");
});

afterEach(() => {
  resetPreferencesSyncForTest();
  setPreferencesMirrorStorageForTest(undefined);
  vi.useRealTimers();
});

describe("preferences sync", () => {
  it("hydrates from the server, marks ready, and mirrors to localStorage", async () => {
    const store = getDefaultStore();
    const modeAtom = createSyncedPreferenceAtom("organizationMode");
    expect(store.get(preferencesReadyAtom())).toBe(false);
    await hydratePreferences(fakeRpc({ organizationMode: "machine" }));
    expect(store.get(preferencesReadyAtom())).toBe(true);
    expect(store.get(modeAtom)).toBe("machine");
    expect(
      JSON.parse(mirror.getItem(MIRROR_KEY) ?? "{}").organizationMode,
    ).toBe("machine");
  });

  it("paints from the mirror before the server answers, marks ready, and rejects corrupt caches", () => {
    mirror.setItem(
      MIRROR_KEY,
      JSON.stringify({
        organizationMode: "project",
        chronologicalSort: "nonsense",
      }),
    );
    const store = getDefaultStore();
    expect(store.get(preferencesReadyAtom())).toBe(false);
    expect(hydratePreferencesFromMirror()).toBe(true);
    expect(store.get(preferencesReadyAtom())).toBe(true);
    expect(store.get(createSyncedPreferenceAtom("organizationMode"))).toBe(
      "project",
    );
    expect(store.get(createSyncedPreferenceAtom("chronologicalSort"))).toBe(
      "updated",
    );

    resetPreferencesSyncForTest();
    attachPreferencesStore(store, "thread-list");
    for (const invalid of [
      "{not json",
      "[]",
      "null",
      "{}",
      JSON.stringify({ organizationMode: "bogus" }),
    ]) {
      mirror.setItem(MIRROR_KEY, invalid);
      expect(hydratePreferencesFromMirror()).toBe(false);
      expect(store.get(preferencesReadyAtom())).toBe(false);
    }
  });

  it("overrides mirrored seed cleanly when background server revalidation returns newer values", async () => {
    const store = getDefaultStore();
    const modeAtom = createSyncedPreferenceAtom("organizationMode");
    mirror.setItem(MIRROR_KEY, JSON.stringify({ organizationMode: "project" }));
    expect(hydratePreferencesFromMirror()).toBe(true);
    expect(store.get(preferencesReadyAtom())).toBe(true);
    expect(store.get(modeAtom)).toBe("project");

    await hydratePreferences(fakeRpc({ organizationMode: "machine" }));
    expect(store.get(modeAtom)).toBe("machine");
    expect(
      JSON.parse(mirror.getItem(MIRROR_KEY) ?? "{}").organizationMode,
    ).toBe("machine");
  });

  it("consumes a matching boot prefetch once and falls back to RPC when absent or failed", async () => {
    const prefetchSymbol = Symbol.for("bb.thread-list.preferencesPrefetch");
    const host = globalThis as Record<PropertyKey, unknown>;
    const store = getDefaultStore();
    const modeAtom = createSyncedPreferenceAtom("organizationMode");

    host[prefetchSymbol] = {
      pluginId: "thread-list",
      promise: Promise.resolve({
        preferences: { ...defaultPreferences(), organizationMode: "machine" },
      }),
    };
    const rpc = fakeRpc({ organizationMode: "project" });
    await hydratePreferences(rpc);
    expect(rpc.calls).toEqual([]);
    expect(store.get(modeAtom)).toBe("machine");
    expect(host[prefetchSymbol]).toBeUndefined();

    host[prefetchSymbol] = {
      pluginId: "thread-list",
      promise: Promise.resolve(null),
    };
    await hydratePreferences(rpc);
    expect(rpc.calls.map((call) => call.method)).toEqual(["listPreferences"]);
    expect(store.get(modeAtom)).toBe("project");

    host[prefetchSymbol] = {
      pluginId: "other-plugin",
      promise: Promise.resolve({
        preferences: { ...defaultPreferences(), organizationMode: "machine" },
      }),
    };
    await hydratePreferences(rpc);
    expect(rpc.calls.map((call) => call.method)).toEqual([
      "listPreferences",
      "listPreferences",
    ]);
    delete host[prefetchSymbol];
  });

  it("keys the mirror by plugin id, so a renamed copy keeps its own layout", async () => {
    expect(MIRROR_KEY).toBe("bb.thread-list.preferences.v1");
    mirror.setItem(MIRROR_KEY, JSON.stringify({ organizationMode: "project" }));
    attachPreferencesStore(getDefaultStore(), "my-sidebar");

    expect(hydratePreferencesFromMirror()).toBe(false);
    await hydratePreferences(fakeRpc({ organizationMode: "machine" }));

    expect(
      JSON.parse(mirror.getItem("bb.my-sidebar.preferences.v1") ?? "{}")
        .organizationMode,
    ).toBe("machine");
    expect(
      JSON.parse(mirror.getItem(MIRROR_KEY) ?? "{}").organizationMode,
    ).toBe("project");
  });

  it("applies a local write immediately and coalesces the server write", async () => {
    const rpc = fakeRpc();
    await hydratePreferences(rpc);
    const store = getDefaultStore();
    const collapsedAtom = createSyncedPreferenceAtom("collapsedProjects");
    store.set(collapsedAtom, ["proj_a"]);
    store.set(collapsedAtom, (current) => [...current, "proj_b"]);
    store.set(collapsedAtom, (current) =>
      current.filter((id) => id !== "proj_a"),
    );
    expect(store.get(collapsedAtom)).toEqual(["proj_b"]);
    expect(
      rpc.calls.filter((call) => call.method === "setPreference"),
    ).toHaveLength(0);
    vi.advanceTimersByTime(200);
    await flushPreferenceWritesForTest();
    expect(rpc.calls.filter((call) => call.method === "setPreference")).toEqual(
      [
        {
          method: "setPreference",
          input: {
            key: "collapsedProjects",
            value: ["proj_b"],
            origin: expect.any(String),
          },
        },
      ],
    );
  });

  it("takes a remote change from another window unless a local write is pending", async () => {
    const rpc = fakeRpc();
    await hydratePreferences(rpc);
    const store = getDefaultStore();
    const sortAtom = createSyncedPreferenceAtom("chronologicalSort");
    applyRemotePreferenceSignal({
      key: "chronologicalSort",
      value: "alpha",
      origin: "other-window",
    });
    expect(store.get(sortAtom)).toBe("alpha");
    applyRemotePreferenceSignal({
      key: "chronologicalSort",
      value: "bogus",
      origin: "other-window",
    });
    expect(store.get(sortAtom)).toBe("alpha");
    applyRemotePreferenceSignal({
      key: "nope",
      value: 1,
      origin: "other-window",
    });
    expect(store.get(sortAtom)).toBe("alpha");

    store.set(sortAtom, "created");
    applyRemotePreferenceSignal({
      key: "chronologicalSort",
      value: "updated",
      origin: "other-window",
    });
    expect(store.get(sortAtom)).toBe("created");
    vi.advanceTimersByTime(200);
    await flushPreferenceWritesForTest();
    applyRemotePreferenceSignal({
      key: "chronologicalSort",
      value: "updated",
      origin: "other-window",
    });
    expect(store.get(sortAtom)).toBe("updated");
  });

  it("ignores the late echo of its own earlier write after the user toggles again", async () => {
    const rpc = deferredRpc();
    await hydratePreferences(rpc);
    const store = getDefaultStore();
    const collapsedAtom = createSyncedPreferenceAtom("collapsedProjects");
    const seen: string[][] = [];
    store.sub(collapsedAtom, () => seen.push(store.get(collapsedAtom)));

    store.set(collapsedAtom, ["proj_a"]);
    vi.advanceTimersByTime(150);
    await rpc.settleNextWrite();
    store.set(collapsedAtom, []);
    vi.advanceTimersByTime(150);
    await rpc.settleNextWrite();
    for (const write of rpc.writes) {
      applyRemotePreferenceSignal(write);
    }

    expect(seen).toEqual([["proj_a"], []]);
    expect(store.get(collapsedAtom)).toEqual([]);
  });

  it("sends one write per key at a time and follows up with the latest value", async () => {
    const rpc = deferredRpc();
    await hydratePreferences(rpc);
    const store = getDefaultStore();
    const collapsedAtom = createSyncedPreferenceAtom("collapsedProjects");

    store.set(collapsedAtom, ["proj_a"]);
    vi.advanceTimersByTime(150);
    store.set(collapsedAtom, []);
    vi.advanceTimersByTime(150);
    expect(rpc.writes.map((write) => write.value)).toEqual([["proj_a"]]);

    await rpc.settleNextWrite();
    expect(rpc.writes.map((write) => write.value)).toEqual([["proj_a"], []]);
    applyRemotePreferenceSignal({
      key: "collapsedProjects",
      value: ["proj_b"],
      origin: "other-window",
    });
    expect(store.get(collapsedAtom)).toEqual([]);

    await rpc.settleNextWrite();
    applyRemotePreferenceSignal({
      key: "collapsedProjects",
      value: ["proj_b"],
      origin: "other-window",
    });
    expect(store.get(collapsedAtom)).toEqual(["proj_b"]);
  });

  it("does not write back a value that did not change", async () => {
    const rpc = fakeRpc();
    await hydratePreferences(rpc);
    const store = getDefaultStore();
    const modeAtom = createSyncedPreferenceAtom("organizationMode");
    store.set(modeAtom, "chronological");
    vi.advanceTimersByTime(200);
    await flushPreferenceWritesForTest();
    expect(
      rpc.calls.filter((call) => call.method === "setPreference"),
    ).toHaveLength(0);
  });
});

describe("preferences sync with a provided store", () => {
  it("reads and writes the attached store instead of the default one", async () => {
    const { createStore } = await import("jotai");
    const custom = createStore();
    attachPreferencesStore(custom, "thread-list");
    const modeAtom = createSyncedPreferenceAtom("organizationMode");
    await hydratePreferences(fakeRpc({ organizationMode: "machine" }));
    expect(custom.get(preferencesReadyAtom())).toBe(true);
    expect(custom.get(modeAtom)).toBe("machine");
    expect(getDefaultStore().get(preferencesReadyAtom())).toBe(false);
  });
});
