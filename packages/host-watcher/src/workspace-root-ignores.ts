import {
  execHostFileCallback as execFile,
  runVcsProcess,
  type VcsProcessPriority,
} from "@bb/process-utils";
import fs from "node:fs/promises";
import path from "node:path";
import { toWatchErrorMessage } from "./watch-error.js";

const WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS = [
  "*/**/.git/**",
  "**/node_modules/**",
  "**/.cache/**",
  "**/__pycache__/**",
];
export const WORKSPACE_ROOT_FALLBACK_IGNORED_DIRECTORY_NAMES = [
  "dist",
  "build",
  ".next",
  ".turbo",
  "target",
  ".venv",
  "venv",
  "vendor",
  "coverage",
  "out",
  ".nuxt",
  ".svelte-kit",
  ".parcel-cache",
  ".gradle",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
] as const;
const GLOB_META_PATTERN = /[*?[\]{}]/u;
const NESTED_REPOSITORY_SEARCH_SKIPPED_NAMES = new Set([
  ".git",
  "node_modules",
  ".cache",
  "__pycache__",
]);
const NESTED_REPOSITORY_SEARCH_MAX_DIRECTORIES = 5_000;
const REPOSITORY_STATUS_CONCURRENCY = 4;
const REPOSITORY_STATUS_TIMEOUT_MS = 5_000;
const REPOSITORY_STATUS_MAX_BUFFER_BYTES = 10 * 1024 * 1024;

interface RepositoryStatusDirectories {
  ignored: string[];
  untracked: string[];
}

interface DirectorySearchBudget {
  remaining: number;
}

export interface IgnoredPathFilter {
  dropIgnoredPaths: (changedPaths: string[]) => Promise<string[]>;
  forgetLateClassifications: () => void;
}

interface WorkspaceRootIgnores {
  failures: string[];
  ignore: string[];
  ignoredPathFilter: IgnoredPathFilter;
}

function runGit(args: {
  cwd: string;
  gitArgs: string[];
  input?: string;
  priority: VcsProcessPriority;
}): Promise<string> {
  return runVcsProcess(
    "git",
    args.gitArgs,
    () =>
      new Promise<string>((resolve, reject) => {
        const child = execFile(
          "git",
          args.gitArgs,
          {
            cwd: args.cwd,
            encoding: "utf8",
            maxBuffer: REPOSITORY_STATUS_MAX_BUFFER_BYTES,
            timeout: REPOSITORY_STATUS_TIMEOUT_MS,
          },
          (error, stdout) => {
            if (error) {
              reject(error);
              return;
            }
            resolve(stdout);
          },
        );
        if (args.input !== undefined) {
          child.stdin?.end(args.input);
        }
      }),
    { priority: args.priority },
  );
}

function runGitLsFilesIgnored(cwd: string): Promise<string> {
  return runGit({
    cwd,
    gitArgs: [
      "--no-optional-locks",
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "-z",
    ],
    priority: "background",
  });
}

function runGitLsFilesUntracked(cwd: string): Promise<string> {
  return runGit({
    cwd,
    gitArgs: [
      "--no-optional-locks",
      "ls-files",
      "--others",
      "--exclude-standard",
      "--directory",
      "--no-empty-directory",
      "-z",
    ],
    priority: "background",
  });
}

async function discoverRepositoryStatusDirectories(
  cwd: string,
): Promise<RepositoryStatusDirectories> {
  const [ignoredOutput, untrackedOutput] = await Promise.all([
    runGitLsFilesIgnored(cwd),
    runGitLsFilesUntracked(cwd),
  ]);
  return {
    ignored: collectLsFilesLeafDirectories(ignoredOutput),
    untracked: collectLsFilesDirectories(untrackedOutput),
  };
}

async function runGitCheckIgnore(
  cwd: string,
  relativePaths: string[],
): Promise<string[]> {
  let stdout: string;
  try {
    stdout = await runGit({
      cwd,
      gitArgs: ["--no-optional-locks", "check-ignore", "--stdin", "-z"],
      input: `${relativePaths.join("\0")}\0`,
      priority: "status",
    });
  } catch (error) {
    if (isExecExitCode(error, 1)) {
      return [];
    }
    throw error;
  }
  return stdout.split("\0").filter((record) => record.length > 0);
}

function isExecExitCode(error: unknown, code: number): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

function collectLsFilesDirectories(output: string): string[] {
  const directories = new Set<string>();
  for (const record of output.split("\0")) {
    if (!record.endsWith("/")) {
      continue;
    }
    const directory = record.replace(/\/+$/u, "");
    if (directory.length > 0) {
      directories.add(directory);
    }
  }
  return Array.from(directories).sort();
}

function collectLsFilesLeafDirectories(output: string): string[] {
  const uniqueRecords = Array.from(
    new Set(output.split("\0").filter((record) => record.length > 0)),
  ).sort();
  const directories: string[] = [];
  for (let index = 0; index < uniqueRecords.length; index += 1) {
    const record = uniqueRecords[index]!;
    if (!record.endsWith("/")) {
      continue;
    }
    const next = uniqueRecords[index + 1];
    if (next !== undefined && next.startsWith(record)) {
      continue;
    }
    const directory = record.replace(/\/+$/u, "");
    if (directory.length > 0) {
      directories.push(directory);
    }
  }
  return directories;
}

function hasGlobMeta(pattern: string): boolean {
  return GLOB_META_PATTERN.test(pattern);
}

function createScopedDirectoryGlob(repository: string, name: string): string {
  if (repository.length === 0) {
    return `**/${name}/**`;
  }
  if (hasGlobMeta(repository)) {
    return `${repository}/${name}`;
  }
  return `**/${repository}/**/${name}/**`;
}

function trimGitignoreLine(rawLine: string): string {
  const withoutCr = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
  let end = withoutCr.length;
  while (end > 0 && withoutCr[end - 1] === " ") {
    if (end >= 2 && withoutCr[end - 2] === "\\") {
      break;
    }
    end -= 1;
  }
  return withoutCr.slice(0, end).trimStart();
}

function normalizeGitignoreEntry(entry: string): string {
  let normalized = entry.replace(/^\/+/u, "").replace(/\/+$/u, "");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function createScopedDirectoryBraceGlob(
  repository: string,
  names: readonly string[],
): string {
  const segment = names.length === 1 ? names[0]! : `{${names.join(",")}}`;
  return createScopedDirectoryGlob(repository, segment);
}

function containsParentTraversal(normalized: string): boolean {
  return normalized
    .split("/")
    .some((segment) => segment === "." || segment === "..");
}

interface FallbackRepositoryIgnores {
  ignorePatterns: string[];
  ignoredDirectoryNames: Set<string>;
  ignoredRelativePaths: Set<string>;
}

async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

function parseGitignoreDirectoryPatterns(
  contents: readonly string[],
  repository: string,
): {
  ignorePatterns: string[];
  ignoredDirectoryNames: Set<string>;
  ignoredRelativePaths: Set<string>;
  negatedBasenames: Set<string>;
} {
  const lines: string[] = [];
  for (const content of contents) {
    for (const rawLine of content.split("\n")) {
      const trimmed = trimGitignoreLine(rawLine);
      if (
        trimmed.length === 0 ||
        trimmed.startsWith("#") ||
        trimmed.includes("\0")
      ) {
        continue;
      }
      lines.push(trimmed);
    }
  }

  const negatedPatterns = new Set<string>();
  const negatedBasenames = new Set<string>();
  for (const line of lines) {
    if (!line.startsWith("!")) {
      continue;
    }
    const normalized = normalizeGitignoreEntry(line.slice(1));
    if (normalized.length === 0) {
      continue;
    }
    negatedPatterns.add(normalized);
    for (const segment of normalized.split("/")) {
      if (segment.length > 0 && !hasGlobMeta(segment)) {
        negatedBasenames.add(segment);
      }
    }
  }

  const ignorePatterns: string[] = [];
  const ignoredDirectoryNames = new Set<string>();
  const ignoredRelativePaths = new Set<string>();

  for (const line of lines) {
    if (line.startsWith("!")) {
      continue;
    }
    const explicitDirectory = line.endsWith("/");
    const withoutTrailingSlash = explicitDirectory ? line.slice(0, -1) : line;
    const anchored = line.startsWith("/") || withoutTrailingSlash.includes("/");
    const normalized = normalizeGitignoreEntry(line);
    if (normalized.length === 0 || containsParentTraversal(normalized)) {
      continue;
    }
    if (negatedPatterns.has(normalized)) {
      continue;
    }

    if (!hasGlobMeta(normalized)) {
      const baseName = path.posix.basename(normalized);
      if (!explicitDirectory && path.posix.extname(baseName).length > 0) {
        continue;
      }
      if (anchored) {
        const relativePath = joinRelativePath(repository, normalized);
        ignorePatterns.push(relativePath);
        ignoredRelativePaths.add(relativePath);
      } else if (!negatedBasenames.has(normalized)) {
        ignoredDirectoryNames.add(normalized);
      }
      continue;
    }

    const baseName = path.posix.basename(normalized);
    if (
      !explicitDirectory &&
      (!normalized.includes("/") || path.posix.extname(baseName).length > 0)
    ) {
      continue;
    }
    const segments = normalized.split("/");
    if (segments.some((segment) => negatedBasenames.has(segment))) {
      continue;
    }
    const stripped = normalized
      .replace(/^(?:\*\*\/)+/u, "")
      .replace(/(?:\/\*\*)+$/u, "");
    if (stripped.length === 0) {
      continue;
    }
    if (repository.length === 0) {
      ignorePatterns.push(`**/${stripped}/**`);
    } else if (!hasGlobMeta(repository)) {
      const prefix = normalized.startsWith("**/")
        ? `**/${repository}/**`
        : `**/${repository}`;
      ignorePatterns.push(`${prefix}/${stripped}/**`);
    }
  }

  return {
    ignorePatterns,
    ignoredDirectoryNames,
    ignoredRelativePaths,
    negatedBasenames,
  };
}

async function collectFallbackRepositoryIgnores(
  repoPath: string,
  repository: string,
): Promise<FallbackRepositoryIgnores> {
  const [gitignoreContent, excludeContent] = await Promise.all([
    readOptionalUtf8(path.join(repoPath, ".gitignore")),
    readOptionalUtf8(path.join(repoPath, ".git", "info", "exclude")),
  ]);
  const contents = [gitignoreContent, excludeContent].filter(
    (content): content is string => content !== null,
  );
  const parsed = parseGitignoreDirectoryPatterns(contents, repository);
  const ignorePatterns = new Set<string>();
  const ignoredDirectoryNames = new Set<string>(parsed.ignoredDirectoryNames);
  const ignoredRelativePaths = new Set<string>(parsed.ignoredRelativePaths);

  if (repository.length > 0) {
    const nestedGit = joinRelativePath(repository, ".git");
    ignorePatterns.add(nestedGit);
    ignoredRelativePaths.add(nestedGit);
  }
  for (const directoryName of WORKSPACE_ROOT_FALLBACK_IGNORED_DIRECTORY_NAMES) {
    if (parsed.negatedBasenames.has(directoryName)) {
      continue;
    }
    ignoredDirectoryNames.add(directoryName);
  }
  const braceNames: string[] = [];
  for (const directoryName of ignoredDirectoryNames) {
    if (directoryName.includes(",")) {
      ignorePatterns.add(createScopedDirectoryGlob(repository, directoryName));
    } else {
      braceNames.push(directoryName);
    }
  }
  if (braceNames.length > 0) {
    ignorePatterns.add(createScopedDirectoryBraceGlob(repository, braceNames));
  }
  for (const pattern of parsed.ignorePatterns) {
    ignorePatterns.add(pattern);
  }
  return {
    ignorePatterns: Array.from(ignorePatterns),
    ignoredDirectoryNames,
    ignoredRelativePaths,
  };
}

function joinRelativePath(parent: string, child: string): string {
  return parent.length === 0 ? child : `${parent}/${child}`;
}

async function findRepositories(args: {
  budget: DirectorySearchBudget;
  rootPath: string;
  startDirectories: string[];
}): Promise<string[]> {
  const repositories: string[] = [];
  const queue = [...args.startDirectories];
  while (queue.length > 0 && args.budget.remaining > 0) {
    const relativeDirectory = queue.shift() ?? "";
    args.budget.remaining -= 1;
    let entries;
    try {
      entries = await fs.readdir(path.join(args.rootPath, relativeDirectory), {
        withFileTypes: true,
      });
    } catch {
      continue;
    }
    if (entries.some((entry) => entry.name === ".git")) {
      repositories.push(relativeDirectory);
      continue;
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !NESTED_REPOSITORY_SEARCH_SKIPPED_NAMES.has(entry.name)
      ) {
        queue.push(joinRelativePath(relativeDirectory, entry.name));
      }
    }
  }
  return repositories;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const pending = items.entries();
  async function worker(): Promise<void> {
    for (const [index, item] of pending) {
      results[index] = await map(item);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return results;
}

function isWithinRepository(
  repository: string,
  relativeDirectory: string,
): boolean {
  return (
    repository.length === 0 || relativeDirectory.startsWith(`${repository}/`)
  );
}

function findDeepestRepository(
  repositories: readonly string[],
  relativeDirectory: string,
): string | undefined {
  let deepest: string | undefined;
  for (const repository of repositories) {
    if (
      isWithinRepository(repository, relativeDirectory) &&
      (deepest === undefined || repository.length > deepest.length)
    ) {
      deepest = repository;
    }
  }
  return deepest;
}

function listAncestorDirectories(relativePath: string): string[] {
  const segments = relativePath.split("/");
  return segments
    .slice(0, -1)
    .map((_segment, index) => segments.slice(0, index + 1).join("/"));
}

function createIgnoredPathFilter(args: {
  cwd: string;
  fallbackIgnoredDirectoryNamesByRepository: ReadonlyMap<
    string,
    ReadonlySet<string>
  >;
  repositories: readonly string[];
  rootPath: string;
  startIgnoredDirectories: ReadonlySet<string>;
}): IgnoredPathFilter {
  const classifications = new Map<string, Promise<void>>();
  const lateIgnoredDirectories = new Set<string>();
  const fallbackRepositories = Array.from(
    args.fallbackIgnoredDirectoryNamesByRepository.keys(),
  );
  let generation = 0;

  function isFallbackIgnoredDirectory(directory: string): boolean {
    if (fallbackRepositories.length === 0) {
      return false;
    }
    const repository = findDeepestRepository(fallbackRepositories, directory);
    if (repository === undefined) {
      return false;
    }
    const names =
      args.fallbackIgnoredDirectoryNamesByRepository.get(repository);
    return names?.has(path.posix.basename(directory)) === true;
  }

  function isIgnoredDirectory(directory: string): boolean {
    return (
      args.startIgnoredDirectories.has(directory) ||
      lateIgnoredDirectories.has(directory) ||
      isFallbackIgnoredDirectory(directory)
    );
  }

  function classifyDirectories(
    repository: string,
    relativeDirectories: string[],
  ): Promise<void> {
    const classificationGeneration = generation;
    const classification = runGitCheckIgnore(
      path.join(args.cwd, repository),
      relativeDirectories.map((relativeDirectory) =>
        repository.length === 0
          ? relativeDirectory
          : relativeDirectory.slice(repository.length + 1),
      ),
    ).then(
      (ignored) => {
        if (classificationGeneration !== generation) {
          return;
        }
        for (const ignoredDirectory of ignored) {
          lateIgnoredDirectories.add(
            joinRelativePath(repository, ignoredDirectory),
          );
        }
      },
      () => {
        if (classificationGeneration !== generation) {
          return;
        }
        for (const relativeDirectory of relativeDirectories) {
          classifications.delete(relativeDirectory);
        }
      },
    );
    for (const relativeDirectory of relativeDirectories) {
      classifications.set(relativeDirectory, classification);
    }
    return classification;
  }

  function hasIgnoredAncestor(relativePath: string): boolean {
    return [...listAncestorDirectories(relativePath), relativePath].some(
      isIgnoredDirectory,
    );
  }

  async function dropIgnoredPaths(changedPaths: string[]): Promise<string[]> {
    const relativePaths = changedPaths.map((changedPath) =>
      path.relative(args.rootPath, changedPath).split(path.sep).join("/"),
    );
    const pending = new Set<Promise<void>>();
    const unclassifiedByRepository = new Map<string, Set<string>>();
    for (const relativePath of relativePaths) {
      for (const directory of listAncestorDirectories(relativePath)) {
        if (isIgnoredDirectory(directory)) {
          break;
        }
        const classification = classifications.get(directory);
        if (classification) {
          pending.add(classification);
          continue;
        }
        const repository = findDeepestRepository(args.repositories, directory);
        if (repository === undefined) {
          classifications.set(directory, Promise.resolve());
          continue;
        }
        const unclassified =
          unclassifiedByRepository.get(repository) ?? new Set<string>();
        unclassified.add(directory);
        unclassifiedByRepository.set(repository, unclassified);
      }
    }
    for (const [repository, directories] of unclassifiedByRepository) {
      pending.add(classifyDirectories(repository, Array.from(directories)));
    }
    await Promise.all(pending);
    return changedPaths.filter(
      (_changedPath, index) => !hasIgnoredAncestor(relativePaths[index] ?? ""),
    );
  }

  function forgetLateClassifications(): void {
    generation += 1;
    classifications.clear();
    lateIgnoredDirectories.clear();
  }

  return { dropIgnoredPaths, forgetLateClassifications };
}

function createWorkspaceRootBaseIgnores(gitRoot: boolean): string[] {
  return gitRoot
    ? [".git", ...WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS]
    : [...WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS];
}

export async function resolveWorkspaceRootIgnores(args: {
  cwd: string;
  gitRoot: boolean;
  rootPath: string;
}): Promise<WorkspaceRootIgnores> {
  const ignore = new Set(createWorkspaceRootBaseIgnores(args.gitRoot));
  const startIgnoredDirectories = new Set<string>();
  const fallbackIgnoredDirectoryNamesByRepository = new Map<
    string,
    Set<string>
  >();
  const statusRepositories: string[] = [];
  const failures: string[] = [];
  const budget: DirectorySearchBudget = {
    remaining: NESTED_REPOSITORY_SEARCH_MAX_DIRECTORIES,
  };
  let repositories = args.gitRoot
    ? [""]
    : await findRepositories({
        budget,
        rootPath: args.cwd,
        startDirectories: [""],
      });
  while (repositories.length > 0) {
    const discovered = await mapWithConcurrency(
      repositories,
      REPOSITORY_STATUS_CONCURRENCY,
      async (repository) => {
        const repoPath = path.join(args.cwd, repository);
        let directories: RepositoryStatusDirectories;
        try {
          directories = await discoverRepositoryStatusDirectories(repoPath);
        } catch (error) {
          failures.push(
            repository.length === 0
              ? toWatchErrorMessage(error)
              : `${repository}: ${toWatchErrorMessage(error)}`,
          );
          const fallback = await collectFallbackRepositoryIgnores(
            repoPath,
            repository,
          );
          for (const pattern of fallback.ignorePatterns) {
            ignore.add(pattern);
          }
          for (const relativeDirectory of fallback.ignoredRelativePaths) {
            startIgnoredDirectories.add(relativeDirectory);
          }
          fallbackIgnoredDirectoryNamesByRepository.set(
            repository,
            fallback.ignoredDirectoryNames,
          );
          return [];
        }
        statusRepositories.push(repository);
        for (const ignoredDirectory of directories.ignored) {
          const relativeDirectory = joinRelativePath(
            repository,
            ignoredDirectory,
          );
          ignore.add(relativeDirectory);
          startIgnoredDirectories.add(relativeDirectory);
        }
        return findRepositories({
          budget,
          rootPath: args.cwd,
          startDirectories: directories.untracked.map((directory) =>
            joinRelativePath(repository, directory),
          ),
        });
      },
    );
    repositories = discovered.flat();
  }
  return {
    failures,
    ignore: Array.from(ignore),
    ignoredPathFilter: createIgnoredPathFilter({
      cwd: args.cwd,
      fallbackIgnoredDirectoryNamesByRepository,
      repositories: statusRepositories,
      rootPath: args.rootPath,
      startIgnoredDirectories,
    }),
  };
}
