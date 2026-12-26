import { constants, type BigIntStats } from "node:fs";
import { isPathWithinDirectory } from "@bb/process-utils";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EMPTY_PROVIDER_NATIVE_ROOTS,
  EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
  providerNativeRootsAreEmpty,
  type ProviderNativeRoots,
} from "@bb/domain";
import type {
  DiscoveredSkill,
  HostDaemonOnlineRpcResult,
  WorkspaceProjectSkillFile,
} from "@bb/host-daemon-contract";
import {
  CommandDispatchError,
  type CommandOf,
} from "../command-dispatch-support.js";
import { discoverSkills, SKILL_FILE_NAME } from "../command-discovery.js";
import { isFsErrorWithCode } from "../fs-errors.js";
import { readFileForTransport } from "./file-read.js";
import { resolveSkillScanRoots } from "./list-skills.js";
import { findSkillFiles, resolveSkillPath } from "@bb/skill-index";
import { skillFrontmatterBlock } from "@bb/skill-index/metadata";
import { provisionWorkspace } from "@bb/host-workspace";
import { WorkspaceError } from "bb-environment-provider-host/workspace-git";

const PROJECT_SKILLS_RELATIVE_SEGMENTS = [".bb", "skills"] as const;
const AGENT_INSTRUCTIONS_RELATIVE_SEGMENTS = [".bb", "AGENTS.md"] as const;
const SHARED_SKILLS_PROVIDER_ID = "bb-shared";
const CONTEXT_CACHE_TTL_MS = 5_000;
const FOLDER_INSPECT_CACHE_TTL_MS = 10_000;
const MAX_CONTEXT_CACHE_ENTRIES = 256;
const MAX_FOLDER_INSPECT_CACHE_ENTRIES = 512;
const MAX_GIT_ANCESTOR_DEPTH = 64;
type SkillReadPolicy =
  CommandOf<"host.read_workspace_agent_context">["projectSkillRead"];

type WorkspaceFolder =
  HostDaemonOnlineRpcResult<"host.read_workspace_agent_context">["folders"][number];

interface ProjectSkillFiles {
  skills: WorkspaceProjectSkillFile[];
  truncated: boolean;
}

interface WatchedPathStat {
  followSymlink: boolean;
  path: string;
  statKey: string | null;
}

interface CachedContextEntry<T> {
  cachedAt: number;
  expiresAt: number;
  value: T;
  watchedStats: readonly WatchedPathStat[];
}

const agentInstructionsCache = new Map<
  string,
  CachedContextEntry<string | null>
>();
const projectSkillsCache = new Map<
  string,
  CachedContextEntry<ProjectSkillFiles>
>();
const sharedSkillsCache = new Map<
  string,
  CachedContextEntry<readonly DiscoveredSkill[]>
>();
const folderInspectCache = new Map<
  string,
  CachedContextEntry<WorkspaceFolder>
>();

export function clearWorkspaceAgentContextCache(): void {
  agentInstructionsCache.clear();
  projectSkillsCache.clear();
  sharedSkillsCache.clear();
  folderInspectCache.clear();
}

function statKeyFromBigInt(stat: BigIntStats): string {
  return [
    stat.dev,
    stat.ino,
    stat.size,
    stat.mtimeNs,
    stat.ctimeNs,
    stat.mode,
  ].join(":");
}

async function lstatBigIntOrNull(
  targetPath: string,
): Promise<BigIntStats | null> {
  return fs.lstat(targetPath, { bigint: true }).catch(() => null);
}

async function statBigIntOrNull(
  targetPath: string,
): Promise<BigIntStats | null> {
  return fs.stat(targetPath, { bigint: true }).catch(() => null);
}

async function capturePathStats(
  targetPath: string,
  watched: Map<string, WatchedPathStat>,
): Promise<BigIntStats | null> {
  const lstat = await lstatBigIntOrNull(targetPath);
  watched.set(`l\0${targetPath}`, {
    followSymlink: false,
    path: targetPath,
    statKey: lstat === null ? null : statKeyFromBigInt(lstat),
  });
  if (lstat?.isSymbolicLink()) {
    const stat = await statBigIntOrNull(targetPath);
    watched.set(`s\0${targetPath}`, {
      followSymlink: true,
      path: targetPath,
      statKey: stat === null ? null : statKeyFromBigInt(stat),
    });
  }
  return lstat;
}

async function watchedStatsMatch(
  watchedStats: readonly WatchedPathStat[],
): Promise<boolean> {
  const results = await Promise.all(
    watchedStats.map(async (entry) => {
      const stat = entry.followSymlink
        ? await statBigIntOrNull(entry.path)
        : await lstatBigIntOrNull(entry.path);
      const currentKey = stat === null ? null : statKeyFromBigInt(stat);
      return currentKey === entry.statKey;
    }),
  );
  return results.every(Boolean);
}

async function readValidCacheEntry<T>(
  cache: Map<string, CachedContextEntry<T>>,
  key: string,
): Promise<{ hit: true; value: T } | { hit: false }> {
  const entry = cache.get(key);
  if (entry === undefined) {
    return { hit: false };
  }
  const now = Date.now();
  if (
    now < entry.cachedAt ||
    now >= entry.expiresAt ||
    !(await watchedStatsMatch(entry.watchedStats))
  ) {
    if (cache.get(key) === entry) {
      cache.delete(key);
    }
    return { hit: false };
  }
  cache.delete(key);
  cache.set(key, entry);
  return { hit: true, value: entry.value };
}

function writeCacheEntry<T>(
  cache: Map<string, CachedContextEntry<T>>,
  key: string,
  value: T,
  watchedStats: readonly WatchedPathStat[],
  ttlMs: number,
  maxEntries: number,
): void {
  const now = Date.now();
  cache.delete(key);
  cache.set(key, {
    cachedAt: now,
    expiresAt: now + ttlMs,
    value,
    watchedStats,
  });
  for (const oldestKey of cache.keys()) {
    if (cache.size <= maxEntries) break;
    cache.delete(oldestKey);
  }
}

async function captureGitAncestorMarkers(
  startDir: string,
  stopAtFirstMarker: boolean,
  watched: Map<string, WatchedPathStat>,
): Promise<void> {
  let dir = startDir;
  for (let depth = 0; depth < MAX_GIT_ANCESTOR_DEPTH; depth += 1) {
    const marker = await capturePathStats(path.join(dir, ".git"), watched);
    if (stopAtFirstMarker && marker !== null) {
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    isFsErrorWithCode(error, "ENOENT") ||
    (error instanceof CommandDispatchError && error.code === "ENOENT")
  );
}

async function readContainedUtf8File(args: {
  filePath: string;
  rootPath: string;
}): Promise<string | null> {
  try {
    const file = await readFileForTransport({
      followRootSymlink: false,
      resolvedPath: args.filePath,
      resultPath: args.filePath,
      rootPath: args.rootPath,
    });
    if (!("content" in file)) {
      return null;
    }
    return file.contentEncoding === "utf8"
      ? file.content
      : Buffer.from(file.content, "base64").toString("utf8");
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }
}

async function readProjectSkillFile(args: {
  directoryName: string;
  rootPath: string;
  skillsRootPath: string;
  maxFileBytes: number;
  remainingBytes: number;
}): Promise<WorkspaceProjectSkillFile | null> {
  const directoryPath = path.join(args.skillsRootPath, args.directoryName);
  try {
    const filePath = path.join(directoryPath, SKILL_FILE_NAME);
    const realPath = await resolveSkillPath(filePath, args.rootPath);
    if (realPath === null) return null;
    const stat = await fs.stat(realPath);
    if (!stat.isFile()) return null;
    if (!isPathWithinDirectory(await fs.realpath(args.rootPath), realPath)) {
      throw new CommandDispatchError(
        "invalid_path",
        "Skill file escapes read root",
      );
    }
    const oversized = {
      kind: "oversized" as const,
      directoryName: args.directoryName,
      sizeBytes: stat.size,
    };
    const budgetExceeded = {
      kind: "budget-exceeded" as const,
      directoryName: args.directoryName,
    };
    const limit = args.maxFileBytes;
    if (stat.size > limit) return oversized;
    const file = await fs.open(
      realPath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let content: string;
    try {
      let bytes = Buffer.allocUnsafe(Math.min(stat.size + 1, limit + 1));
      let length = 0;
      while (length <= limit) {
        if (length === bytes.length) {
          const grown = Buffer.allocUnsafe(
            Math.min(bytes.length * 2, limit + 1),
          );
          bytes.copy(grown);
          bytes = grown;
        }
        const result = await file.read(
          bytes,
          length,
          bytes.length - length,
          null,
        );
        if (result.bytesRead === 0) break;
        length += result.bytesRead;
      }
      if (length > limit) return { ...oversized, sizeBytes: length };
      content = bytes.subarray(0, length).toString("utf8");
    } finally {
      await file.close();
    }
    const frontmatter = skillFrontmatterBlock(content);
    if (Buffer.byteLength(JSON.stringify(frontmatter)) > args.remainingBytes)
      return budgetExceeded;
    return { kind: "file", directoryName: args.directoryName, frontmatter };
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

async function readProjectSkillFiles(
  rootPath: string,
  policy: SkillReadPolicy,
): Promise<ProjectSkillFiles> {
  const cacheKey = JSON.stringify([
    rootPath,
    policy.limit,
    policy.maxFileBytes,
    policy.maxFrontmatterBytes,
    policy.excludeNames,
  ]);
  const cached = await readValidCacheEntry(projectSkillsCache, cacheKey);
  if (cached.hit) {
    return {
      skills: [...cached.value.skills],
      truncated: cached.value.truncated,
    };
  }

  const skillsRootPath = path.join(
    rootPath,
    ...PROJECT_SKILLS_RELATIVE_SEGMENTS,
  );
  if (
    (await fs.realpath(skillsRootPath).catch(() => null)) !== null &&
    (await resolveSkillPath(skillsRootPath, rootPath)) === null
  ) {
    throw new CommandDispatchError(
      "invalid_path",
      "Skills path escapes read root",
    );
  }
  const directoryNames = (
    await findSkillFiles({
      path: skillsRootPath,
      shape: "skill",
      boundaryPath: rootPath,
    })
  )
    .map((file) => file.name)
    .filter(
      (name) => !name.startsWith(".") && !policy.excludeNames.includes(name),
    );
  const skills: WorkspaceProjectSkillFile[] = [];
  let remainingBytes = policy.maxFrontmatterBytes;
  for (const directoryName of directoryNames.slice(0, policy.limit)) {
    const file = await readProjectSkillFile({
      directoryName,
      rootPath,
      skillsRootPath,
      maxFileBytes: policy.maxFileBytes,
      remainingBytes,
    });
    if (file === null) continue;
    if (file.kind === "file")
      remainingBytes -= Buffer.byteLength(JSON.stringify(file.frontmatter));
    skills.push(file);
  }
  const result: ProjectSkillFiles = {
    skills,
    truncated: directoryNames.length > policy.limit,
  };

  const watched = new Map<string, WatchedPathStat>();
  await capturePathStats(rootPath, watched);
  await capturePathStats(path.join(rootPath, ".bb"), watched);
  const skillsRootStat = await capturePathStats(skillsRootPath, watched);
  if (skillsRootStat !== null) {
    const entries = await fs
      .readdir(skillsRootPath, { withFileTypes: true })
      .catch(() => null);
    if (entries !== null) {
      await Promise.all(
        entries
          .filter(
            (entry) =>
              entry.name !== ".git" &&
              entry.name !== "node_modules" &&
              !entry.isFile(),
          )
          .map(async (entry) => {
            const childDir = path.join(skillsRootPath, entry.name);
            await capturePathStats(childDir, watched);
            await capturePathStats(
              path.join(childDir, SKILL_FILE_NAME),
              watched,
            );
          }),
      );
    }
  }
  writeCacheEntry(
    projectSkillsCache,
    cacheKey,
    result,
    [...watched.values()],
    CONTEXT_CACHE_TTL_MS,
    MAX_CONTEXT_CACHE_ENTRIES,
  );
  return { skills: [...result.skills], truncated: result.truncated };
}

async function readAgentInstructions(rootPath: string): Promise<string | null> {
  const cached = await readValidCacheEntry(agentInstructionsCache, rootPath);
  if (cached.hit) {
    return cached.value;
  }
  const instructionsPath = path.join(
    rootPath,
    ...AGENT_INSTRUCTIONS_RELATIVE_SEGMENTS,
  );
  const content = await readContainedUtf8File({
    filePath: instructionsPath,
    rootPath,
  });
  const trimmed = content?.trim() ?? "";
  const result = trimmed.length > 0 ? trimmed : null;
  const watched = new Map<string, WatchedPathStat>();
  await capturePathStats(rootPath, watched);
  await capturePathStats(path.join(rootPath, ".bb"), watched);
  await capturePathStats(instructionsPath, watched);
  writeCacheEntry(
    agentInstructionsCache,
    rootPath,
    result,
    [...watched.values()],
    CONTEXT_CACHE_TTL_MS,
    MAX_CONTEXT_CACHE_ENTRIES,
  );
  return result;
}

async function readCachedSharedSkills(args: {
  cwd: string;
  roots: ProviderNativeRoots;
}): Promise<DiscoveredSkill[]> {
  if (providerNativeRootsAreEmpty(args.roots)) {
    return [];
  }
  const homeDir = os.homedir();
  const cacheKey = JSON.stringify([args.cwd, homeDir, args.roots]);
  const cached = await readValidCacheEntry(sharedSkillsCache, cacheKey);
  if (cached.hit) {
    return [...cached.value];
  }
  const resolvedRoots = await resolveSkillScanRoots({
    cwd: args.cwd,
    homeDir,
    providerId: SHARED_SKILLS_PROVIDER_ID,
    nativeRoots: {
      skills: args.roots,
      commands: EMPTY_PROVIDER_NATIVE_ROOTS,
      resolved: EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
    },
  });
  const skills = await discoverSkills({ roots: resolvedRoots });
  const allShallowShapes = resolvedRoots.every(
    (root) =>
      root.shape === "skill" ||
      root.shape === "skill-directory" ||
      root.shape === "skill-file",
  );
  if (allShallowShapes) {
    const watched = new Map<string, WatchedPathStat>();
    await captureGitAncestorMarkers(args.cwd, true, watched);
    await Promise.all(
      resolvedRoots.map(async (root) => {
        const rootPath = "rootPath" in root ? root.rootPath : root.filePath;
        const rootStat = await capturePathStats(rootPath, watched);
        if (rootStat === null || root.shape === "skill-file") {
          return;
        }
        if (root.shape === "skill-directory") {
          await capturePathStats(path.join(rootPath, SKILL_FILE_NAME), watched);
          return;
        }
        const entries = await fs
          .readdir(rootPath, { withFileTypes: true })
          .catch(() => null);
        if (entries === null) return;
        await Promise.all(
          entries
            .filter(
              (entry) =>
                entry.name !== ".git" &&
                entry.name !== "node_modules" &&
                !entry.isFile(),
            )
            .map(async (entry) => {
              const childDir = path.join(rootPath, entry.name);
              await capturePathStats(childDir, watched);
              await capturePathStats(
                path.join(childDir, SKILL_FILE_NAME),
                watched,
              );
            }),
        );
      }),
    );
    await Promise.all(
      skills.map(async (skill) => {
        await capturePathStats(skill.filePath, watched);
        if (skill.realPath !== skill.filePath) {
          await capturePathStats(skill.realPath, watched);
        }
      }),
    );
    writeCacheEntry(
      sharedSkillsCache,
      cacheKey,
      skills,
      [...watched.values()],
      CONTEXT_CACHE_TTL_MS,
      MAX_CONTEXT_CACHE_ENTRIES,
    );
  }
  return [...skills];
}

async function inspectWorkspaceFolder(
  folderPath: string,
): Promise<WorkspaceFolder> {
  if (!path.isAbsolute(folderPath)) {
    throw new CommandDispatchError(
      "invalid_path",
      "folderPaths entries must be absolute",
    );
  }
  const cached = await readValidCacheEntry(folderInspectCache, folderPath);
  if (cached.hit) {
    return { ...cached.value };
  }
  try {
    const folder = await provisionWorkspace({ path: folderPath });
    const result: WorkspaceFolder = {
      path: folderPath,
      exists: true,
      isGitRepo: folder.isGitRepo,
    };
    const watched = new Map<string, WatchedPathStat>();
    await capturePathStats(folderPath, watched);
    await captureGitAncestorMarkers(folderPath, folder.isGitRepo, watched);
    if (folder.isGitRepo && folder.gitCommonDir !== null) {
      await capturePathStats(folder.gitCommonDir, watched);
    }
    writeCacheEntry(
      folderInspectCache,
      folderPath,
      result,
      [...watched.values()],
      FOLDER_INSPECT_CACHE_TTL_MS,
      MAX_FOLDER_INSPECT_CACHE_ENTRIES,
    );
    return { ...result };
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === "path_not_found") {
      const result: WorkspaceFolder = {
        path: folderPath,
        exists: false,
        isGitRepo: false,
      };
      const watched = new Map<string, WatchedPathStat>();
      await capturePathStats(folderPath, watched);
      writeCacheEntry(
        folderInspectCache,
        folderPath,
        result,
        [...watched.values()],
        FOLDER_INSPECT_CACHE_TTL_MS,
        MAX_FOLDER_INSPECT_CACHE_ENTRIES,
      );
      return { ...result };
    }
    throw error;
  }
}

export async function readWorkspaceAgentContext(
  command: CommandOf<"host.read_workspace_agent_context">,
): Promise<HostDaemonOnlineRpcResult<"host.read_workspace_agent_context">> {
  if (!path.isAbsolute(command.rootPath)) {
    throw new CommandDispatchError("invalid_path", "rootPath must be absolute");
  }
  const [projectSkills, agentInstructions, sharedSkills, folders] =
    await Promise.all([
      readProjectSkillFiles(command.rootPath, command.projectSkillRead),
      command.includeAgentInstructions
        ? readAgentInstructions(command.rootPath)
        : Promise.resolve(null),
      readCachedSharedSkills({
        cwd: command.rootPath,
        roots: command.sharedSkillRoots,
      }),
      Promise.all(command.folderPaths.map(inspectWorkspaceFolder)),
    ]);
  return {
    agentInstructions,
    projectSkills: projectSkills.skills,
    projectSkillsTruncated: projectSkills.truncated,
    sharedSkills,
    folders,
  };
}
