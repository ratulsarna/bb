import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeTempDir } from "@bb/test-helpers";
import { describe, expect, it } from "vitest";
import {
  createPluginEventLog,
  flushAllPluginLogs,
  flushPluginLog,
  readPluginLogTail,
} from "../../../src/services/plugins/plugin-log.js";
import type { ServerLogger } from "../../../src/types.js";

function createSilentLogger(): ServerLogger {
  const logger = {
    debug(): void {},
    info(): void {},
    warn(): void {},
    error(): void {},
    fatal(): void {},
    trace(): void {},
    child() {
      return logger;
    },
  };
  return logger as unknown as ServerLogger;
}

describe("plugin event log", () => {
  it("batches async JSONL writes and flushes on demand and before tail reads", async () => {
    const dataDir = await makeTempDir("bb-plugin-log-");
    const pluginLog = createPluginEventLog({
      dataDir,
      logger: createSilentLogger(),
    });

    pluginLog.info("demo", "first");
    pluginLog.warn("demo", "second");
    pluginLog.error("demo", "boom", new Error("failed"));

    const tail = await readPluginLogTail(dataDir, "demo", 10);
    expect(tail).toHaveLength(3);
    const parsed = tail.map(
      (line) =>
        JSON.parse(line) as {
          ts: number;
          level: string;
          message: string;
          stack?: string;
        },
    );
    expect(parsed.map(({ level, message }) => ({ level, message }))).toEqual([
      { level: "info", message: "first" },
      { level: "warn", message: "second" },
      { level: "error", message: "boom" },
    ]);
    expect(parsed[2]?.stack).toContain("Error: failed");
  });

  it("rotates plugin.log to plugin.log.1 once it exceeds 5 MiB and reads across both files", async () => {
    const dataDir = await makeTempDir("bb-plugin-log-rotate-");
    const pluginLog = createPluginEventLog({
      dataDir,
      logger: createSilentLogger(),
    });
    const logDir = join(dataDir, "plugins", "rotator", "logs");
    await mkdir(logDir, { recursive: true });
    const seedLine = JSON.stringify({
      ts: 1,
      level: "info",
      message: "a".repeat(5 * 1024 * 1024 + 64),
    });
    await writeFile(join(logDir, "plugin.log"), `${seedLine}\n`, "utf8");

    pluginLog.info("rotator", "after-rotation");
    await flushPluginLog(dataDir, "rotator");

    const rotated = await readFile(join(logDir, "plugin.log.1"), "utf8");
    expect(rotated).toContain("aaaa");
    const current = await readFile(join(logDir, "plugin.log"), "utf8");
    expect(current).toContain("after-rotation");

    const tail = await readPluginLogTail(dataDir, "rotator", 2);
    expect(tail).toHaveLength(2);
    expect(JSON.parse(tail[1] ?? "")).toMatchObject({
      level: "info",
      message: "after-rotation",
    });
  });

  it("recovers when the log directory is deleted and flushes multiple plugins via flushAllPluginLogs", async () => {
    const dataDir = await makeTempDir("bb-plugin-log-recover-");
    const pluginLog = createPluginEventLog({
      dataDir,
      logger: createSilentLogger(),
    });

    pluginLog.info("alpha", "before-delete");
    await flushPluginLog(dataDir, "alpha");

    await rm(join(dataDir, "plugins", "alpha", "logs"), {
      recursive: true,
      force: true,
    });

    pluginLog.info("alpha", "after-delete");
    pluginLog.info("beta", "beta-line");
    await flushAllPluginLogs();

    const alphaTail = await readPluginLogTail(dataDir, "alpha", 5);
    expect(alphaTail.map((line) => JSON.parse(line).message)).toEqual([
      "after-delete",
    ]);
    const betaTail = await readPluginLogTail(dataDir, "beta", 5);
    expect(betaTail.map((line) => JSON.parse(line).message)).toEqual([
      "beta-line",
    ]);
  });
});
