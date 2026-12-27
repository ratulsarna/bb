import { runGit } from "bb-environment-provider-host/git";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  isProvisionAbortError,
  throwIfProvisionAborted,
} from "bb-environment-provider-host/transcript";

export const WORKTREE_INCLUDE_FILE_NAME = ".worktreeinclude";
const COPY_CONCURRENCY = 16;

interface CopyWorktreeIncludeFilesArgs {
  sourcePath: string;
  targetPath: string;
  signal?: AbortSignal | undefined;
}

export interface CopyWorktreeIncludeFilesResult {
  ran: boolean;
  copied: string[];
  skipped: string[];
}

const EMPTY_RESULT: CopyWorktreeIncludeFilesResult = {
  ran: false,
  copied: [],
  skipped: [],
};

function hasPattern(contents: string): boolean {
  return contents
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .some((line) => line.length > 0 && !line.startsWith("#"));
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

async function readIncludeFile(sourcePath: string): Promise<string | null> {
  try {
    return await fs.readFile(
      path.join(sourcePath, WORKTREE_INCLUDE_FILE_NAME),
      "utf8",
    );
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }
    throw error;
  }
}

async function listMatchingFiles(
  sourcePath: string,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const result = await runGit(
    [
      "ls-files",
      "--others",
      "--ignored",
      `--exclude-from=${WORKTREE_INCLUDE_FILE_NAME}`,
      "-z",
    ],
    {
      cwd: sourcePath,
      ...(signal !== undefined ? { signal } : {}),
    },
  );
  return result.stdout.split("\0").filter(Boolean);
}

async function pathPresent(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw error;
  }
}

function isInside(parentRealPath: string, childRealPath: string): boolean {
  const relative = path.relative(parentRealPath, childRealPath);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function copyWorktreeIncludeFiles(
  args: CopyWorktreeIncludeFilesArgs,
): Promise<CopyWorktreeIncludeFilesResult> {
  throwIfProvisionAborted(args.signal);
  const contents = await readIncludeFile(args.sourcePath);
  if (contents === null || !hasPattern(contents)) {
    return EMPTY_RESULT;
  }

  const relativePaths = await listMatchingFiles(args.sourcePath, args.signal);
  if (relativePaths.length === 0) {
    return { ran: true, copied: [], skipped: [] };
  }

  let targetRealPath: string;
  try {
    targetRealPath = await fs.realpath(args.targetPath);
  } catch (error) {
    return {
      ran: true,
      copied: [],
      skipped: [`${args.targetPath}: ${describeError(error)}`],
    };
  }

  const outcomes = new Array<
    { kind: "copied" | "skipped"; value: string } | undefined
  >(relativePaths.length);
  const verifiedDirs = new Map<string, Promise<boolean>>([
    [targetRealPath, Promise.resolve(true)],
  ]);

  function ensureTargetDir(dirPath: string): Promise<boolean> {
    let pending = verifiedDirs.get(dirPath);
    if (pending === undefined) {
      pending = (async () => {
        await fs.mkdir(dirPath, { recursive: true });
        const parentRealPath = await fs.realpath(dirPath);
        return isInside(targetRealPath, parentRealPath);
      })();
      verifiedDirs.set(dirPath, pending);
    }
    return pending;
  }

  let nextIndex = 0;
  const workerCount = Math.min(COPY_CONCURRENCY, relativePaths.length);

  async function worker(): Promise<void> {
    while (true) {
      if (args.signal?.aborted) return;
      const index = nextIndex;
      if (index >= relativePaths.length) return;
      nextIndex = index + 1;
      const relativePath = relativePaths[index];
      if (relativePath === undefined) continue;
      const sourceFile = path.join(args.sourcePath, relativePath);
      const targetFile = path.join(targetRealPath, relativePath);
      try {
        const stats = await fs.lstat(sourceFile);
        if (stats.isSymbolicLink()) {
          outcomes[index] = {
            kind: "skipped",
            value: `${relativePath}: symlink`,
          };
          continue;
        }
        if (await pathPresent(targetFile)) {
          outcomes[index] = {
            kind: "skipped",
            value: `${relativePath}: already exists in the worktree`,
          };
          continue;
        }
        if (!(await ensureTargetDir(path.dirname(targetFile)))) {
          outcomes[index] = {
            kind: "skipped",
            value: `${relativePath}: destination escapes the worktree`,
          };
          continue;
        }
        await fs.copyFile(
          sourceFile,
          targetFile,
          fsConstants.COPYFILE_EXCL | fsConstants.COPYFILE_FICLONE,
        );
        outcomes[index] = { kind: "copied", value: relativePath };
      } catch (error) {
        if (isProvisionAbortError(error)) {
          throw error;
        }
        outcomes[index] = {
          kind: "skipped",
          value: `${relativePath}: ${describeError(error)}`,
        };
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  throwIfProvisionAborted(args.signal);

  const copied: string[] = [];
  const skipped: string[] = [];
  for (const outcome of outcomes) {
    if (outcome === undefined) continue;
    if (outcome.kind === "copied") copied.push(outcome.value);
    else skipped.push(outcome.value);
  }

  return { ran: true, copied, skipped };
}
