import {
  closeSync,
  existsSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { z } from "zod";

const READ_CHUNK_BYTES = 8192;
const NEWLINE_BYTE = 0x0a;

const sessionHeaderSchema = z
  .object({
    type: z.literal("session"),
    cwd: z.string(),
  })
  .passthrough();

function isEnoentError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function readFirstLine(filePath: string): string | null {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch (error) {
    if (isEnoentError(error)) return null;
    throw error;
  }
  try {
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    let chunks: Buffer[] | null = null;
    while (true) {
      const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) {
        if (chunks === null) return "";
        return Buffer.concat(chunks).toString("utf8");
      }
      const slice = chunk.subarray(0, bytesRead);
      const newline = slice.indexOf(NEWLINE_BYTE);
      if (newline >= 0) {
        if (chunks === null) {
          return chunk.toString("utf8", 0, newline);
        }
        chunks.push(Buffer.from(slice.subarray(0, newline)));
        return Buffer.concat(chunks).toString("utf8");
      }
      if (chunks === null) {
        chunks = [Buffer.from(slice)];
      } else {
        chunks.push(Buffer.from(slice));
      }
    }
  } finally {
    closeSync(fd);
  }
}

export function piSessionNeedsRelocation(
  sessionFile: string,
  cwd: string,
): boolean {
  if (!statSync(cwd).isDirectory()) {
    throw new Error(
      `Cannot resume: working directory "${cwd}" is not a directory.`,
    );
  }
  const firstLine = readFirstLine(sessionFile);
  if (firstLine === null) {
    return false;
  }
  const header = sessionHeaderSchema.parse(JSON.parse(firstLine));
  return (
    header.cwd !== cwd &&
    !(existsSync(header.cwd) && realpathSync(header.cwd) === realpathSync(cwd))
  );
}

const sessionIdentitySchema = z
  .object({
    type: z.literal("session"),
    id: z.string(),
  })
  .passthrough();

export type PiSessionFileState = "missing" | "valid" | "invalid";

function evaluateSessionIdentityLine(
  line: string,
): Exclude<PiSessionFileState, "missing"> | null {
  if (!line.trim()) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  return sessionIdentitySchema.safeParse(entry).success ? "valid" : "invalid";
}

export function readPiSessionFileState(
  sessionFile: string,
): PiSessionFileState {
  let fd: number;
  try {
    fd = openSync(sessionFile, "r");
  } catch (error) {
    if (isEnoentError(error)) return "missing";
    throw error;
  }
  try {
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    let pending: Buffer[] = [];
    let sawAnyBytes = false;
    while (true) {
      const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) {
        if (!sawAnyBytes) return "valid";
        if (pending.length > 0) {
          const line =
            pending.length === 1
              ? pending[0]!.toString("utf8")
              : Buffer.concat(pending).toString("utf8");
          const result = evaluateSessionIdentityLine(line);
          if (result !== null) return result;
        }
        return "invalid";
      }
      sawAnyBytes = true;
      let start = 0;
      while (start < bytesRead) {
        const newline = chunk.subarray(start, bytesRead).indexOf(NEWLINE_BYTE);
        if (newline < 0) {
          pending.push(Buffer.from(chunk.subarray(start, bytesRead)));
          break;
        }
        const lineEnd = start + newline;
        let line: string;
        if (pending.length === 0) {
          line = chunk.toString("utf8", start, lineEnd);
        } else {
          pending.push(Buffer.from(chunk.subarray(start, lineEnd)));
          line = Buffer.concat(pending).toString("utf8");
          pending = [];
        }
        const result = evaluateSessionIdentityLine(line);
        if (result !== null) return result;
        start = lineEnd + 1;
      }
    }
  } finally {
    closeSync(fd);
  }
}
