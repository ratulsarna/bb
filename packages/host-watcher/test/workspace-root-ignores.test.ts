import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import parcelWatcher from "@parcel/watcher";
import { createDeferredPromise, initRepo, makeTempDir } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchWorkspaceStatus } from "../src/watch-status.js";
import type { WorkspaceStatusChangeEvent } from "../src/watch-status-types.js";
import {
  resolveWorkspaceRootIgnores,
  WORKSPACE_ROOT_FALLBACK_IGNORED_DIRECTORY_NAMES,
} from "../src/workspace-root-ignores.js";

const execFileAsync = promisify(execFile);
const realParcelSubscribe = parcelWatcher.subscribe.bind(parcelWatcher);

const NESTED_REPOS = 4;
const PACKAGES_PER_NESTED_REPO = 300;
const TEST_TIMEOUT_MS = 60_000;
const MAX_EXPECTED_WATCHES = 20;

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd, encoding: "utf8" });
}

async function buildUmbrellaRoot(args: {
  gitRoot: boolean;
  nestedRepos?: number;
  packagesPerNestedRepo?: number;
}): Promise<{
  root: string;
  nestedDirCount: number;
}> {
  const root = await makeTempDir("bb-1779-umbrella-");
  if (args.gitRoot) {
    await initRepo(root);
  }
  const nestedRepos = args.nestedRepos ?? NESTED_REPOS;
  const packagesPerNestedRepo =
    args.packagesPerNestedRepo ?? PACKAGES_PER_NESTED_REPO;
  let nestedDirCount = 0;
  for (let i = 0; i < nestedRepos; i += 1) {
    const child = path.join(root, "apps", `child-${i}`);
    await fs.mkdir(child, { recursive: true });
    await initRepo(child);
    await fs.writeFile(
      path.join(child, ".gitignore"),
      "node_modules/\ndist/\n",
    );
    await git(child, "add", ".gitignore");
    await git(child, "commit", "-q", "-m", "ignore build output");
    await fs.mkdir(path.join(child, "dist"), { recursive: true });
    await fs.writeFile(path.join(child, "dist", "bundle.js"), "bundle\n");
    await Promise.all(
      Array.from({ length: packagesPerNestedRepo }, async (_unused, p) => {
        const pkgLib = path.join(child, "node_modules", `pkg-${p}`, "lib");
        await fs.mkdir(pkgLib, { recursive: true });
        await fs.writeFile(
          path.join(pkgLib, "index.js"),
          "module.exports={}\n",
        );
      }),
    );
    nestedDirCount += packagesPerNestedRepo * 2;
  }
  return { root: await fs.realpath(root), nestedDirCount };
}

function countInotifyWatches(): number {
  const fdinfoDir = "/proc/self/fdinfo";
  let count = 0;
  for (const fd of fsSync.readdirSync(fdinfoDir)) {
    try {
      const info = fsSync.readFileSync(path.join(fdinfoDir, fd), "utf8");
      count += info
        .split("\n")
        .filter((line) => line.startsWith("inotify wd:")).length;
    } catch {}
  }
  return count;
}

async function measureWorkspaceRootWatch(root: string): Promise<{
  ignore: Array<string | RegExp> | undefined;
  watches: number;
}> {
  const seenOptions: Array<{
    dir: string;
    ignore: Array<string | RegExp> | undefined;
  }> = [];
  vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
    async (dir, cb, opts) => {
      seenOptions.push({ dir, ignore: opts?.ignore });
      return realParcelSubscribe(dir, cb, opts);
    },
  );
  const baselineWatches = countInotifyWatches();
  let ready!: () => void;
  const readyPromise = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const stop = watchWorkspaceStatus(root, {
    onChange: () => undefined,
    onReady: () => ready(),
    onWatchError: () => undefined,
  });
  try {
    await readyPromise;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const realRoot = fsSync.realpathSync(root);
    const workspaceRootSubscribe = seenOptions.find(
      (o) => o.dir === root || o.dir === realRoot,
    );
    return {
      ignore: workspaceRootSubscribe?.ignore,
      watches: countInotifyWatches() - baselineWatches,
    };
  } finally {
    await stop();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(process.platform !== "linux")(
  "workspace root watch ignores nested heavy directories (#1779)",
  () => {
    it(
      "does not watch nested node_modules or .git under a git umbrella root",
      async () => {
        const { root, nestedDirCount } = await buildUmbrellaRoot({
          gitRoot: true,
        });
        const { ignore, watches } = await measureWorkspaceRootWatch(root);
        expect(nestedDirCount).toBeGreaterThan(MAX_EXPECTED_WATCHES);
        expect(ignore).toContain(".git");
        expect(ignore).toContain("**/node_modules/**");
        expect(ignore).toContain("apps/child-0/dist");
        expect(watches).toBeLessThan(MAX_EXPECTED_WATCHES);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "does not watch nested node_modules or .git under a non-git root",
      async () => {
        const { root, nestedDirCount } = await buildUmbrellaRoot({
          gitRoot: false,
        });
        const { ignore, watches } = await measureWorkspaceRootWatch(root);
        expect(nestedDirCount).toBeGreaterThan(MAX_EXPECTED_WATCHES);
        expect(ignore).not.toContain(".git");
        expect(ignore).toContain("**/node_modules/**");
        expect(ignore).toContain("apps/child-0/dist");
        expect(watches).toBeLessThan(MAX_EXPECTED_WATCHES);
      },
      TEST_TIMEOUT_MS,
    );
  },
);

describe("workspace root watch events inside nested heavy directories (#1779)", () => {
  it.each([
    { gitRoot: true, rootKind: "git" },
    { gitRoot: false, rootKind: "non-git" },
  ])(
    "does not report changes inside nested Git-ignored directories or nested .git under a $rootKind root",
    async ({ gitRoot }) => {
      const { root } = await buildUmbrellaRoot({
        gitRoot,
        nestedRepos: 1,
        packagesPerNestedRepo: 1,
      });
      const realRoot = fsSync.realpathSync(root);
      const nestedPackageFile = path.join(
        realRoot,
        "apps",
        "child-0",
        "node_modules",
        "pkg-0",
        "lib",
        "index.js",
      );
      const nestedBuildFile = path.join(
        realRoot,
        "apps",
        "child-0",
        "dist",
        "bundle.js",
      );
      const nestedGitFile = path.join(
        realRoot,
        "apps",
        "child-0",
        ".git",
        "bb-marker",
      );
      const readyFile = path.join(realRoot, "apps", "child-0", "ready.txt");
      const visibleFile = path.join(realRoot, "apps", "child-0", "visible.txt");
      const events: WorkspaceStatusChangeEvent[] = [];
      const ready = createDeferredPromise<void>();
      const failed = createDeferredPromise<never>();
      let stopped = false;
      const stop = watchWorkspaceStatus(root, {
        onChange: (event) => {
          events.push(event);
        },
        onReady: () => ready.resolve(),
        onWatchError: (error) => failed.reject(error),
      });
      try {
        await Promise.race([ready.promise, failed.promise]);
        await Promise.race([
          vi.waitFor(
            async () => {
              if (stopped) return;
              await fs.writeFile(readyFile, `${Date.now()}\n`);
              expect(events.flatMap((event) => event.changedPaths)).toContain(
                readyFile,
              );
            },
            { timeout: 10_000, interval: 100 },
          ),
          failed.promise,
        ]);

        await fs.writeFile(
          nestedPackageFile,
          "module.exports={changed:true}\n",
        );
        await fs.writeFile(nestedBuildFile, "rebuilt\n");
        await fs.writeFile(nestedGitFile, "marker\n");
        await fs.writeFile(visibleFile, "visible\n");
        await Promise.race([
          vi.waitFor(
            () => {
              expect(events.flatMap((event) => event.changedPaths)).toContain(
                visibleFile,
              );
            },
            { timeout: 10_000, interval: 100 },
          ),
          failed.promise,
        ]);
        await Promise.race([
          new Promise((resolve) => setTimeout(resolve, 300)),
          failed.promise,
        ]);

        const changedPaths = events.flatMap((event) => event.changedPaths);
        expect(changedPaths).toContain(visibleFile);
        expect(changedPaths).not.toContain(nestedPackageFile);
        expect(changedPaths).not.toContain(nestedBuildFile);
        expect(changedPaths).not.toContain(nestedGitFile);
        expect(
          changedPaths.filter(
            (changedPath) =>
              changedPath.startsWith(path.join(realRoot, "apps")) &&
              (changedPath.includes(`${path.sep}node_modules${path.sep}`) ||
                changedPath.includes(`${path.sep}dist${path.sep}`) ||
                changedPath.includes(`${path.sep}.git${path.sep}`)),
          ),
        ).toEqual([]);
      } finally {
        stopped = true;
        await stop();
      }
    },
    TEST_TIMEOUT_MS,
  );
});

describe("workspace root ignore fallback when Git discovery fails", () => {
  it("does not ignore untracked ancestor directories that only contain ignored children", async () => {
    const root = await fs.realpath(
      await makeTempDir("bb-ignore-ancestor-pruning-"),
    );
    await initRepo(root);
    await fs.writeFile(
      path.join(root, ".gitignore"),
      "/apps/web/out/\n*.log\n",
      "utf8",
    );
    await git(root, "add", ".gitignore");
    await git(root, "commit", "-q", "-m", "add gitignore");
    await fs.mkdir(path.join(root, "apps", "web", "out", "chunks"), {
      recursive: true,
    });
    await fs.mkdir(path.join(root, "logs-only"), { recursive: true });
    await fs.writeFile(path.join(root, "logs-only", "debug.log"), "log\n");

    const result = await resolveWorkspaceRootIgnores({
      cwd: root,
      gitRoot: true,
      rootPath: root,
    });

    expect(result.failures).toEqual([]);
    expect(result.ignore).toContain("apps/web/out");
    expect(result.ignore).not.toContain("apps");
    expect(result.ignore).not.toContain("apps/web");
    expect(result.ignore).not.toContain("logs-only");
  });

  it("applies static fallback ignores and parses .gitignore directories without shelling out", async () => {
    const root = await fs.realpath(
      await makeTempDir("bb-ignore-fallback-parse-"),
    );
    await fs.writeFile(path.join(root, ".git"), "gitdir: /missing\n", "utf8");
    await fs.writeFile(
      path.join(root, ".gitignore"),
      [
        "# build outputs",
        "custom-gen/",
        "/apps/web/generated/",
        "packages/*/artifacts/",
        "*.log",
        "output.txt",
        "!vendor",
        "",
      ].join("\n"),
      "utf8",
    );

    const result = await resolveWorkspaceRootIgnores({
      cwd: root,
      gitRoot: true,
      rootPath: root,
    });

    expect(result.failures).toHaveLength(1);
    expect(result.ignore).toContain(".git");
    expect(result.ignore).toContain("*/**/.git/**");
    expect(result.ignore).toContain("**/node_modules/**");
    const braceGlob = result.ignore.find((entry) => entry.startsWith("**/{"));
    expect(braceGlob).toBeDefined();
    for (const dirName of WORKSPACE_ROOT_FALLBACK_IGNORED_DIRECTORY_NAMES) {
      if (dirName === "vendor") {
        expect(braceGlob).not.toContain(",vendor");
        expect(braceGlob).not.toContain("{vendor,");
      } else {
        expect(braceGlob).toContain(dirName);
      }
    }
    expect(braceGlob).toContain("custom-gen");
    expect(result.ignore).toContain("apps/web/generated");
    expect(result.ignore).toContain("**/packages/*/artifacts/**");
    expect(result.ignore).not.toContain("**/*.log/**");
    expect(result.ignore).not.toContain("**/output.txt/**");

    const filtered = await result.ignoredPathFilter.dropIgnoredPaths([
      path.join(root, "dist", "bundle.js"),
      path.join(root, "custom-gen", "schema.ts"),
      path.join(root, "apps", "web", "generated", "routes.ts"),
      path.join(root, "src", "index.ts"),
    ]);
    expect(filtered).toEqual([path.join(root, "src", "index.ts")]);
  });

  it.skipIf(process.platform !== "linux")(
    "prevents inotify watch explosion when Git discovery fails on a large repo",
    async () => {
      const root = await fs.realpath(
        await makeTempDir("bb-ignore-fallback-watches-"),
      );
      await fs.writeFile(path.join(root, ".git"), "gitdir: /missing\n", "utf8");
      await fs.writeFile(
        path.join(root, ".gitignore"),
        "custom-cache/\n/apps/web/out/\n",
        "utf8",
      );
      for (const heavyDir of [
        "dist",
        "build",
        ".turbo",
        ".next",
        "target",
        ".venv",
        "custom-cache",
        path.join("apps", "web", "out"),
      ]) {
        await Promise.all(
          Array.from({ length: 40 }, (_unused, index) =>
            fs.mkdir(path.join(root, heavyDir, `sub-${index}`), {
              recursive: true,
            }),
          ),
        );
      }

      const { ignore, watches } = await measureWorkspaceRootWatch(root);
      const braceGlob = ignore?.find(
        (entry): entry is string =>
          typeof entry === "string" && entry.startsWith("**/{"),
      );
      expect(braceGlob).toContain("dist");
      expect(braceGlob).toContain("custom-cache");
      expect(ignore).toContain("apps/web/out");
      expect(watches).toBeLessThan(MAX_EXPECTED_WATCHES);
    },
    TEST_TIMEOUT_MS,
  );

  it("respects !dist/ and !build negations during fallback and restores full watching on the next successful refresh", async () => {
    const root = await fs.realpath(
      await makeTempDir("bb-ignore-fallback-recovery-"),
    );
    await initRepo(root);
    await fs.writeFile(
      path.join(root, ".gitignore"),
      "!dist/\n!build\n.turbo/\n",
      "utf8",
    );
    await fs.mkdir(path.join(root, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(root, "dist", "tracked.js"),
      "export const v = 1;\n",
      "utf8",
    );
    await fs.mkdir(path.join(root, ".turbo"), { recursive: true });
    await fs.writeFile(path.join(root, ".turbo", "cache.bin"), "cached\n");
    await git(root, "add", ".gitignore", "dist/tracked.js");
    await git(root, "commit", "-q", "-m", "track dist");

    const realDotGit = path.join(root, ".git");
    const backupDotGit = path.join(root, ".git-backup");
    await fs.rename(realDotGit, backupDotGit);
    await fs.writeFile(realDotGit, "gitdir: /missing\n", "utf8");

    const failedResult = await resolveWorkspaceRootIgnores({
      cwd: root,
      gitRoot: true,
      rootPath: root,
    });
    expect(failedResult.failures).toHaveLength(1);
    const failedBraceGlob = failedResult.ignore.find((entry) =>
      entry.startsWith("**/{"),
    );
    expect(failedBraceGlob).toBeDefined();
    expect(failedBraceGlob).not.toContain("{dist,");
    expect(failedBraceGlob).not.toContain(",dist,");
    expect(failedBraceGlob).not.toContain(",dist}");
    expect(failedBraceGlob).not.toContain("{build,");
    expect(failedBraceGlob).not.toContain(",build,");
    expect(failedBraceGlob).not.toContain(",build}");
    expect(failedBraceGlob).toContain(".turbo");

    const fallbackFiltered =
      await failedResult.ignoredPathFilter.dropIgnoredPaths([
        path.join(root, "dist", "tracked.js"),
        path.join(root, ".turbo", "cache.bin"),
      ]);
    expect(fallbackFiltered).toEqual([path.join(root, "dist", "tracked.js")]);

    await fs.rm(realDotGit, { force: true });
    await fs.rename(backupDotGit, realDotGit);
    await fs.writeFile(path.join(root, ".gitignore"), ".turbo/\n", "utf8");
    await git(root, "add", ".gitignore");
    await git(root, "commit", "-q", "-m", "remove explicit negations");

    const recoveredResult = await resolveWorkspaceRootIgnores({
      cwd: root,
      gitRoot: true,
      rootPath: root,
    });
    expect(recoveredResult.failures).toEqual([]);
    expect(recoveredResult.ignore).toContain(".turbo");
    expect(recoveredResult.ignore).not.toContain("dist");
    expect(recoveredResult.ignore.some((entry) => entry.includes("dist"))).toBe(
      false,
    );

    const events: WorkspaceStatusChangeEvent[] = [];
    const ready = createDeferredPromise<void>();
    const failed = createDeferredPromise<never>();
    const trackedDistFile = path.join(root, "dist", "tracked.js");
    const stop = watchWorkspaceStatus(root, {
      onChange: (event) => {
        events.push(event);
      },
      onReady: () => ready.resolve(),
      onWatchError: (error) => failed.reject(error),
    });
    try {
      await Promise.race([ready.promise, failed.promise]);
      await fs.writeFile(trackedDistFile, "export const v = 2;\n", "utf8");
      await Promise.race([
        vi.waitFor(
          () => {
            expect(events.flatMap((event) => event.changedPaths)).toContain(
              trackedDistFile,
            );
          },
          { timeout: 10_000, interval: 100 },
        ),
        failed.promise,
      ]);
    } finally {
      await stop();
    }
  });
});
