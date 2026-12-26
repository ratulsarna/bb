import { Buffer } from "node:buffer";
import { appendFile, mkdir, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ServerLogger } from "../../types.js";
import { pluginDirectory } from "./plugin-directory.js";

const PLUGIN_LOG_MAX_BYTES = 5 * 1024 * 1024;
const PLUGIN_LOG_FILE = "plugin.log";
const PLUGIN_LOG_ROTATED_FILE = "plugin.log.1";
const PLUGIN_LOG_MAX_WRITERS = 256;

type PluginLogLevel = "debug" | "info" | "warn" | "error";

export type PluginEventLog = Record<
  PluginLogLevel,
  (pluginId: string, message: string, error?: unknown) => void
>;

interface PluginLogWriterState {
  dir: string;
  file: string;
  rotatedFile: string;
  pending: string[];
  flushing: Promise<void> | null;
  dirReady: boolean;
  approxBytes: number | null;
}

const writers = new Map<string, PluginLogWriterState>();

function getWriterState(
  dataDir: string,
  pluginId: string,
): PluginLogWriterState {
  const dir = pluginDirectory(dataDir, pluginId, "logs");
  const existing = writers.get(dir);
  if (existing !== undefined) {
    writers.delete(dir);
    writers.set(dir, existing);
    return existing;
  }
  const created: PluginLogWriterState = {
    dir,
    file: join(dir, PLUGIN_LOG_FILE),
    rotatedFile: join(dir, PLUGIN_LOG_ROTATED_FILE),
    pending: [],
    flushing: null,
    dirReady: false,
    approxBytes: null,
  };
  writers.set(dir, created);
  return created;
}

function pruneIdleWriters(): void {
  if (writers.size <= PLUGIN_LOG_MAX_WRITERS) return;
  for (const [key, state] of writers) {
    if (writers.size <= PLUGIN_LOG_MAX_WRITERS) break;
    if (state.flushing === null && state.pending.length === 0) {
      writers.delete(key);
    }
  }
}

async function writeChunk(
  state: PluginLogWriterState,
  chunk: string,
): Promise<void> {
  if (!state.dirReady) {
    await mkdir(state.dir, { recursive: true });
    state.dirReady = true;
  }
  if (state.approxBytes === null) {
    try {
      state.approxBytes = (await stat(state.file)).size;
    } catch {
      state.approxBytes = 0;
    }
  }
  if (state.approxBytes > PLUGIN_LOG_MAX_BYTES) {
    try {
      await rename(state.file, state.rotatedFile);
    } catch {}
    state.approxBytes = 0;
  }
  const chunkBytes = Buffer.byteLength(chunk, "utf8");
  try {
    await appendFile(state.file, chunk, "utf8");
    state.approxBytes += chunkBytes;
  } catch {
    state.dirReady = false;
    state.approxBytes = null;
    await mkdir(state.dir, { recursive: true });
    state.dirReady = true;
    await appendFile(state.file, chunk, "utf8");
    state.approxBytes = chunkBytes;
  }
}

async function drainWriter(state: PluginLogWriterState): Promise<void> {
  try {
    while (state.pending.length > 0) {
      const chunk = state.pending.join("");
      state.pending.length = 0;
      try {
        await writeChunk(state, chunk);
      } catch {}
    }
  } finally {
    state.flushing = null;
    pruneIdleWriters();
  }
}

function appendPluginLogLine(
  dataDir: string,
  pluginId: string,
  level: PluginLogLevel,
  message: string,
  stack: string | null,
): void {
  try {
    const line = JSON.stringify({
      ts: Date.now(),
      level,
      message,
      ...(stack === null ? {} : { stack }),
    });
    const state = getWriterState(dataDir, pluginId);
    state.pending.push(`${line}\n`);
    if (state.flushing === null) {
      state.flushing = Promise.resolve().then(() => drainWriter(state));
    }
  } catch {}
}

export async function flushPluginLog(
  dataDir: string,
  pluginId: string,
): Promise<void> {
  const dir = pluginDirectory(dataDir, pluginId, "logs");
  const state = writers.get(dir);
  if (state === undefined) return;
  while (state.flushing !== null) {
    await state.flushing;
  }
}

export async function flushAllPluginLogs(): Promise<void> {
  for (;;) {
    const active: Array<Promise<void>> = [];
    for (const state of writers.values()) {
      if (state.flushing !== null) {
        active.push(state.flushing);
      }
    }
    if (active.length === 0) return;
    await Promise.all(active);
  }
}

export function createPluginEventLog(args: {
  dataDir: string;
  logger: ServerLogger;
}): PluginEventLog {
  function emit(level: PluginLogLevel) {
    return (pluginId: string, message: string, error?: unknown): void => {
      const line = `[plugin:${pluginId}] ${message}`;
      if (error === undefined) args.logger[level](line);
      else args.logger[level]({ err: error }, line);
      appendPluginLogLine(
        args.dataDir,
        pluginId,
        level,
        message,
        error instanceof Error && typeof error.stack === "string"
          ? error.stack
          : null,
      );
    };
  }
  return {
    debug: emit("debug"),
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
  };
}

export function logPluginBuildWarnings(args: {
  pluginLog: PluginEventLog;
  pluginId: string;
  warnings: readonly string[];
}): void {
  for (const warning of args.warnings) {
    args.pluginLog.warn(args.pluginId, warning);
  }
}

function splitLines(content: string): string[] {
  return content.split("\n").filter((line) => line.length > 0);
}

export async function readPluginLogTail(
  dataDir: string,
  pluginId: string,
  tail: number,
): Promise<string[]> {
  await flushPluginLog(dataDir, pluginId);
  const dir = pluginDirectory(dataDir, pluginId, "logs");
  const lines: string[] = [];
  for (const name of [PLUGIN_LOG_ROTATED_FILE, PLUGIN_LOG_FILE]) {
    try {
      lines.push(...splitLines(await readFile(join(dir, name), "utf8")));
    } catch {}
  }
  return tail <= 0 ? [] : lines.slice(-tail);
}
