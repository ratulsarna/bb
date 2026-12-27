import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { fuzzyMatchPaths } from "@bb/fuzzy-match";
import type {
  HostPathEntry,
  HostPathEntryKind,
} from "@bb/host-daemon-contract";
import { ExpectedCommandDispatchError } from "../command-dispatch-support.js";
import { runInSerialLane } from "../serial-lane.js";
import { runGit } from "bb-environment-provider-host/workspace-git";

interface FinalizeListedFilesArgs {
  filePaths: string[];
  limit: number;
  query?: string;
  signal: AbortSignal;
}

interface FinalizedFileList {
  files: FileListEntry[];
  truncated: boolean;
}

interface FileListEntry {
  path: string;
  name: string;
}

export interface ListedPath {
  kind: HostPathEntryKind;
  path: string;
  name: string;
}

interface PathListInclusion {
  includeFiles: boolean;
  includeDirectories: boolean;
}

interface FinalizeListedPathsArgs<
  T extends ListedPath,
> extends PathListInclusion {
  paths: T[];
  limit: number;
  query?: string;
  signal: AbortSignal;
}

type RankedPath<T extends ListedPath> = T &
  Pick<HostPathEntry, "score" | "positions">;

interface FinalizedPathList<T extends ListedPath> {
  paths: RankedPath<T>[];
  truncated: boolean;
}

interface ListPathsRecursivelyArgs extends PathListInclusion {
  dir: string;
  root: string;
  includeHidden: boolean;
  excludeNames: ReadonlySet<string>;
  ignoredPaths: ReadonlySet<string>;
  maxPaths: number;
  results: ListedPath[];
}

interface ListWorkspacePathsArgs extends PathListInclusion {
  root: string;
  includeHidden: boolean;
  excludeNames: readonly string[];
  respectGitIgnore: boolean;
}

interface ListWorkspacePathCandidatesArgs extends ListWorkspacePathsArgs {
  limit: number;
  query?: string;
}

interface CachedListing {
  root: string;
  completedAt: number;
  paths: ListedPath[];
  expiryTimer: ReturnType<typeof setTimeout>;
}

interface PendingListing {
  root: string;
  invalidated: boolean;
  promise: Promise<ListedPath[]>;
}

const pendingListings = new Map<string, PendingListing>();
const cachedListings = new Map<string, CachedListing>();
let cacheInvalidationGeneration = 0;

const MAX_CACHED_LISTINGS = 64;
const CACHED_LISTING_REFRESH_AFTER_MS = 2_000;
const CACHED_LISTING_MAX_AGE_MS = 30_000;
const GIT_LS_FILES_TIMEOUT_MS = 5_000;
const GIT_LS_FILES_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const FILESYSTEM_WALK_CONCURRENCY = 16;
const LSTAT_CONCURRENCY = 32;

const RANKING_CHUNK_SIZE = 10_000;
const CHUNKED_RANKING_LANE = "chunked-ranking";
const chunkedRankingLanes = new Map<string, Promise<void>>();

const ALWAYS_EXCLUDED_NAMES: ReadonlySet<string> = new Set([".git"]);

function getListingCacheKey(args: ListWorkspacePathsArgs): string {
  return JSON.stringify([
    args.root,
    args.includeHidden,
    [...new Set(args.excludeNames)].sort(),
    args.respectGitIgnore,
    args.includeFiles,
    args.includeDirectories,
  ]);
}

function isPathWithinOrEqual(parent: string, child: string): boolean {
  if (parent === child) return true;
  const prefix = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`;
  return child.startsWith(prefix);
}

function pathsOverlap(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return (
    isPathWithinOrEqual(normalizedLeft, normalizedRight) ||
    isPathWithinOrEqual(normalizedRight, normalizedLeft)
  );
}

function deleteCachedListing(key: string): void {
  const existing = cachedListings.get(key);
  if (existing === undefined) return;
  clearTimeout(existing.expiryTimer);
  cachedListings.delete(key);
}

function getFreshCachedListing(key: string): CachedListing | undefined {
  const cached = cachedListings.get(key);
  if (cached === undefined) return undefined;
  const ageMs = Date.now() - cached.completedAt;
  if (ageMs >= CACHED_LISTING_MAX_AGE_MS) {
    deleteCachedListing(key);
    return undefined;
  }
  cachedListings.delete(key);
  cachedListings.set(key, cached);
  return cached;
}

export function invalidateWorkspacePathCache(rootPath?: string): void {
  cacheInvalidationGeneration += 1;
  if (rootPath === undefined) {
    for (const cached of cachedListings.values()) {
      clearTimeout(cached.expiryTimer);
    }
    cachedListings.clear();
    for (const pending of pendingListings.values()) {
      pending.invalidated = true;
    }
    pendingListings.clear();
    return;
  }
  for (const [key, cached] of cachedListings) {
    if (pathsOverlap(cached.root, rootPath)) {
      clearTimeout(cached.expiryTimer);
      cachedListings.delete(key);
    }
  }
  for (const [key, pending] of pendingListings) {
    if (pathsOverlap(pending.root, rootPath)) {
      pending.invalidated = true;
      pendingListings.delete(key);
    }
  }
}

export function listWorkspacePathCandidates(
  args: ListWorkspacePathCandidatesArgs,
): Promise<ListedPath[]> {
  const key = getListingCacheKey(args);
  const cached = getFreshCachedListing(key);
  if (cached !== undefined) {
    if (Date.now() - cached.completedAt >= CACHED_LISTING_REFRESH_AFTER_MS) {
      void refreshWorkspacePaths(key, args).catch(() => undefined);
    }
    return Promise.resolve(
      args.query ? cached.paths : cached.paths.slice(0, args.limit + 1),
    );
  }
  if (args.query) {
    return refreshWorkspacePaths(key, args);
  }
  const pending = pendingListings.get(key);
  if (pending !== undefined) {
    return pending.promise.then((paths) => paths.slice(0, args.limit + 1));
  }
  return discoverUnqueriedCandidates(key, args);
}

async function discoverUnqueriedCandidates(
  key: string,
  args: ListWorkspacePathCandidatesArgs,
): Promise<ListedPath[]> {
  const startGeneration = cacheInvalidationGeneration;
  const maxPaths = args.limit + 1;
  if (args.respectGitIgnore) {
    const gitPaths = await tryDiscoverGitWorkspacePaths(args);
    if (gitPaths !== null) {
      if (startGeneration === cacheInvalidationGeneration) {
        cacheListing(key, args.root, gitPaths, Date.now());
      }
      return gitPaths.slice(0, maxPaths);
    }
  }
  const paths = await discoverWorkspacePathsWithFilesystem(args, maxPaths);
  if (
    paths.length < maxPaths &&
    startGeneration === cacheInvalidationGeneration
  ) {
    cacheListing(key, args.root, paths, Date.now());
  }
  return paths;
}

export function listWorkspacePaths(
  args: ListWorkspacePathsArgs,
): Promise<ListedPath[]> {
  const key = getListingCacheKey(args);
  const cached = getFreshCachedListing(key);
  if (cached === undefined) {
    return refreshWorkspacePaths(key, args);
  }
  if (Date.now() - cached.completedAt >= CACHED_LISTING_REFRESH_AFTER_MS) {
    void refreshWorkspacePaths(key, args).catch(() => undefined);
  }
  return Promise.resolve(cached.paths);
}

function refreshWorkspacePaths(
  key: string,
  args: ListWorkspacePathsArgs,
): Promise<ListedPath[]> {
  const existing = pendingListings.get(key);
  if (existing !== undefined) return existing.promise;
  const entry: PendingListing = {
    root: args.root,
    invalidated: false,
    promise: Promise.resolve([]),
  };
  const listing = discoverWorkspacePaths(args, Number.POSITIVE_INFINITY)
    .then(
      (paths) => {
        if (!entry.invalidated) {
          cacheListing(key, args.root, paths, Date.now());
        }
        return paths;
      },
      (error: unknown) => {
        if (!entry.invalidated) {
          deleteCachedListing(key);
        }
        throw error;
      },
    )
    .finally(() => {
      if (pendingListings.get(key) === entry) {
        pendingListings.delete(key);
      }
    });
  entry.promise = listing;
  pendingListings.set(key, entry);
  return listing;
}

function cacheListing(
  key: string,
  root: string,
  paths: ListedPath[],
  completedAt: number,
): void {
  deleteCachedListing(key);
  const listing: CachedListing = {
    root,
    completedAt,
    paths,
    expiryTimer: setTimeout(() => {
      if (cachedListings.get(key) === listing) {
        cachedListings.delete(key);
      }
    }, CACHED_LISTING_MAX_AGE_MS).unref(),
  };
  cachedListings.set(key, listing);
  while (cachedListings.size > MAX_CACHED_LISTINGS) {
    const oldest = cachedListings.entries().next().value;
    if (oldest === undefined) break;
    clearTimeout(oldest[1].expiryTimer);
    cachedListings.delete(oldest[0]);
  }
}

function isExcludedRelativePath(
  relativePath: string,
  includeHidden: boolean,
  excludeNames: ReadonlySet<string>,
): boolean {
  if (includeHidden && excludeNames.size === 0) {
    return (
      relativePath === ".git" ||
      relativePath.startsWith(".git/") ||
      relativePath.endsWith("/.git") ||
      relativePath.includes("/.git/")
    );
  }
  let segmentStart = 0;
  for (let index = 0; index <= relativePath.length; index += 1) {
    if (
      index === relativePath.length ||
      relativePath.charCodeAt(index) === 47
    ) {
      const segment = relativePath.slice(segmentStart, index);
      if (
        ALWAYS_EXCLUDED_NAMES.has(segment) ||
        excludeNames.has(segment) ||
        (!includeHidden && segment.startsWith("."))
      ) {
        return true;
      }
      if (
        excludeNames.size > 0 &&
        excludeNames.has(relativePath.slice(0, index))
      ) {
        return true;
      }
      segmentStart = index + 1;
    }
  }
  return false;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        await worker(items[currentIndex]!);
      }
    }),
  );
}

async function lstatOrNull(targetPath: string) {
  try {
    return await fs.lstat(targetPath);
  } catch {
    return null;
  }
}

async function collectEmptyDirectories(args: {
  dir: string;
  root: string;
  relativePath: string;
  includeHidden: boolean;
  excludeNames: ReadonlySet<string>;
  directoryPaths: Set<string>;
}): Promise<boolean> {
  let entries;
  try {
    entries = await fs.readdir(args.dir, { withFileTypes: true });
  } catch {
    return false;
  }
  let hasAnyEntry = false;
  let hasEmptySubdir = false;
  for (const entry of entries) {
    if (ALWAYS_EXCLUDED_NAMES.has(entry.name)) continue;
    if (args.excludeNames.has(entry.name)) continue;
    if (!args.includeHidden && entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) continue;
    const childRelativePath = `${args.relativePath}/${entry.name}`;
    if (args.excludeNames.has(childRelativePath)) continue;
    hasAnyEntry = true;
    if (!entry.isDirectory()) continue;
    const childEmpty = await collectEmptyDirectories({
      dir: path.join(args.dir, entry.name),
      root: args.root,
      relativePath: childRelativePath,
      includeHidden: args.includeHidden,
      excludeNames: args.excludeNames,
      directoryPaths: args.directoryPaths,
    });
    if (childEmpty) {
      hasEmptySubdir = true;
    }
  }
  if (!hasAnyEntry || hasEmptySubdir) {
    args.directoryPaths.add(args.relativePath);
    return true;
  }
  return false;
}

function posixBaseName(relativePath: string): string {
  const slashIndex = relativePath.lastIndexOf("/");
  return slashIndex === -1 ? relativePath : relativePath.slice(slashIndex + 1);
}

function addParentDirectories(
  relativePath: string,
  directoryPaths: Set<string>,
): void {
  let slashIndex = relativePath.lastIndexOf("/");
  while (slashIndex !== -1) {
    const parent = relativePath.slice(0, slashIndex);
    if (directoryPaths.has(parent)) return;
    directoryPaths.add(parent);
    slashIndex = parent.lastIndexOf("/");
  }
}

async function tryDiscoverGitWorkspacePaths(
  args: ListWorkspacePathsArgs,
): Promise<ListedPath[] | null> {
  const gitOptions = {
    cwd: args.root,
    timeoutMs: GIT_LS_FILES_TIMEOUT_MS,
    allowFailure: true,
    maxBufferBytes: GIT_LS_FILES_MAX_BUFFER_BYTES,
  };
  let cachedResult;
  let deletedResult;
  let othersResult;
  try {
    [cachedResult, deletedResult, othersResult] = await Promise.all([
      runGit(["ls-files", "--cached", "-s", "-z"], gitOptions),
      runGit(["ls-files", "--deleted", "-z"], gitOptions),
      runGit(
        ["ls-files", "--others", "--exclude-standard", "--directory", "-z"],
        gitOptions,
      ),
    ]);
  } catch {
    return null;
  }

  if (
    cachedResult.exitCode !== 0 ||
    deletedResult.exitCode !== 0 ||
    othersResult.exitCode !== 0
  ) {
    return null;
  }

  const excludeNames = new Set(args.excludeNames);
  const deletedPaths = new Set<string>();
  for (const entry of deletedResult.stdout.split("\0")) {
    if (entry.length > 0) {
      deletedPaths.add(normalizeListedPath(entry));
    }
  }

  const filePaths = new Set<string>();
  const directoryPaths = new Set<string>();
  const submoduleDirs: string[] = [];

  for (const entry of cachedResult.stdout.split("\0")) {
    if (entry.length === 0) continue;
    const tabIndex = entry.indexOf("\t");
    if (tabIndex === -1) continue;
    const modeEnd = entry.indexOf(" ");
    const mode = modeEnd === -1 ? "" : entry.slice(0, modeEnd);
    if (mode === "120000") continue;
    const relativePath = normalizeListedPath(entry.slice(tabIndex + 1));
    if (relativePath.length === 0 || deletedPaths.has(relativePath)) continue;
    if (isExcludedRelativePath(relativePath, args.includeHidden, excludeNames))
      continue;
    if (mode === "160000") {
      submoduleDirs.push(relativePath);
      continue;
    }
    filePaths.add(relativePath);
  }

  const untrackedFileCandidates: string[] = [];
  const untrackedDirCandidates: string[] = [];
  for (const entry of othersResult.stdout.split("\0")) {
    if (entry.length === 0) continue;
    const normalized = normalizeListedPath(entry);
    if (normalized.endsWith("/")) {
      const dirPath = normalized.slice(0, -1);
      if (
        dirPath.length > 0 &&
        !isExcludedRelativePath(dirPath, args.includeHidden, excludeNames)
      ) {
        untrackedDirCandidates.push(dirPath);
      }
      continue;
    }
    if (!isExcludedRelativePath(normalized, args.includeHidden, excludeNames)) {
      untrackedFileCandidates.push(normalized);
    }
  }

  await runWithConcurrency(
    untrackedFileCandidates,
    LSTAT_CONCURRENCY,
    async (relativePath) => {
      const stat = await lstatOrNull(path.join(args.root, relativePath));
      if (stat === null || stat.isSymbolicLink() || stat.isDirectory()) return;
      filePaths.add(relativePath);
    },
  );

  const walkDirs: string[] = [...submoduleDirs];
  const regularUntrackedDirs: string[] = [];

  await runWithConcurrency(
    untrackedDirCandidates,
    LSTAT_CONCURRENCY,
    async (dirPath) => {
      const fullDir = path.join(args.root, dirPath);
      const stat = await lstatOrNull(fullDir);
      if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) return;
      const nestedGit = await lstatOrNull(path.join(fullDir, ".git"));
      if (nestedGit !== null) {
        walkDirs.push(dirPath);
      } else {
        regularUntrackedDirs.push(dirPath);
      }
    },
  );

  if (regularUntrackedDirs.length > 0) {
    let expandedResult = null;
    try {
      expandedResult = await runGit(
        [
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z",
          "--",
          ...regularUntrackedDirs,
        ],
        gitOptions,
      );
    } catch {
      expandedResult = null;
    }

    if (expandedResult !== null && expandedResult.exitCode === 0) {
      const expandedFiles: string[] = [];
      for (const entry of expandedResult.stdout.split("\0")) {
        if (entry.length === 0) continue;
        const normalized = normalizeListedPath(entry);
        if (normalized.endsWith("/")) {
          const nestedDir = normalized.slice(0, -1);
          if (
            nestedDir.length > 0 &&
            !isExcludedRelativePath(nestedDir, args.includeHidden, excludeNames)
          ) {
            walkDirs.push(nestedDir);
          }
          continue;
        }
        if (
          !isExcludedRelativePath(normalized, args.includeHidden, excludeNames)
        ) {
          expandedFiles.push(normalized);
        }
      }
      await runWithConcurrency(
        expandedFiles,
        LSTAT_CONCURRENCY,
        async (relativePath) => {
          const stat = await lstatOrNull(path.join(args.root, relativePath));
          if (stat === null || stat.isSymbolicLink() || stat.isDirectory())
            return;
          filePaths.add(relativePath);
        },
      );
      if (args.includeDirectories) {
        await runWithConcurrency(
          regularUntrackedDirs,
          FILESYSTEM_WALK_CONCURRENCY,
          async (dirPath) => {
            await collectEmptyDirectories({
              dir: path.join(args.root, dirPath),
              root: args.root,
              relativePath: dirPath,
              includeHidden: args.includeHidden,
              excludeNames,
              directoryPaths,
            });
          },
        );
      }
    } else {
      for (const dirPath of regularUntrackedDirs) {
        walkDirs.push(dirPath);
      }
    }
  }

  if (walkDirs.length > 0) {
    await runWithConcurrency(
      walkDirs,
      FILESYSTEM_WALK_CONCURRENCY,
      async (dirPath) => {
        const fullDir = path.join(args.root, dirPath);
        const stat = await lstatOrNull(fullDir);
        if (stat === null || stat.isSymbolicLink() || !stat.isDirectory())
          return;
        if (args.includeDirectories) {
          directoryPaths.add(dirPath);
        }
        const walked: ListedPath[] = [];
        try {
          await listPathsConcurrently({
            dir: fullDir,
            root: args.root,
            includeHidden: args.includeHidden,
            excludeNames,
            ignoredPaths: EMPTY_STRING_SET,
            includeFiles: args.includeFiles,
            includeDirectories: args.includeDirectories,
            results: walked,
          });
        } catch {
          return;
        }
        for (const item of walked) {
          if (item.kind === "directory") {
            directoryPaths.add(item.path);
          } else {
            filePaths.add(item.path);
          }
        }
      },
    );
  }

  if (args.includeDirectories) {
    let lastParent = "";
    for (const filePath of filePaths) {
      const slashIndex = filePath.lastIndexOf("/");
      if (slashIndex === -1) continue;
      const parent = filePath.slice(0, slashIndex);
      if (parent === lastParent) continue;
      lastParent = parent;
      if (!directoryPaths.has(parent)) {
        directoryPaths.add(parent);
        addParentDirectories(parent, directoryPaths);
      }
    }
    for (const dirPath of [...directoryPaths]) {
      addParentDirectories(dirPath, directoryPaths);
    }
    if (deletedPaths.size > 0) {
      const deletedParents = new Set<string>();
      for (const deletedPath of deletedPaths) {
        const slashIndex = deletedPath.lastIndexOf("/");
        if (slashIndex === -1) continue;
        const parent = deletedPath.slice(0, slashIndex);
        if (
          !directoryPaths.has(parent) &&
          !isExcludedRelativePath(parent, args.includeHidden, excludeNames)
        ) {
          deletedParents.add(parent);
        }
      }
      await runWithConcurrency(
        [...deletedParents],
        FILESYSTEM_WALK_CONCURRENCY,
        async (parentPath) => {
          const added = await collectEmptyDirectories({
            dir: path.join(args.root, parentPath),
            root: args.root,
            relativePath: parentPath,
            includeHidden: args.includeHidden,
            excludeNames,
            directoryPaths,
          });
          if (added) {
            addParentDirectories(parentPath, directoryPaths);
          }
        },
      );
    }
  }

  const results: ListedPath[] = [];
  if (args.includeDirectories) {
    for (const dirPath of directoryPaths) {
      results.push({
        kind: "directory",
        path: dirPath,
        name: posixBaseName(dirPath),
      });
    }
  }
  if (args.includeFiles) {
    for (const filePath of filePaths) {
      results.push({
        kind: "file",
        path: filePath,
        name: posixBaseName(filePath),
      });
    }
  }
  results.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  return results;
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

async function discoverWorkspacePaths(
  args: ListWorkspacePathsArgs,
  maxPaths: number,
): Promise<ListedPath[]> {
  if (args.respectGitIgnore) {
    const gitPaths = await tryDiscoverGitWorkspacePaths(args);
    if (gitPaths !== null) {
      return Number.isFinite(maxPaths) ? gitPaths.slice(0, maxPaths) : gitPaths;
    }
  }
  return discoverWorkspacePathsWithFilesystem(args, maxPaths);
}

async function discoverWorkspacePathsWithFilesystem(
  args: ListWorkspacePathsArgs,
  maxPaths: number,
): Promise<ListedPath[]> {
  const results: ListedPath[] = [];
  const excludeNames = new Set(args.excludeNames);
  if (Number.isFinite(maxPaths)) {
    await listPathsRecursively({
      dir: args.root,
      root: args.root,
      includeHidden: args.includeHidden,
      excludeNames,
      ignoredPaths: EMPTY_STRING_SET,
      includeFiles: args.includeFiles,
      includeDirectories: args.includeDirectories,
      maxPaths,
      results,
    });
    return results;
  }
  await listPathsConcurrently({
    dir: args.root,
    root: args.root,
    includeHidden: args.includeHidden,
    excludeNames,
    ignoredPaths: EMPTY_STRING_SET,
    includeFiles: args.includeFiles,
    includeDirectories: args.includeDirectories,
    results,
  });
  return results;
}

function shouldIncludePath(
  pathKind: HostPathEntryKind,
  inclusion: PathListInclusion,
): boolean {
  return pathKind === "directory"
    ? inclusion.includeDirectories
    : inclusion.includeFiles;
}

function toFileListEntry(pathEntry: ListedPath): FileListEntry {
  return {
    path: pathEntry.path,
    name: pathEntry.name,
  };
}

function toListedFile(filePath: string): ListedPath {
  return {
    kind: "file",
    path: filePath,
    name: path.basename(filePath),
  };
}

export function normalizeListedPath(relativePath: string): string {
  return relativePath.includes("\\")
    ? relativePath.replace(/\\/g, "/")
    : relativePath;
}

export async function finalizeListedFiles(
  args: FinalizeListedFilesArgs,
): Promise<FinalizedFileList> {
  const result = await finalizeListedPaths({
    paths: args.filePaths.map(toListedFile),
    limit: args.limit,
    includeFiles: true,
    includeDirectories: false,
    signal: args.signal,
    ...(args.query ? { query: args.query } : {}),
  });

  return {
    files: result.paths.map(toFileListEntry),
    truncated: result.truncated,
  };
}

function matchListedPaths<T extends ListedPath>(
  items: readonly T[],
  query: string,
  limit: number,
) {
  return fuzzyMatchPaths({
    items,
    query,
    getPath: (pathEntry) => pathEntry.path,
    limit,
  });
}

function throwIfPathSearchCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ExpectedCommandDispatchError(
      "cancelled",
      "Path search was cancelled",
    );
  }
}

async function rankListedPathsInChunks<T extends ListedPath>(
  items: readonly T[],
  query: string,
  limit: number,
  signal: AbortSignal,
) {
  const candidates: T[] = [];
  for (let start = 0; start < items.length; start += RANKING_CHUNK_SIZE) {
    await yieldToEventLoop();
    throwIfPathSearchCancelled(signal);
    const chunk = items.slice(start, start + RANKING_CHUNK_SIZE);
    for (const match of matchListedPaths(chunk, query, limit)) {
      candidates.push(match.item);
    }
  }
  await yieldToEventLoop();
  throwIfPathSearchCancelled(signal);
  return matchListedPaths(candidates, query, limit);
}

async function rankListedPaths<T extends ListedPath>(
  items: readonly T[],
  query: string,
  limit: number,
  signal: AbortSignal,
) {
  if (items.length <= RANKING_CHUNK_SIZE) {
    return matchListedPaths(items, query, limit);
  }
  return runInSerialLane(chunkedRankingLanes, CHUNKED_RANKING_LANE, () =>
    rankListedPathsInChunks(items, query, limit, signal),
  );
}

export async function finalizeListedPaths<T extends ListedPath>(
  args: FinalizeListedPathsArgs<T>,
): Promise<FinalizedPathList<T>> {
  throwIfPathSearchCancelled(args.signal);
  const pathEntries = args.paths.filter((pathEntry) =>
    shouldIncludePath(pathEntry.kind, args),
  );
  let rankedEntries: RankedPath<T>[];

  if (args.query) {
    const matches = await rankListedPaths(
      pathEntries,
      args.query,
      args.limit + 1,
      args.signal,
    );
    rankedEntries = matches.map((match) => ({
      ...match.item,
      score: match.score,
      positions: match.positions,
    }));
  } else {
    rankedEntries = pathEntries.slice(0, args.limit + 1).map((pathEntry) => ({
      ...pathEntry,
      score: 0,
      positions: [],
    }));
  }

  let truncated = false;
  if (rankedEntries.length > args.limit) {
    rankedEntries = rankedEntries.slice(0, args.limit);
    truncated = true;
  }

  return {
    paths: rankedEntries,
    truncated,
  };
}

interface ListPathsConcurrentlyArgs extends PathListInclusion {
  dir: string;
  root: string;
  includeHidden: boolean;
  excludeNames: ReadonlySet<string>;
  ignoredPaths: ReadonlySet<string>;
  results: ListedPath[];
}

interface SubtreeEntry {
  directoryEntry: ListedPath | null;
  fullPath: string;
  fileEntry: ListedPath | null;
}

async function listPathsConcurrently(
  args: ListPathsConcurrentlyArgs,
): Promise<void> {
  let active = 0;
  const waiters: Array<() => void> = [];

  const acquire = async (): Promise<void> => {
    if (active < FILESYSTEM_WALK_CONCURRENCY) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      waiters.push(resolve);
    });
    active += 1;
  };

  const release = (): void => {
    active -= 1;
    const next = waiters.shift();
    if (next !== undefined) next();
  };

  const walk = async (dir: string): Promise<ListedPath[]> => {
    await acquire();
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } finally {
      release();
    }

    const ordered: SubtreeEntry[] = [];
    const childTasks: Array<Promise<ListedPath[]> | null> = [];

    for (const entry of entries) {
      if (ALWAYS_EXCLUDED_NAMES.has(entry.name)) continue;
      if (args.excludeNames.has(entry.name)) continue;
      if (!args.includeHidden && entry.name.startsWith(".")) continue;
      if (entry.isSymbolicLink()) continue;

      const fullPath = path.join(dir, entry.name);
      const relativePath = normalizeListedPath(
        path.relative(args.root, fullPath),
      );
      if (
        args.excludeNames.has(relativePath) ||
        args.ignoredPaths.has(relativePath)
      ) {
        continue;
      }

      if (entry.isDirectory()) {
        ordered.push({
          directoryEntry: args.includeDirectories
            ? { kind: "directory", path: relativePath, name: entry.name }
            : null,
          fullPath,
          fileEntry: null,
        });
        childTasks.push(walk(fullPath));
      } else if (args.includeFiles) {
        ordered.push({
          directoryEntry: null,
          fullPath,
          fileEntry: { kind: "file", path: relativePath, name: entry.name },
        });
        childTasks.push(null);
      }
    }

    const resolvedChildren = await Promise.all(
      childTasks.map((task) => task ?? Promise.resolve(null)),
    );

    const out: ListedPath[] = [];
    for (let index = 0; index < ordered.length; index += 1) {
      const item = ordered[index]!;
      if (item.directoryEntry !== null) {
        out.push(item.directoryEntry);
      }
      const childPaths = resolvedChildren[index];
      if (childPaths !== null) {
        for (const childPath of childPaths) {
          out.push(childPath);
        }
      } else if (item.fileEntry !== null) {
        out.push(item.fileEntry);
      }
    }
    return out;
  };

  const collected = await walk(args.dir);
  for (const item of collected) {
    args.results.push(item);
  }
}

async function listPathsRecursively(
  args: ListPathsRecursivelyArgs,
): Promise<void> {
  if (args.results.length >= args.maxPaths) return;
  const entries = await fs.readdir(args.dir, { withFileTypes: true });
  const results = args.results;
  for (const entry of entries) {
    if (results.length >= args.maxPaths) return;
    if (ALWAYS_EXCLUDED_NAMES.has(entry.name)) continue;
    if (args.excludeNames.has(entry.name)) continue;
    if (!args.includeHidden && entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) continue;

    const fullPath = path.join(args.dir, entry.name);
    const relativePath = normalizeListedPath(
      path.relative(args.root, fullPath),
    );
    if (
      args.excludeNames.has(relativePath) ||
      args.ignoredPaths.has(relativePath)
    )
      continue;
    if (entry.isDirectory()) {
      if (args.includeDirectories) {
        results.push({
          kind: "directory",
          path: relativePath,
          name: entry.name,
        });
      }
      await listPathsRecursively({
        ...args,
        dir: fullPath,
      });
      continue;
    }

    if (args.includeFiles) {
      results.push({
        kind: "file",
        path: relativePath,
        name: entry.name,
      });
    }
  }
}
