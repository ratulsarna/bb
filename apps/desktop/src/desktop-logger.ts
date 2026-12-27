import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DesktopAutoUpdateLogger } from "./desktop-auto-update.js";

const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_ARCHIVED_LOG_FILES = 4;

interface PendingRecord {
  bytes: number;
  text: string;
}

export interface DesktopLogger extends DesktopAutoUpdateLogger {
  flush(): Promise<void>;
  flushSync(): void;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function createDesktopLogger(args: {
  logDir: string;
  maxLogBytes?: number;
}): DesktopLogger {
  const filePath = join(args.logDir, "desktop.log");
  const maxLogBytes = args.maxLogBytes ?? MAX_LOG_BYTES;
  const pendingRecords: PendingRecord[] = [];
  let logDirReady = false;
  let currentBytes: number | null = null;
  let reportedWriteFailure = false;
  let activeDrain: Promise<void> | null = null;
  let flushScheduled = false;
  let syncRotatedDuringDrain = false;

  function writeStderr(message: string): void {
    const stderr = process.stderr;
    if (!stderr.writable) return;
    try {
      stderr.write(`${message}\n`, (error) => {
        if (error && stderr.listenerCount("error") === 0) {
          stderr.once("error", () => {});
        }
      });
    } catch {}
  }

  function reportWriteFailure(error: unknown): void {
    if (!reportedWriteFailure) {
      reportedWriteFailure = true;
      writeStderr(
        `[desktop] could not write ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  function archivePath(index: number): string {
    return join(args.logDir, `desktop.${index}.log`);
  }

  async function readLogBytesAsync(): Promise<number> {
    try {
      return (await stat(filePath)).size;
    } catch (error) {
      if (isMissingFileError(error)) return 0;
      throw error;
    }
  }

  function readLogBytesSync(): number {
    try {
      return statSync(filePath).size;
    } catch (error) {
      if (isMissingFileError(error)) return 0;
      throw error;
    }
  }

  async function rotateAsync(): Promise<void> {
    for (let index = MAX_ARCHIVED_LOG_FILES; index > 1; index -= 1) {
      try {
        await rename(archivePath(index - 1), archivePath(index));
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
    }
    try {
      await rename(filePath, archivePath(1));
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
  }

  function rotateSync(): void {
    for (let index = MAX_ARCHIVED_LOG_FILES; index > 1; index -= 1) {
      try {
        renameSync(archivePath(index - 1), archivePath(index));
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
    }
    try {
      renameSync(filePath, archivePath(1));
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
  }

  function takeBatch(existingBytes: number): {
    bytes: number;
    needsRotate: boolean;
    payload: string;
  } {
    const first = pendingRecords[0];
    if (first === undefined) {
      return { bytes: 0, needsRotate: false, payload: "" };
    }
    if (existingBytes > 0 && existingBytes + first.bytes > maxLogBytes) {
      return { bytes: 0, needsRotate: true, payload: "" };
    }
    let count = 0;
    let bytes = 0;
    while (count < pendingRecords.length) {
      const next = pendingRecords[count];
      if (next === undefined) break;
      if (
        existingBytes + bytes > 0 &&
        existingBytes + bytes + next.bytes > maxLogBytes
      ) {
        break;
      }
      bytes += next.bytes;
      count += 1;
    }
    const taken = pendingRecords.splice(0, count);
    const payload =
      taken.length === 1
        ? (taken[0]?.text ?? "")
        : taken.map((entry) => entry.text).join("");
    return { bytes, needsRotate: false, payload };
  }

  async function drainAsync(): Promise<void> {
    try {
      while (pendingRecords.length > 0) {
        if (!logDirReady) {
          await mkdir(args.logDir, { recursive: true });
          logDirReady = true;
        }
        if (currentBytes === null) {
          const diskBytes = await readLogBytesAsync();
          if (currentBytes === null) {
            currentBytes = diskBytes;
          }
        }
        if (pendingRecords.length === 0) {
          break;
        }
        const batch = takeBatch(currentBytes);
        if (batch.needsRotate) {
          await rotateAsync();
          currentBytes = 0;
          continue;
        }
        if (batch.payload.length === 0) {
          break;
        }
        syncRotatedDuringDrain = false;
        await appendFile(filePath, batch.payload, { mode: 0o600 });
        currentBytes = syncRotatedDuringDrain
          ? null
          : (currentBytes ?? 0) + batch.bytes;
        reportedWriteFailure = false;
      }
    } catch (error) {
      pendingRecords.length = 0;
      logDirReady = false;
      currentBytes = null;
      reportWriteFailure(error);
    }
  }

  function startDrain(): Promise<void> {
    if (activeDrain !== null) {
      return activeDrain;
    }
    const drain = drainAsync().finally(() => {
      if (activeDrain === drain) {
        activeDrain = null;
      }
      if (pendingRecords.length > 0) {
        scheduleFlush();
      }
    });
    activeDrain = drain;
    return drain;
  }

  function scheduleFlush(): void {
    if (flushScheduled || activeDrain !== null) {
      return;
    }
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      if (pendingRecords.length > 0 && activeDrain === null) {
        void startDrain();
      }
    });
  }

  function write(level: number, message: string): void {
    const text = `${JSON.stringify({ component: "desktop", level, time: Date.now(), msg: message })}\n`;
    pendingRecords.push({ bytes: Buffer.byteLength(text), text });
    scheduleFlush();
    writeStderr(message);
  }

  async function flush(): Promise<void> {
    while (activeDrain !== null || pendingRecords.length > 0) {
      await (activeDrain ?? startDrain());
    }
  }

  function flushSync(): void {
    if (pendingRecords.length === 0) {
      return;
    }
    try {
      while (pendingRecords.length > 0) {
        if (!logDirReady) {
          mkdirSync(args.logDir, { recursive: true });
          logDirReady = true;
        }
        if (currentBytes === null) {
          currentBytes = readLogBytesSync();
        }
        const batch = takeBatch(currentBytes);
        if (batch.needsRotate) {
          rotateSync();
          currentBytes = 0;
          if (activeDrain !== null) {
            syncRotatedDuringDrain = true;
          }
          continue;
        }
        if (batch.payload.length === 0) {
          break;
        }
        appendFileSync(filePath, batch.payload, { mode: 0o600 });
        currentBytes += batch.bytes;
        reportedWriteFailure = false;
      }
    } catch (error) {
      pendingRecords.length = 0;
      logDirReady = false;
      currentBytes = null;
      reportWriteFailure(error);
    }
  }

  return {
    error: (message) => write(50, message),
    flush,
    flushSync,
    info: (message) => write(30, message),
    warn: (message) => write(40, message),
  };
}
