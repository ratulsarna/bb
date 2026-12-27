import { watch } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import {
  errorMessage,
  pathTags,
  treeTag,
  vaultTag,
  type Vault,
} from "./contract.js";

export interface VaultWatcher {
  close(): void;
  on(event: "error", listener: () => void): void;
}

export type WatchVault = (
  rootPath: string,
  onChange: (relativePath: string | null) => void,
) => VaultWatcher;

export const watchNativeVault: WatchVault = (rootPath, onChange) => {
  const watcher = watch(rootPath, { recursive: true }, (_event, filename) =>
    onChange(filename === null ? null : String(filename)),
  );
  return {
    close: () => watcher.close(),
    on: (event, listener) => {
      watcher.on(event, listener);
    },
  };
};

export const PRESENCE_SIGNATURE = "present";

export type RemoteEntrySignature = string | number;

type Fingerprint = { size: number; mtimeMs: number } | null;

const OWN_CHANGE_TTL_MS = 5_000;
const DEFAULT_POLL_MS = 10_000;
const DEFAULT_MAX_POLL_MS = 60_000;

export interface VaultWatchesOptions {
  getVault(vaultId: string): Vault;
  watchVault: WatchVault;
  invalidate(tags: string[]): void;
  scanRemote(
    vault: Vault,
    signal: AbortSignal,
    watchedPaths: ReadonlySet<string>,
  ): Promise<Map<string, RemoteEntrySignature>>;
  onExternalChange(vaultId: string, paths: string[] | null): Promise<boolean>;
  warn(message: string): void;
  pollMs?: number;
  maxPollMs?: number;
  debounceMs?: number;
}

interface ActiveVault {
  vault: Vault;
  clients: number;
  stop(): void;
  resetBackoff(): void;
  watchedPaths: Map<string, number>;
  ownChanges: Map<string, { fingerprint: Fingerprint; expiresAt: number }>;
  ownSincePoll: Set<string>;
  recording: Promise<unknown>[];
}

function isTreePath(relativePath: string): boolean {
  const name = relativePath.split("/").at(-1) ?? relativePath;
  return /\.(md|html?)$/i.test(name) || !name.includes(".");
}

async function fingerprint(filePath: string): Promise<Fingerprint> {
  try {
    const stats = await stat(filePath);
    return { size: stats.size, mtimeMs: stats.mtimeMs };
  } catch {
    return null;
  }
}

function sameFingerprint(left: Fingerprint, right: Fingerprint): boolean {
  if (left === null || right === null) return left === right;
  return left.size === right.size && left.mtimeMs === right.mtimeMs;
}

function signaturesDiffer(
  previous: RemoteEntrySignature | undefined,
  next: RemoteEntrySignature,
): boolean {
  if (previous === undefined) return true;
  if (previous === PRESENCE_SIGNATURE || next === PRESENCE_SIGNATURE) {
    return false;
  }
  return previous !== next;
}

function waitForPoll(
  getTargetMs: () => number,
  signal: AbortSignal,
  registerNudge: (nudge: () => void) => void,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      signal.removeEventListener("abort", finish);
      registerNudge(() => {});
      resolve();
    };
    const schedule = () => {
      if (signal.aborted) {
        finish();
        return;
      }
      if (timer !== null) clearTimeout(timer);
      const remaining = Math.max(0, getTargetMs() - (Date.now() - startedAt));
      timer = setTimeout(finish, remaining);
    };
    signal.addEventListener("abort", finish, { once: true });
    registerNudge(schedule);
    schedule();
  });
}

export function createVaultWatches(options: VaultWatchesOptions) {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const maxPollMs = Math.max(pollMs, options.maxPollMs ?? DEFAULT_MAX_POLL_MS);
  const debounceMs = options.debounceMs ?? 50;
  const active = new Map<string, ActiveVault>();

  async function publish(vaultId: string, paths: string[] | null) {
    if (paths?.length === 0) return;
    const treeChanged = await options
      .onExternalChange(vaultId, paths)
      .catch(() => true);
    if (paths === null) {
      options.invalidate([vaultTag(vaultId)]);
      return;
    }
    options.invalidate([
      ...(treeChanged ? [treeTag(vaultId)] : []),
      ...paths.flatMap((relativePath) => pathTags(vaultId, relativePath)),
    ]);
  }

  function watchLocal(entry: ActiveVault): () => void {
    const { vault } = entry;
    const pending = new Set<string>();
    let everything = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = async () => {
      timer = null;
      const paths = [...pending];
      const all = everything;
      pending.clear();
      everything = false;
      await Promise.all(entry.recording.splice(0));
      if (all) {
        await publish(vault.id, null);
        return;
      }
      const now = Date.now();
      const changed: string[] = [];
      for (const relativePath of paths) {
        const own = entry.ownChanges.get(relativePath);
        if (own && own.expiresAt > now) {
          const current = await fingerprint(
            path.join(vault.rootPath, ...relativePath.split("/")),
          );
          if (sameFingerprint(own.fingerprint, current)) continue;
        }
        changed.push(relativePath);
      }
      await publish(vault.id, changed);
    };
    const onChange = (filename: string | null) => {
      if (filename === null) everything = true;
      else {
        const relativePath = filename.replace(/\\/g, "/");
        const segments = relativePath.split("/");
        if (segments.some((segment) => segment.startsWith("."))) return;
        if (!isTreePath(relativePath)) return;
        pending.add(relativePath);
      }
      timer ??= setTimeout(() => void flush(), debounceMs);
    };
    let watcher: VaultWatcher;
    try {
      watcher = options.watchVault(vault.rootPath, onChange);
    } catch (error) {
      options.warn(
        `cannot watch ${vault.rootPath}; using polling: ${errorMessage(error)}`,
      );
      return poll(entry);
    }
    let stopPolling: (() => void) | null = null;
    watcher.on("error", () => {
      watcher.close();
      stopPolling ??= poll(entry);
    });
    return () => {
      if (timer) clearTimeout(timer);
      watcher.close();
      stopPolling?.();
    };
  }

  function poll(entry: ActiveVault): () => void {
    const controller = new AbortController();
    const { signal } = controller;
    let currentPollMs = pollMs;
    let nudgeWait = () => {};
    entry.resetBackoff = () => {
      currentPollMs = pollMs;
      nudgeWait();
    };
    void (async () => {
      let previous: Map<string, RemoteEntrySignature> | "offline" | null = null;
      while (!signal.aborted) {
        let next: Map<string, RemoteEntrySignature> | "offline";
        try {
          next = await options.scanRemote(
            entry.vault,
            signal,
            new Set(entry.watchedPaths.keys()),
          );
        } catch {
          next = "offline";
        }
        if (signal.aborted) return;
        const own = new Set(entry.ownSincePoll);
        entry.ownSincePoll.clear();
        let activityDetected = false;
        if (previous !== null) {
          if (previous === "offline" || next === "offline") {
            if (previous !== next) {
              await publish(entry.vault.id, null);
              if (next !== "offline") activityDetected = true;
            }
          } else {
            const changed: string[] = [];
            for (const [relativePath, signature] of next)
              if (signaturesDiffer(previous.get(relativePath), signature))
                changed.push(relativePath);
            for (const relativePath of previous.keys())
              if (!next.has(relativePath)) changed.push(relativePath);
            if (changed.length > 0) activityDetected = true;
            await publish(
              entry.vault.id,
              changed.filter((relativePath) => !own.has(relativePath)),
            );
          }
          currentPollMs = activityDetected
            ? pollMs
            : Math.min(maxPollMs, currentPollMs * 2);
        }
        previous = next;
        await waitForPoll(
          () => currentPollMs,
          signal,
          (nudge) => {
            nudgeWait = nudge;
          },
        );
      }
    })();
    return () => {
      entry.resetBackoff = () => {};
      controller.abort();
    };
  }

  return {
    retain(vaultId: string, signal: AbortSignal, watchedPath?: string): void {
      if (signal.aborted) return;
      let entry = active.get(vaultId);
      let newlyAddedPath = false;
      if (!entry) {
        const vault = options.getVault(vaultId);
        const created: ActiveVault = {
          vault,
          clients: 0,
          stop: () => {},
          resetBackoff: () => {},
          watchedPaths: new Map(),
          ownChanges: new Map(),
          ownSincePoll: new Set(),
          recording: [],
        };
        if (watchedPath !== undefined) {
          created.watchedPaths.set(watchedPath, 1);
        }
        created.stop = vault.hostId ? poll(created) : watchLocal(created);
        active.set(vaultId, created);
        entry = created;
      } else if (watchedPath !== undefined) {
        const prevCount = entry.watchedPaths.get(watchedPath) ?? 0;
        entry.watchedPaths.set(watchedPath, prevCount + 1);
        newlyAddedPath = prevCount === 0;
      }
      const retained = entry;
      retained.clients += 1;
      if (newlyAddedPath) retained.resetBackoff();
      signal.addEventListener(
        "abort",
        () => {
          if (watchedPath !== undefined) {
            const remaining = (retained.watchedPaths.get(watchedPath) ?? 1) - 1;
            if (remaining <= 0) retained.watchedPaths.delete(watchedPath);
            else retained.watchedPaths.set(watchedPath, remaining);
          }
          retained.clients -= 1;
          if (retained.clients > 0 || active.get(vaultId) !== retained) return;
          active.delete(vaultId);
          retained.stop();
        },
        { once: true },
      );
    },
    recordOwnChange(vault: Vault, relativePaths: string[]): void {
      const entry = active.get(vault.id);
      if (!entry) return;
      const now = Date.now();
      for (const [relativePath, own] of entry.ownChanges)
        if (own.expiresAt <= now) entry.ownChanges.delete(relativePath);
      if (vault.hostId) {
        for (const relativePath of relativePaths)
          entry.ownSincePoll.add(relativePath);
        entry.resetBackoff();
        return;
      }
      entry.recording.push(
        Promise.all(
          relativePaths.map(async (relativePath) => {
            entry.ownChanges.set(relativePath, {
              fingerprint: await fingerprint(
                path.join(vault.rootPath, ...relativePath.split("/")),
              ),
              expiresAt: Date.now() + OWN_CHANGE_TTL_MS,
            });
          }),
        ),
      );
    },
    stopAll(): void {
      for (const entry of active.values()) entry.stop();
      active.clear();
    },
  };
}
