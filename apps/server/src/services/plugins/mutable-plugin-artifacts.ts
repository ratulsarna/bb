import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { CORE_PLUGIN_DIRECTORIES, PLUGIN_SDK_VERSION } from "@bb/domain";
import {
  buildPluginHost,
  isIgnoredPluginDevPath,
  type PluginBuildToolchain,
} from "@bb/plugin-build";
import { validatePluginArtifactMeta } from "./app-bundle.js";

const hostBuildRecordSchema = z.object({
  rootDir: z.string(),
  bbVersion: z.string(),
  artifactDigest: z.string(),
  inputs: z.array(z.string()),
});

function hostBuildRecordPath(dataDir: string, pluginId: string): string {
  const pluginKey = createHash("sha256").update(pluginId).digest("hex");
  return join(
    dataDir,
    "plugins",
    CORE_PLUGIN_DIRECTORIES.runtime,
    "host",
    pluginKey,
    "build.json",
  );
}

const STALE_CHECK_CONCURRENCY = 16;

async function everyWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  check: (item: T) => Promise<boolean>,
): Promise<boolean> {
  let nextIndex = 0;
  let passed = true;
  const worker = async () => {
    while (passed && nextIndex < items.length) {
      const item = items[nextIndex];
      nextIndex += 1;
      if (item !== undefined && !(await check(item))) {
        passed = false;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return passed;
}

export async function isMutableArtifactStale(
  rootDir: string,
  artifact: "app" | "host",
): Promise<boolean> {
  let artifactMtimeMs: number;
  let rootMtimeMs: number;
  try {
    const [artifactStats, rootStats] = await Promise.all([
      stat(join(rootDir, "dist", `${artifact}.js`)),
      stat(rootDir),
    ]);
    artifactMtimeMs = artifactStats.mtimeMs;
    rootMtimeMs = rootStats.mtimeMs;
  } catch {
    return true;
  }
  if (rootMtimeMs > artifactMtimeMs) return true;

  let pendingDirectories = [""];
  while (pendingDirectories.length > 0) {
    const batchDirectories = pendingDirectories;
    pendingDirectories = [];
    const entriesToStat: Array<{ relativePath: string; isDirectory: boolean }> =
      [];
    const dirsReadOk = await everyWithConcurrency(
      batchDirectories,
      STALE_CHECK_CONCURRENCY,
      async (relativeDirectory) => {
        try {
          const entries = await readdir(join(rootDir, relativeDirectory), {
            withFileTypes: true,
          });
          for (const entry of entries) {
            const relativePath = join(relativeDirectory, entry.name);
            if (isIgnoredPluginDevPath(relativePath)) continue;
            entriesToStat.push({
              relativePath,
              isDirectory: entry.isDirectory(),
            });
          }
          return true;
        } catch {
          return false;
        }
      },
    );
    if (!dirsReadOk) return true;

    const entriesFresh = await everyWithConcurrency(
      entriesToStat,
      STALE_CHECK_CONCURRENCY,
      async ({ relativePath, isDirectory }) => {
        try {
          const entryStats = await stat(join(rootDir, relativePath));
          if (entryStats.mtimeMs > artifactMtimeMs) return false;
        } catch {
          return false;
        }
        if (isDirectory) pendingDirectories.push(relativePath);
        return true;
      },
    );
    if (!entriesFresh) return true;
  }
  return false;
}

export async function buildMutablePluginHost(args: {
  dataDir: string;
  pluginId: string;
  rootDir: string;
  bbVersion: string;
  toolchain: PluginBuildToolchain;
}): Promise<void> {
  const result = await buildPluginHost(
    args.rootDir,
    args.bbVersion,
    args.toolchain,
  );
  const recordPath = hostBuildRecordPath(args.dataDir, args.pluginId);
  await mkdir(dirname(recordPath), { recursive: true });
  const stagedPath = `${recordPath}.${randomUUID()}.tmp`;
  await writeFile(
    stagedPath,
    JSON.stringify({
      rootDir: args.rootDir,
      bbVersion: args.bbVersion,
      artifactDigest: result.artifactDigest,
      inputs: result.inputs,
    } satisfies z.infer<typeof hostBuildRecordSchema>),
  );
  await rename(stagedPath, recordPath);
}

export async function isMutablePluginHostReusable(args: {
  dataDir: string;
  pluginId: string;
  pluginVersion: string;
  rootDir: string;
  bbVersion: string;
}): Promise<boolean> {
  const distDir = join(args.rootDir, "dist");
  let record: z.infer<typeof hostBuildRecordSchema>;
  let rawMeta: string;
  let artifact: Buffer;
  let artifactMtimeMs: number;
  try {
    const [rawRecord, loadedMeta, artifactStats, loadedArtifact] =
      await Promise.all([
        readFile(hostBuildRecordPath(args.dataDir, args.pluginId), "utf8"),
        readFile(join(distDir, "host.meta.json"), "utf8"),
        stat(join(distDir, "host.js")),
        readFile(join(distDir, "host.js")),
      ]);
    record = hostBuildRecordSchema.parse(JSON.parse(rawRecord));
    rawMeta = loadedMeta;
    artifactMtimeMs = artifactStats.mtimeMs;
    artifact = loadedArtifact;
  } catch {
    return false;
  }
  if (
    record.rootDir !== args.rootDir ||
    record.bbVersion !== args.bbVersion ||
    validatePluginArtifactMeta({
      artifact: "host",
      raw: rawMeta,
      pluginId: args.pluginId,
      pluginVersion: args.pluginVersion,
    }) !== null
  ) {
    return false;
  }
  const meta = z
    .object({ sdkVersion: z.string(), artifactDigest: z.string() })
    .safeParse(JSON.parse(rawMeta));
  const digest = createHash("sha256").update(artifact).digest("hex");
  if (
    !meta.success ||
    meta.data.sdkVersion !== PLUGIN_SDK_VERSION ||
    meta.data.artifactDigest !== digest ||
    record.artifactDigest !== digest
  ) {
    return false;
  }
  const inputsReusable = await everyWithConcurrency(
    record.inputs,
    STALE_CHECK_CONCURRENCY,
    async (input) => {
      try {
        const inputStats = await stat(input);
        return (
          Math.max(inputStats.mtimeMs, inputStats.ctimeMs) <= artifactMtimeMs
        );
      } catch {
        return false;
      }
    },
  );
  if (!inputsReusable) return false;
  return !(await isMutableArtifactStale(args.rootDir, "host"));
}
