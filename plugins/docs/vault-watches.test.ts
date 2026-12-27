import { afterEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "./contract.js";
import {
  PRESENCE_SIGNATURE,
  createVaultWatches,
  type RemoteEntrySignature,
} from "./vault-watches.js";

afterEach(() => {
  vi.useRealTimers();
});

function makeRemoteVault(id = "remote"): Vault {
  return {
    id,
    name: "Remote",
    hostId: "host-remote",
    rootPath: "/remote/vault",
  };
}

function makeLocalVault(id = "local"): Vault {
  return {
    id,
    name: "Local",
    hostId: null,
    rootPath: "/tmp/nonexistent-vault",
  };
}

describe("createVaultWatches", () => {
  it("backs off poll interval when unchanged and resets on activity or new watched path", async () => {
    vi.useFakeTimers();
    const vault = makeRemoteVault();
    const scanTimes: number[] = [];
    const seenWatched: string[][] = [];
    let state = new Map<string, RemoteEntrySignature>([
      ["a.md", "sig:1:10:aaa"],
      ["b.md", PRESENCE_SIGNATURE],
    ]);
    const invalidations: string[][] = [];
    const externalChanges: Array<string[] | null> = [];
    const watches = createVaultWatches({
      getVault: () => vault,
      watchVault: () => ({ close: vi.fn(), on: vi.fn() }),
      invalidate: (tags) => invalidations.push(tags),
      scanRemote: async (_v, _signal, watchedPaths) => {
        scanTimes.push(Date.now());
        seenWatched.push([...watchedPaths].sort());
        return new Map(state);
      },
      onExternalChange: async (_vaultId, paths) => {
        externalChanges.push(paths);
        return true;
      },
      warn: vi.fn(),
      pollMs: 100,
      maxPollMs: 400,
    });

    const listController = new AbortController();
    watches.retain(vault.id, listController.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(scanTimes).toHaveLength(1);
    expect(seenWatched[0]).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    expect(scanTimes).toHaveLength(2);
    expect(invalidations).toEqual([]);

    await vi.advanceTimersByTimeAsync(199);
    expect(scanTimes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(scanTimes).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(399);
    expect(scanTimes).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(scanTimes).toHaveLength(4);

    await vi.advanceTimersByTimeAsync(400);
    expect(scanTimes).toHaveLength(5);

    const docController = new AbortController();
    watches.retain(vault.id, docController.signal, "b.md");
    await vi.advanceTimersByTimeAsync(100);
    expect(scanTimes).toHaveLength(6);
    expect(seenWatched[5]).toEqual(["b.md"]);
    expect(invalidations).toEqual([]);

    state = new Map<string, RemoteEntrySignature>([
      ["a.md", "sig:1:10:aaa"],
      ["b.md", "sig:2:20:bbb"],
    ]);
    await vi.advanceTimersByTimeAsync(200);
    expect(scanTimes).toHaveLength(7);
    expect(invalidations).toEqual([]);

    state = new Map<string, RemoteEntrySignature>([
      ["a.md", "sig:1:10:aaa"],
      ["b.md", "sig:3:25:ccc"],
    ]);
    await vi.advanceTimersByTimeAsync(400);
    expect(scanTimes).toHaveLength(8);
    expect(externalChanges).toEqual([["b.md"]]);
    expect(invalidations).toEqual([
      ["tree:remote", "doc:remote:b.md", "folder:remote:b.md"],
    ]);

    await vi.advanceTimersByTimeAsync(100);
    expect(scanTimes).toHaveLength(9);

    docController.abort();
    await vi.advanceTimersByTimeAsync(200);
    expect(seenWatched.at(-1)).toEqual([]);

    listController.abort();
    watches.stopAll();
  });

  it("detects added, deleted, modified, and offline/online transitions while suppressing own changes", async () => {
    vi.useFakeTimers();
    const vault = makeRemoteVault();
    let mode: "online" | "offline" = "online";
    let entries = new Map<string, RemoteEntrySignature>([
      ["open.md", "sig:1:10:h1"],
      ["other.md", PRESENCE_SIGNATURE],
    ]);
    const externalChanges: Array<string[] | null> = [];
    const watches = createVaultWatches({
      getVault: () => vault,
      watchVault: () => ({ close: vi.fn(), on: vi.fn() }),
      invalidate: vi.fn(),
      scanRemote: async () => {
        if (mode === "offline") throw new Error("Host offline");
        return new Map(entries);
      },
      onExternalChange: async (_vaultId, paths) => {
        externalChanges.push(paths);
        return true;
      },
      warn: vi.fn(),
      pollMs: 100,
      maxPollMs: 400,
    });

    const controller = new AbortController();
    watches.retain(vault.id, controller.signal, "open.md");
    await vi.advanceTimersByTimeAsync(0);

    entries = new Map<string, RemoteEntrySignature>([
      ["open.md", "sig:2:12:h2"],
      ["other.md", PRESENCE_SIGNATURE],
      ["added.md", PRESENCE_SIGNATURE],
    ]);
    await vi.advanceTimersByTimeAsync(100);
    expect(externalChanges).toEqual([["open.md", "added.md"]]);

    watches.recordOwnChange(vault, ["open.md"]);
    entries = new Map<string, RemoteEntrySignature>([
      ["open.md", "sig:3:14:h3"],
      ["added.md", PRESENCE_SIGNATURE],
    ]);
    await vi.advanceTimersByTimeAsync(100);
    expect(externalChanges).toEqual([["open.md", "added.md"], ["other.md"]]);

    mode = "offline";
    await vi.advanceTimersByTimeAsync(100);
    expect(externalChanges).toEqual([
      ["open.md", "added.md"],
      ["other.md"],
      null,
    ]);

    mode = "online";
    await vi.advanceTimersByTimeAsync(200);
    expect(externalChanges).toEqual([
      ["open.md", "added.md"],
      ["other.md"],
      null,
      null,
    ]);

    controller.abort();
    watches.stopAll();
  });

  it("falls back to polling when native watch fails on a local vault", async () => {
    vi.useFakeTimers();
    const vault = makeLocalVault();
    const warn = vi.fn();
    let version = "stat:1:10";
    const externalChanges: Array<string[] | null> = [];
    const watches = createVaultWatches({
      getVault: () => vault,
      watchVault: () => {
        throw new Error("ENOSPC");
      },
      invalidate: vi.fn(),
      scanRemote: async () => new Map([["plan.md", version]]),
      onExternalChange: async (_vaultId, paths) => {
        externalChanges.push(paths);
        return false;
      },
      warn,
      pollMs: 50,
      maxPollMs: 200,
    });

    const controller = new AbortController();
    watches.retain(vault.id, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(warn).toHaveBeenCalledOnce();

    version = "stat:2:15";
    await vi.advanceTimersByTimeAsync(50);
    expect(externalChanges).toEqual([["plan.md"]]);

    controller.abort();
    watches.stopAll();
  });
});
