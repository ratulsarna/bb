import type {
  SessionKey,
  SessionStore,
  SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, type WriteStream } from "node:fs";
import { open, readdir, unlink, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";

const ISO_DATETIME_PATTERN =
  /^(?:\d{4})-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/;
const TRANSCRIPT_READ_CHUNK_BYTES = 1024 * 1024;
const FORK_BOUNDARY_PROBE_BYTES = 64 * 1024;
const FORK_BOUNDARY_LINEAR_THRESHOLD = 128 * 1024;
const WRITE_BUFFER_FLUSH_BYTES = 256 * 1024;
const PROJECT_PROBE_CONCURRENCY = 16;
const FORK_WORKER_TASK = "bb-claude-session-fork";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSCRIPT_ENTRY_TYPES = new Set([
  "user",
  "assistant",
  "attachment",
  "system",
  "progress",
]);
const REWRITTEN_ATTACHMENT_TYPES = new Set([
  "attachment_answer",
  "blocked_prompts_withdrawn",
  "deferred_tools_record",
  "queued_command",
  "fork_briefing",
]);
const CLEAR_ON_FORK_KEYS = [
  "teamName",
  "agentName",
  "sessionKind",
  "entrypointInherited",
  "nestedSession",
  "slug",
  "sourceToolAssistantUUID",
  "summarizedTurnPromptUuids",
  "droppedPromptUuids",
  "sentAsUuid",
  "turnAttributionKey",
  "askedToGoOn",
] as const;
const KNOWN_REQUEST_PROVIDERS = new Set([
  "anthropic",
  "customEndpoint",
  "bedrock",
  "vertex",
  "foundry",
  "anthropicAws",
  "mantle",
  "gateway",
]);
const ANTHROPIC_PROVIDER_PATTERN = /^anthropic[A-Z][A-Za-z0-9]*$/;
const KNOWN_REQUEST_CREDENTIALS = new Set([
  "login",
  "key",
  "token",
  "cloud",
  "gateway",
  "none",
]);
const DEFAULT_REQUEST_ROUTE = {
  provider: "unrecorded",
  credential: "unrecorded",
} as const;
const REQUEST_ROUTE_TYPE = "api-request-route";
const IGNORED_TITLE_PREFIX_PATTERN =
  /^(?:\s*<[a-z][\w-]*[\s>]|\[Request interrupted by user[^\]]*\])/;
const COMMAND_NAME_PATTERN = /<command-name>(.*?)<\/command-name>/;
const BASH_INPUT_PATTERN = /<bash-input>([\s\S]*?)<\/bash-input>/;
const SKELETON_LOCATOR_KEY = "__bbForkSourceLocator";

interface ForkWorkerTask {
  task: typeof FORK_WORKER_TASK;
  configDirectory: string;
  sourceSessionId: string;
  upToMessageId: string | undefined;
  cwd: string | undefined;
}

export interface ClaudeSessionForkResult {
  sessionId: string;
  forkBoundary: string | null;
}

function parseIsoDatetime(value: unknown): string | null {
  if (typeof value !== "string" || !ISO_DATETIME_PATTERN.test(value)) {
    return null;
  }
  return Number.isNaN(Date.parse(value)) ? null : value;
}

function parseForkBoundaryTimestamp(value: unknown): string | null {
  return isPlainObject(value) ? parseIsoDatetime(value.timestamp) : null;
}

function parseForkWorkerTask(value: unknown): ForkWorkerTask | null {
  if (
    !isPlainObject(value) ||
    value.task !== FORK_WORKER_TASK ||
    typeof value.configDirectory !== "string" ||
    typeof value.sourceSessionId !== "string" ||
    (value.upToMessageId !== undefined &&
      typeof value.upToMessageId !== "string") ||
    (value.cwd !== undefined && typeof value.cwd !== "string")
  ) {
    return null;
  }
  return {
    task: FORK_WORKER_TASK,
    configDirectory: value.configDirectory,
    sourceSessionId: value.sourceSessionId,
    upToMessageId: value.upToMessageId,
    cwd: value.cwd,
  };
}

function parseForkWorkerResult(value: unknown): ClaudeSessionForkResult | null {
  if (
    !isPlainObject(value) ||
    typeof value.sessionId !== "string" ||
    (value.forkBoundary !== null && typeof value.forkBoundary !== "string")
  ) {
    return null;
  }
  return {
    sessionId: value.sessionId,
    forkBoundary: value.forkBoundary,
  };
}

type ClaudeSessionFork = {
  configDirectory: string;
  sourceSessionId: string;
  upToMessageId: string | undefined;
  cwd?: string | undefined;
};

type LineKind = "forked" | "unforked" | "neutral";

interface SourceLocator {
  byteOffset: number;
  byteLength: number;
}

export function claudeConfigDirectory(
  env: NodeJS.ProcessEnv,
  cwd: string,
): string {
  return resolve(cwd, env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
}

function cwdProjectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

export function forkClaudeSession(
  args: ClaudeSessionFork,
): Promise<ClaudeSessionForkResult> {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { task: FORK_WORKER_TASK, ...args },
    stdout: true,
  });
  worker.stdout.pipe(process.stderr, { end: false });
  return new Promise((resolvePromise, reject) => {
    let result: ClaudeSessionForkResult | undefined;
    worker.once("message", (message: unknown) => {
      const parsed = parseForkWorkerResult(message);
      if (parsed !== null) {
        result = parsed;
      }
    });
    worker.once("error", (error) => {
      reject(
        isWorkerOutOfMemory(error)
          ? new Error(
              `Claude session ${args.sourceSessionId} is too large to fork: forking it ran out of memory`,
            )
          : error,
      );
    });
    worker.once("exit", () => {
      if (result === undefined) {
        reject(
          new Error(
            `Claude session fork worker exited before forking ${args.sourceSessionId}`,
          ),
        );
      } else {
        resolvePromise(result);
      }
    });
  });
}

function isWorkerOutOfMemory(error: Error): boolean {
  return "code" in error && error.code === "ERR_WORKER_OUT_OF_MEMORY";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTranscriptRecord(
  value: unknown,
): value is Record<string, unknown> & { type: string } {
  return isPlainObject(value) && typeof value.type === "string";
}

async function forkInThisThread(
  args: ClaudeSessionFork,
): Promise<ClaudeSessionForkResult> {
  if (!UUID_PATTERN.test(args.sourceSessionId)) {
    throw new Error(`Invalid sessionId: ${args.sourceSessionId}`);
  }
  const projectsDirectory = join(args.configDirectory, "projects");
  const source = await firstProjectWithSession(
    projectsDirectory,
    args.sourceSessionId,
    async (transcript, projectDirectory) => {
      const stat = await transcript.stat();
      if (stat.size === 0) {
        return null;
      }
      const hasEntry = await fileHasValidTranscriptEntry(transcript, stat.size);
      return hasEntry
        ? {
            projectDirectory,
            sourcePath: join(projectDirectory, `${args.sourceSessionId}.jsonl`),
            fileSize: stat.size,
          }
        : null;
    },
    args.cwd,
  );
  if (source === null) {
    throw new Error(`Session ${args.sourceSessionId} not found`);
  }

  const sourceHandle = await open(source.sourcePath, "r");
  try {
    if (args.upToMessageId === undefined) {
      const fastResult = await trySinglePassStreamFork({
        sourceHandle,
        sourceFileSize: source.fileSize,
        projectDirectory: source.projectDirectory,
        sourceSessionId: args.sourceSessionId,
      });
      if (!fastResult.fallback) {
        return {
          sessionId: fastResult.sessionId,
          forkBoundary: fastResult.forkBoundary,
        };
      }
    }
    return await twoPassSkeletonFork({
      sourceHandle,
      sourceFileSize: source.fileSize,
      projectDirectory: source.projectDirectory,
      sourceSessionId: args.sourceSessionId,
      upToMessageId: args.upToMessageId,
    });
  } finally {
    await sourceHandle.close();
  }
}

async function fileHasValidTranscriptEntry(
  handle: FileHandle,
  fileSize: number,
): Promise<boolean> {
  const probeLen = Math.min(4096, fileSize);
  const head = await readExactRange(handle, 0, probeLen);
  const firstNl = head.indexOf(0x0a);
  if (firstNl !== -1) {
    let cursor = 0;
    while (cursor <= firstNl) {
      const nl = head.indexOf(0x0a, cursor);
      if (nl === -1) {
        break;
      }
      if (
        isTranscriptRecord(parseTranscriptLine(decodeLine(head, cursor, nl)))
      ) {
        return true;
      }
      cursor = nl + 1;
    }
  } else if (probeLen === fileSize) {
    return isTranscriptRecord(
      parseTranscriptLine(decodeLine(head, 0, head.length)),
    );
  }
  for await (const { line } of streamFileLines(handle, fileSize)) {
    if (isTranscriptRecord(parseTranscriptLine(line))) {
      return true;
    }
  }
  return false;
}

class BufferedLineWriter {
  private readonly stream: WriteStream;
  private buffer = "";

  constructor(filePath: string) {
    this.stream = createWriteStream(filePath, { mode: 0o600, flags: "wx" });
  }

  async writeJsonLine(entry: unknown): Promise<void> {
    this.buffer += `${JSON.stringify(entry)}\n`;
    if (this.buffer.length >= WRITE_BUFFER_FLUSH_BYTES) {
      await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) {
      return;
    }
    const chunk = this.buffer;
    this.buffer = "";
    if (!this.stream.write(chunk)) {
      await once(this.stream, "drain");
    }
  }

  async close(): Promise<void> {
    await this.flush();
    this.stream.end();
    await once(this.stream, "finish");
  }

  destroy(): void {
    this.buffer = "";
    this.stream.destroy();
  }
}

class BufferedRegionReader {
  private readonly handle: FileHandle;
  private readonly fileSize: number;
  private buffer = Buffer.allocUnsafe(TRANSCRIPT_READ_CHUNK_BYTES);
  private bufStart = 0;
  private bufEnd = 0;

  constructor(handle: FileHandle, fileSize: number) {
    this.handle = handle;
    this.fileSize = fileSize;
  }

  async readSlice(offset: number, length: number): Promise<string> {
    if (length === 0) {
      return "";
    }
    const end = offset + length;
    if (offset >= this.bufStart && end <= this.bufEnd) {
      return this.buffer.toString(
        "utf8",
        offset - this.bufStart,
        end - this.bufStart,
      );
    }
    if (length > this.buffer.length) {
      const exact = await readExactRange(this.handle, offset, length);
      return exact.toString("utf8");
    }
    const toRead = Math.min(this.buffer.length, this.fileSize - offset);
    let loaded = 0;
    while (loaded < toRead) {
      const { bytesRead } = await this.handle.read(
        this.buffer,
        loaded,
        toRead - loaded,
        offset + loaded,
      );
      if (bytesRead <= 0) {
        break;
      }
      loaded += bytesRead;
    }
    this.bufStart = offset;
    this.bufEnd = offset + loaded;
    const sliceEnd = Math.min(length, loaded);
    return this.buffer.toString("utf8", 0, sliceEnd);
  }
}

async function* streamFileLines(
  handle: FileHandle,
  fileSize: number,
): AsyncGenerator<{ line: string; byteOffset: number; byteLength: number }> {
  const chunk = Buffer.allocUnsafe(TRANSCRIPT_READ_CHUNK_BYTES);
  let position = 0;
  let carryPieces: Buffer[] = [];
  let carryBytes = 0;
  let carryStartOffset = 0;

  while (position < fileSize) {
    const toRead = Math.min(chunk.length, fileSize - position);
    const { bytesRead } = await handle.read(chunk, 0, toRead, position);
    if (bytesRead <= 0) {
      break;
    }
    let cursor = 0;
    while (cursor < bytesRead) {
      const nl = chunk.indexOf(0x0a, cursor);
      if (nl === -1 || nl >= bytesRead) {
        if (carryBytes === 0) {
          carryStartOffset = position + cursor;
        }
        const piece = Buffer.from(chunk.subarray(cursor, bytesRead));
        carryPieces.push(piece);
        carryBytes += piece.length;
        break;
      }
      if (carryBytes === 0) {
        const lineEnd = nl > cursor && chunk[nl - 1] === 0x0d ? nl - 1 : nl;
        yield {
          line: chunk.toString("utf8", cursor, lineEnd),
          byteOffset: position + cursor,
          byteLength: lineEnd - cursor,
        };
      } else {
        if (nl > cursor) {
          const piece = Buffer.from(chunk.subarray(cursor, nl));
          carryPieces.push(piece);
          carryBytes += piece.length;
        }
        const combined = Buffer.concat(carryPieces, carryBytes);
        const lineEnd =
          combined.length > 0 && combined[combined.length - 1] === 0x0d
            ? combined.length - 1
            : combined.length;
        yield {
          line: combined.toString("utf8", 0, lineEnd),
          byteOffset: carryStartOffset,
          byteLength: lineEnd,
        };
        carryPieces = [];
        carryBytes = 0;
      }
      cursor = nl + 1;
    }
    position += bytesRead;
  }

  if (carryBytes > 0) {
    const combined = Buffer.concat(carryPieces, carryBytes);
    const lineEnd =
      combined.length > 0 && combined[combined.length - 1] === 0x0d
        ? combined.length - 1
        : combined.length;
    yield {
      line: combined.toString("utf8", 0, lineEnd),
      byteOffset: carryStartOffset,
      byteLength: lineEnd,
    };
  }
}

function normalizeRequestRoute(
  entry: Record<string, unknown>,
): { provider: string; credential: string } | undefined {
  const { provider, credential } = entry;
  if (typeof provider !== "string" || typeof credential !== "string") {
    return undefined;
  }
  if (
    provider === DEFAULT_REQUEST_ROUTE.provider &&
    credential === DEFAULT_REQUEST_ROUTE.credential
  ) {
    return { ...DEFAULT_REQUEST_ROUTE };
  }
  const normalizedProvider =
    KNOWN_REQUEST_PROVIDERS.has(provider) ||
    ANTHROPIC_PROVIDER_PATTERN.test(provider)
      ? provider
      : "other";
  const normalizedCredential = KNOWN_REQUEST_CREDENTIALS.has(credential)
    ? credential
    : "other";
  return { provider: normalizedProvider, credential: normalizedCredential };
}

function resolveRequestSessionId(
  entry: Record<string, unknown>,
): string | undefined {
  if (entry.type !== "assistant") {
    return undefined;
  }
  const forkedFromSessionId = isPlainObject(entry.forkedFrom)
    ? entry.forkedFrom.sessionId
    : undefined;
  for (const candidate of [
    entry.requestSessionId,
    forkedFromSessionId,
    entry.sessionId,
  ]) {
    if (typeof candidate === "string") {
      return candidate;
    }
  }
  return undefined;
}

function isHex4(value: string): boolean {
  if (value.length !== 4) {
    return false;
  }
  for (let i = 0; i < 4; i += 1) {
    const code = value.charCodeAt(i);
    if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102))) {
      return false;
    }
  }
  return true;
}

function stripPastedContentWrappers(text: string): string {
  if (!text.includes('<pasted_content id="')) {
    return text;
  }
  const parts: string[] = [];
  let copiedUpTo = 0;
  let searchFrom = 0;
  for (;;) {
    const openIndex = text.indexOf('<pasted_content id="', searchFrom);
    if (openIndex === -1) {
      break;
    }
    const idStart = openIndex + 20;
    const id = text.slice(idStart, idStart + 4);
    if (!isHex4(id) || !text.startsWith('">\n', idStart + 4)) {
      searchFrom = idStart;
      continue;
    }
    const bodyStart = idStart + 7;
    const closingTag = `</pasted_content id="${id}">`;
    const closeIndex = text.indexOf(`\n${closingTag}`, bodyStart - 1) + 1;
    if (closeIndex === 0) {
      break;
    }
    let blockStart = openIndex;
    for (
      let i = 0;
      i < 2 && blockStart > copiedUpTo && text[blockStart - 1] === "\n";
      i += 1
    ) {
      blockStart -= 1;
    }
    if (blockStart > copiedUpTo) {
      parts.push(text.slice(copiedUpTo, blockStart));
    }
    copiedUpTo = closeIndex + closingTag.length;
    for (let i = 0; i < 2 && text[copiedUpTo] === "\n"; i += 1) {
      copiedUpTo += 1;
    }
    parts.push(text.slice(bodyStart, closeIndex - 1));
    searchFrom = copiedUpTo;
  }
  if (copiedUpTo < text.length) {
    parts.push(text.slice(copiedUpTo));
  }
  return parts.join("");
}

function truncateCodePoints(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  let end = maxLength;
  if (
    end > 0 &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff
  ) {
    end -= 1;
  }
  return text.slice(0, end);
}

function extractFirstUserTitle(
  entry: Record<string, unknown>,
  state: { commandFallback: string },
): string | undefined {
  if (
    entry.type !== "user" ||
    entry.isMeta === true ||
    entry.isCompactSummary === true
  ) {
    return undefined;
  }
  const message = entry.message;
  if (!isPlainObject(message)) {
    return undefined;
  }
  const content = message.content;
  const candidates: string[] = [];
  if (typeof content === "string") {
    candidates.push(content);
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isPlainObject(block)) {
        continue;
      }
      if (block.type === "tool_result") {
        return undefined;
      }
      if (block.type === "text" && typeof block.text === "string") {
        candidates.push(block.text);
      }
    }
  }
  for (const candidate of candidates) {
    let cleaned = stripPastedContentWrappers(candidate)
      .replaceAll("\n", " ")
      .trim();
    if (!cleaned) {
      continue;
    }
    const commandMatch = COMMAND_NAME_PATTERN.exec(cleaned);
    if (commandMatch?.[1] !== undefined) {
      if (!state.commandFallback) {
        state.commandFallback = commandMatch[1];
      }
      continue;
    }
    const bashMatch = BASH_INPUT_PATTERN.exec(cleaned);
    if (bashMatch?.[1] !== undefined) {
      return `! ${bashMatch[1].trim()}`;
    }
    if (IGNORED_TITLE_PREFIX_PATTERN.test(cleaned)) {
      continue;
    }
    if (cleaned.length > 200) {
      cleaned = `${truncateCodePoints(cleaned, 200).trim()}…`;
    }
    return cleaned;
  }
  return undefined;
}

type SinglePassOutcome =
  | { fallback: true }
  | { fallback: false; sessionId: string; forkBoundary: string };

async function trySinglePassStreamFork(args: {
  sourceHandle: FileHandle;
  sourceFileSize: number;
  projectDirectory: string;
  sourceSessionId: string;
}): Promise<SinglePassOutcome> {
  const forkedSessionId = randomUUID();
  const destPath = join(args.projectDirectory, `${forkedSessionId}.jsonl`);
  const writer = new BufferedLineWriter(destPath);
  const nonProgressUuidMap = new Map<string, string>();
  const progressParentMap = new Map<
    string,
    { parentUuid: string | null; newUuid: string }
  >();
  const unresolvedRefs = new Set<string>();
  const requestRoutes = new Map<
    string,
    { provider: string; credential: string }
  >();
  const contentReplacements: Record<string, unknown>[] = [];
  const titleState = { commandFallback: "" };

  let headersFlushed = false;
  let historySuppressed = false;
  let atisLatch: string | undefined;
  let toolsUsed: string[] | undefined;
  let relocatedCwd: string | undefined;
  let customTitle: string | undefined;
  let aiTitle: string | undefined;
  let firstUserTitle: string | undefined;
  let pendingLastMessage: Record<string, unknown> | null = null;
  let forkedMessageCount = 0;

  const lookupAnyUuid = (oldUuid: string): string | undefined => {
    const mapped = nonProgressUuidMap.get(oldUuid);
    if (mapped !== undefined) {
      return mapped;
    }
    return progressParentMap.get(oldUuid)?.newUuid;
  };

  const abortToFallback = async (): Promise<SinglePassOutcome> => {
    writer.destroy();
    await unlink(destPath).catch(() => {});
    return { fallback: true };
  };

  try {
    for await (const { line } of streamFileLines(
      args.sourceHandle,
      args.sourceFileSize,
    )) {
      const parsed = parseTranscriptLine(line);
      if (!isTranscriptRecord(parsed)) {
        continue;
      }

      if (typeof parsed.customTitle === "string" && parsed.customTitle) {
        customTitle = parsed.customTitle;
      }
      if (typeof parsed.aiTitle === "string" && parsed.aiTitle) {
        aiTitle = parsed.aiTitle;
      }
      if (firstUserTitle === undefined && parsed.type === "user") {
        if (parsed.pluginPrompt !== undefined) {
          return await abortToFallback();
        }
        const extracted = extractFirstUserTitle(parsed, titleState);
        if (extracted !== undefined) {
          firstUserTitle = extracted;
        }
      }

      if (
        TRANSCRIPT_ENTRY_TYPES.has(parsed.type) &&
        typeof parsed.uuid === "string"
      ) {
        if (parsed.isSidechain) {
          continue;
        }
        const originalUuid = parsed.uuid;
        if (
          nonProgressUuidMap.has(originalUuid) ||
          progressParentMap.has(originalUuid) ||
          unresolvedRefs.has(originalUuid)
        ) {
          return await abortToFallback();
        }
        if (
          parsed.type === "system" &&
          isPlainObject(parsed.compactMetadata) &&
          ("preservedMessages" in parsed.compactMetadata ||
            "preservedSegment" in parsed.compactMetadata)
        ) {
          return await abortToFallback();
        }
        if (parsed.type === "system" && parsed.subtype === "voice_call_talk") {
          return await abortToFallback();
        }
        if (
          parsed.type === "attachment" &&
          isPlainObject(parsed.attachment) &&
          typeof parsed.attachment.type === "string" &&
          REWRITTEN_ATTACHMENT_TYPES.has(parsed.attachment.type)
        ) {
          return await abortToFallback();
        }

        if (parsed.type === "progress") {
          progressParentMap.set(originalUuid, {
            parentUuid:
              typeof parsed.parentUuid === "string" ? parsed.parentUuid : null,
            newUuid: randomUUID(),
          });
          continue;
        }

        if (!headersFlushed) {
          if (historySuppressed) {
            await writer.writeJsonLine({
              type: "history-suppression",
              sessionId: forkedSessionId,
              cause: "fork_inherit",
              ts: new Date().toISOString(),
            });
          }
          const routesToWrite =
            requestRoutes.size > 0
              ? [...requestRoutes.values()]
              : [{ ...DEFAULT_REQUEST_ROUTE }];
          for (const route of routesToWrite) {
            await writer.writeJsonLine({
              type: REQUEST_ROUTE_TYPE,
              ...route,
              sessionId: forkedSessionId,
            });
          }
          headersFlushed = true;
        }

        if (pendingLastMessage !== null) {
          await writer.writeJsonLine(pendingLastMessage);
        }

        const newUuid = randomUUID();
        nonProgressUuidMap.set(originalUuid, newUuid);

        let resolvedParent: string | null = null;
        let currentParent =
          typeof parsed.parentUuid === "string" ? parsed.parentUuid : null;
        let visitedProgress: Set<string> | undefined;
        while (currentParent) {
          const direct = nonProgressUuidMap.get(currentParent);
          if (direct !== undefined) {
            resolvedParent = direct;
            break;
          }
          const progressNode = progressParentMap.get(currentParent);
          if (progressNode !== undefined) {
            if (visitedProgress === undefined) {
              visitedProgress = new Set();
            }
            if (visitedProgress.has(currentParent)) {
              resolvedParent = progressNode.newUuid;
              break;
            }
            visitedProgress.add(currentParent);
            currentParent = progressNode.parentUuid;
            continue;
          }
          unresolvedRefs.add(currentParent);
          break;
        }

        let resolvedLogicalParent: string | null | undefined;
        if (parsed.logicalParentUuid === undefined) {
          resolvedLogicalParent = undefined;
        } else if (parsed.logicalParentUuid === null) {
          resolvedLogicalParent = null;
        } else if (typeof parsed.logicalParentUuid === "string") {
          const mappedLogical = lookupAnyUuid(parsed.logicalParentUuid);
          if (mappedLogical === undefined) {
            unresolvedRefs.add(parsed.logicalParentUuid);
            resolvedLogicalParent = null;
          } else {
            resolvedLogicalParent = mappedLogical;
          }
        } else {
          resolvedLogicalParent = null;
        }

        const requestSessionId = resolveRequestSessionId(parsed);
        if (
          parsed.type === "system" &&
          parsed.subtype === "model_refusal_fallback"
        ) {
          parsed.neutralizedByFork = true;
        }
        if (
          parsed.type === "system" &&
          isPlainObject(parsed.compactMetadata) &&
          "runningTurnSends" in parsed.compactMetadata
        ) {
          const { runningTurnSends: _dropped, ...restMeta } =
            parsed.compactMetadata;
          parsed.compactMetadata = restMeta;
        }

        parsed.uuid = newUuid;
        parsed.parentUuid = resolvedParent;
        if (resolvedLogicalParent !== undefined) {
          parsed.logicalParentUuid = resolvedLogicalParent;
        } else {
          delete parsed.logicalParentUuid;
        }
        parsed.sessionId = forkedSessionId;
        parsed.isSidechain = false;
        for (const key of CLEAR_ON_FORK_KEYS) {
          delete parsed[key];
        }
        if (requestSessionId !== undefined) {
          parsed.requestSessionId = requestSessionId;
        } else {
          delete parsed.requestSessionId;
        }
        parsed.forkedFrom = {
          sessionId: args.sourceSessionId,
          messageUuid: originalUuid,
        };

        pendingLastMessage = parsed;
        forkedMessageCount += 1;
        continue;
      }

      if (
        parsed.type === "data-flow-records" ||
        parsed.type === "data-flow-incomplete" ||
        parsed.type === "derived-from" ||
        parsed.type === "hybrid-organization" ||
        parsed.type === "session-owner" ||
        parsed.type === "isolation-latch"
      ) {
        return await abortToFallback();
      }
      if (parsed.type === "history-suppression") {
        if (headersFlushed) {
          return await abortToFallback();
        }
        historySuppressed = true;
      } else if (parsed.type === REQUEST_ROUTE_TYPE) {
        const route = normalizeRequestRoute(parsed);
        if (route !== undefined) {
          const key = `${route.provider}:${route.credential}`;
          if (headersFlushed) {
            if (!requestRoutes.has(key)) {
              return await abortToFallback();
            }
          } else {
            requestRoutes.set(key, route);
          }
        }
      } else if (
        parsed.type === "content-replacement" &&
        parsed.sessionId === args.sourceSessionId &&
        Array.isArray(parsed.replacements)
      ) {
        for (const item of parsed.replacements) {
          if (isPlainObject(item)) {
            contentReplacements.push(item);
          }
        }
      } else if (
        parsed.type === "atis-latch" &&
        parsed.sessionId === args.sourceSessionId &&
        typeof parsed.atis === "string" &&
        /^[\x21-\x7e]*$/.test(parsed.atis)
      ) {
        atisLatch = parsed.atis;
      } else if (
        parsed.type === "tools-used" &&
        parsed.sessionId === args.sourceSessionId &&
        Array.isArray(parsed.tools)
      ) {
        toolsUsed = parsed.tools.filter(
          (tool): tool is string => typeof tool === "string" && tool !== "",
        );
      } else if (
        parsed.type === "relocated" &&
        parsed.sessionId === args.sourceSessionId &&
        typeof parsed.relocatedCwd === "string" &&
        parsed.relocatedCwd !== ""
      ) {
        relocatedCwd = parsed.relocatedCwd;
      }
    }

    if (forkedMessageCount === 0 || pendingLastMessage === null) {
      writer.destroy();
      await unlink(destPath).catch(() => {});
      throw new Error(
        `Session ${args.sourceSessionId} has no messages to fork`,
      );
    }

    const forkTimestamp = new Date().toISOString();
    pendingLastMessage.timestamp = forkTimestamp;
    await writer.writeJsonLine(pendingLastMessage);

    if (contentReplacements.length > 0) {
      await writer.writeJsonLine({
        type: "content-replacement",
        sessionId: forkedSessionId,
        replacements: contentReplacements,
        uuid: randomUUID(),
        timestamp: forkTimestamp,
      });
    }
    if (atisLatch !== undefined) {
      await writer.writeJsonLine({
        type: "atis-latch",
        sessionId: forkedSessionId,
        atis: atisLatch,
      });
    }
    if (toolsUsed !== undefined) {
      await writer.writeJsonLine({
        type: "tools-used",
        sessionId: forkedSessionId,
        tools: toolsUsed,
      });
    }
    if (relocatedCwd !== undefined) {
      await writer.writeJsonLine({
        type: "relocated",
        sessionId: forkedSessionId,
        relocatedCwd,
      });
    }

    const titleBase =
      customTitle ||
      aiTitle ||
      firstUserTitle ||
      titleState.commandFallback ||
      "Forked session";
    await writer.writeJsonLine({
      type: "custom-title",
      sessionId: forkedSessionId,
      customTitle: `${titleBase} (fork)`,
      uuid: randomUUID(),
      timestamp: forkTimestamp,
    });

    await writer.close();
    return {
      fallback: false,
      sessionId: forkedSessionId,
      forkBoundary: forkTimestamp,
    };
  } catch (error) {
    writer.destroy();
    await unlink(destPath).catch(() => {});
    throw error;
  }
}

function buildSkeletonMessage(
  entry: Record<string, unknown>,
  keepTitleText: boolean,
): unknown {
  const message = entry.message;
  if (!isPlainObject(message)) {
    return message;
  }
  const content = message.content;
  if (entry.type === "assistant") {
    const skeleton: Record<string, unknown> = {};
    if (typeof message.id === "string") {
      skeleton.id = message.id;
    }
    if (Array.isArray(content)) {
      const toolUses: Record<string, unknown>[] = [];
      for (const block of content) {
        if (
          isPlainObject(block) &&
          block.type === "tool_use" &&
          typeof block.id === "string"
        ) {
          toolUses.push({ type: "tool_use", id: block.id });
        }
      }
      if (toolUses.length > 0) {
        skeleton.content = toolUses;
      }
    }
    return skeleton;
  }
  if (entry.type === "user") {
    if (keepTitleText) {
      if (typeof content === "string") {
        return { content };
      }
      if (Array.isArray(content)) {
        const blocks: Record<string, unknown>[] = [];
        let hasToolResult = false;
        for (const block of content) {
          if (!isPlainObject(block)) {
            continue;
          }
          if (block.type === "tool_result") {
            hasToolResult = true;
            if (typeof block.tool_use_id === "string") {
              blocks.push({
                type: "tool_result",
                tool_use_id: block.tool_use_id,
              });
            } else {
              blocks.push({ type: "tool_result" });
            }
          } else if (block.type === "text" && typeof block.text === "string") {
            blocks.push({ type: "text", text: block.text });
          }
        }
        return {
          content: hasToolResult
            ? blocks.filter((block) => block.type === "tool_result")
            : blocks,
        };
      }
      return {};
    }
    if (Array.isArray(content)) {
      const toolResults: Record<string, unknown>[] = [];
      for (const block of content) {
        if (isPlainObject(block) && block.type === "tool_result") {
          toolResults.push(
            typeof block.tool_use_id === "string"
              ? { type: "tool_result", tool_use_id: block.tool_use_id }
              : { type: "tool_result" },
          );
        }
      }
      return toolResults.length > 0 ? { content: toolResults } : {};
    }
    return {};
  }
  return message;
}

function buildSkeletonEntry(
  entry: Record<string, unknown> & { type: string },
  locator: SourceLocator,
  keepTitleText: boolean,
): SessionStoreEntry {
  if (
    !TRANSCRIPT_ENTRY_TYPES.has(entry.type) ||
    typeof entry.uuid !== "string"
  ) {
    return entry;
  }
  const skeleton: Record<string, unknown> = {
    type: entry.type,
    uuid: entry.uuid,
    [SKELETON_LOCATOR_KEY]: locator,
  };
  const copyKeys = [
    "parentUuid",
    "logicalParentUuid",
    "sessionId",
    "timestamp",
    "isSidechain",
    "subtype",
    "compactMetadata",
    "forkedFrom",
    "requestSessionId",
    "teamName",
    "agentId",
    "sourceToolAssistantUUID",
    "isMeta",
    "isCompactSummary",
    "pluginRow",
    "pluginPrompt",
    "dataFlowOn",
    "customTitle",
    "aiTitle",
  ] as const;
  for (const key of copyKeys) {
    if (key in entry) {
      skeleton[key] = entry[key];
    }
  }
  if (entry.type === "system" && entry.content === "") {
    skeleton.content = "";
  }
  if (entry.type === "system" && entry.subtype === "voice_call_talk") {
    if ("fold" in entry) {
      skeleton.fold = entry.fold;
    }
  }
  if (
    entry.type === "attachment" &&
    isPlainObject(entry.attachment) &&
    typeof entry.attachment.type === "string" &&
    REWRITTEN_ATTACHMENT_TYPES.has(entry.attachment.type)
  ) {
    skeleton.attachment = entry.attachment;
  }
  if ("message" in entry) {
    skeleton.message = buildSkeletonMessage(entry, keepTitleText);
  }
  return skeleton as SessionStoreEntry;
}

function applyForkSkeletonPatch(
  full: Record<string, unknown>,
  forkedSkeleton: Record<string, unknown>,
): Record<string, unknown> {
  full.uuid = forkedSkeleton.uuid;
  full.parentUuid = forkedSkeleton.parentUuid;
  if ("logicalParentUuid" in forkedSkeleton) {
    full.logicalParentUuid = forkedSkeleton.logicalParentUuid;
  } else {
    delete full.logicalParentUuid;
  }
  full.sessionId = forkedSkeleton.sessionId;
  if ("timestamp" in forkedSkeleton) {
    full.timestamp = forkedSkeleton.timestamp;
  }
  full.isSidechain = forkedSkeleton.isSidechain;
  for (const key of CLEAR_ON_FORK_KEYS) {
    delete full[key];
  }
  if (forkedSkeleton.requestSessionId !== undefined) {
    full.requestSessionId = forkedSkeleton.requestSessionId;
  } else {
    delete full.requestSessionId;
  }
  full.forkedFrom = forkedSkeleton.forkedFrom;
  if ("neutralizedByFork" in forkedSkeleton) {
    full.neutralizedByFork = forkedSkeleton.neutralizedByFork;
  }
  if ("compactMetadata" in forkedSkeleton) {
    full.compactMetadata = forkedSkeleton.compactMetadata;
  }
  if (
    full.type === "attachment" &&
    isPlainObject(forkedSkeleton.attachment) &&
    typeof forkedSkeleton.attachment.type === "string" &&
    REWRITTEN_ATTACHMENT_TYPES.has(forkedSkeleton.attachment.type)
  ) {
    full.attachment = forkedSkeleton.attachment;
  }
  if (
    full.type === "system" &&
    full.subtype === "voice_call_talk" &&
    "fold" in forkedSkeleton
  ) {
    full.fold = forkedSkeleton.fold;
  }
  return full;
}

async function twoPassSkeletonFork(args: {
  sourceHandle: FileHandle;
  sourceFileSize: number;
  projectDirectory: string;
  sourceSessionId: string;
  upToMessageId: string | undefined;
}): Promise<ClaudeSessionForkResult> {
  const skeletonEntries: SessionStoreEntry[] = [];
  let titleCandidatesRemaining = true;
  const titleProbeState = { commandFallback: "" };

  for await (const { line, byteOffset, byteLength } of streamFileLines(
    args.sourceHandle,
    args.sourceFileSize,
  )) {
    const parsed = parseTranscriptLine(line);
    if (!isTranscriptRecord(parsed)) {
      continue;
    }
    let keepTitleText = false;
    if (
      titleCandidatesRemaining &&
      parsed.type === "user" &&
      parsed.isMeta !== true &&
      parsed.isCompactSummary !== true
    ) {
      keepTitleText = true;
      if (extractFirstUserTitle(parsed, titleProbeState) !== undefined) {
        titleCandidatesRemaining = false;
      }
    }
    skeletonEntries.push(
      buildSkeletonEntry(parsed, { byteOffset, byteLength }, keepTitleText),
    );
  }

  let forkedEntries: SessionStoreEntry[] | undefined;
  let forkedSessionId: string | undefined;
  const skeletonStore: SessionStore = {
    async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
      if (key.subpath !== undefined) {
        return null;
      }
      return skeletonEntries.length > 0 ? skeletonEntries : null;
    },
    async append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void> {
      forkedSessionId = key.sessionId;
      forkedEntries = entries;
    },
  };

  const { forkSession } = await import("@anthropic-ai/claude-agent-sdk");
  const result = await forkSession(args.sourceSessionId, {
    sessionStore: skeletonStore,
    ...(args.upToMessageId !== undefined
      ? { upToMessageId: args.upToMessageId }
      : {}),
  });
  const targetSessionId = forkedSessionId ?? result.sessionId;
  const entriesToWrite = forkedEntries ?? [];
  const destPath = join(args.projectDirectory, `${targetSessionId}.jsonl`);
  const writer = new BufferedLineWriter(destPath);
  const reader = new BufferedRegionReader(
    args.sourceHandle,
    args.sourceFileSize,
  );
  let lastForkedEntry: Record<string, unknown> | null = null;

  try {
    for (const entry of entriesToWrite) {
      if (!isPlainObject(entry)) {
        await writer.writeJsonLine(entry);
        continue;
      }
      const locator = entry[SKELETON_LOCATOR_KEY];
      if (
        isPlainObject(locator) &&
        typeof locator.byteOffset === "number" &&
        typeof locator.byteLength === "number"
      ) {
        const rawLine = await reader.readSlice(
          locator.byteOffset,
          locator.byteLength,
        );
        const full = parseTranscriptLine(rawLine);
        if (isPlainObject(full)) {
          const patched = applyForkSkeletonPatch(full, entry);
          if ("forkedFrom" in patched) {
            lastForkedEntry = patched;
          }
          await writer.writeJsonLine(patched);
          continue;
        }
      }
      if (SKELETON_LOCATOR_KEY in entry) {
        const { [SKELETON_LOCATOR_KEY]: _removed, ...clean } = entry;
        await writer.writeJsonLine(clean);
      } else {
        await writer.writeJsonLine(entry);
      }
    }
    await writer.close();
  } catch (error) {
    writer.destroy();
    await unlink(destPath).catch(() => {});
    throw error;
  }

  return {
    sessionId: targetSessionId,
    forkBoundary: parseForkBoundaryTimestamp(lastForkedEntry),
  };
}

export async function readClaudeForkBoundary(
  configDirectory: string,
  sessionId: string,
  cwd?: string,
): Promise<string | null> {
  const found = await firstProjectWithSession(
    join(configDirectory, "projects"),
    sessionId,
    async (transcript) => ({
      boundary: await readForkBoundaryFromHandle(transcript),
    }),
    cwd,
  );
  return found?.boundary ?? null;
}

async function firstProjectWithSession<T>(
  projectsDirectory: string,
  sessionId: string,
  read: (transcript: FileHandle, projectDirectory: string) => Promise<T | null>,
  cwd?: string,
): Promise<T | null> {
  const preferredDirectory =
    cwd !== undefined && cwd.length > 0
      ? join(projectsDirectory, cwdProjectSlug(cwd))
      : undefined;
  if (preferredDirectory !== undefined) {
    let transcript: FileHandle | undefined;
    try {
      transcript = await open(join(preferredDirectory, `${sessionId}.jsonl`));
    } catch {
      transcript = undefined;
    }
    if (transcript !== undefined) {
      try {
        const result = await read(transcript, preferredDirectory);
        if (result !== null) {
          return result;
        }
      } finally {
        await transcript.close();
      }
    }
  }

  const projectDirectories = (
    await listProjectDirectories(projectsDirectory)
  ).filter((directory) => directory !== preferredDirectory);
  const found = new Map<number, T>();
  let firstFound = projectDirectories.length;
  let next = 0;
  await Promise.all(
    Array.from(
      {
        length: Math.min(PROJECT_PROBE_CONCURRENCY, projectDirectories.length),
      },
      async () => {
        while (next < firstFound) {
          const index = next++;
          const projectDirectory = projectDirectories[index]!;
          let transcript: FileHandle;
          try {
            transcript = await open(
              join(projectDirectory, `${sessionId}.jsonl`),
            );
          } catch {
            continue;
          }
          try {
            const result = await read(transcript, projectDirectory);
            if (result !== null) {
              found.set(index, result);
              firstFound = Math.min(firstFound, index);
            }
          } finally {
            await transcript.close();
          }
        }
      },
    ),
  );
  return found.get(firstFound) ?? null;
}

function classifyBoundaryLine(line: string): LineKind {
  if (line.includes('"forkedFrom":')) {
    return "forked";
  }
  if (line.includes('"uuid":')) {
    return "unforked";
  }
  return "neutral";
}

function extractForkBoundaryTimestamp(line: string): string | null {
  return parseForkBoundaryTimestamp(parseTranscriptLine(line));
}

async function readExactRange(
  handle: FileHandle,
  offset: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(
      buffer,
      totalRead,
      length - totalRead,
      offset + totalRead,
    );
    if (bytesRead <= 0) {
      break;
    }
    totalRead += bytesRead;
  }
  return totalRead === length ? buffer : buffer.subarray(0, totalRead);
}

function decodeLine(buffer: Buffer, start: number, end: number): string {
  const trimmedEnd = end > start && buffer[end - 1] === 0x0d ? end - 1 : end;
  return buffer.toString("utf8", start, trimmedEnd);
}

async function findLineStartBackward(
  handle: FileHandle,
  fromOffset: number,
  minOffset: number,
): Promise<number> {
  let cursor = fromOffset;
  while (cursor > minOffset) {
    const readStart = Math.max(minOffset, cursor - FORK_BOUNDARY_PROBE_BYTES);
    const buf = await readExactRange(handle, readStart, cursor - readStart);
    const nl = buf.lastIndexOf(0x0a);
    if (nl !== -1) {
      return readStart + nl + 1;
    }
    cursor = readStart;
  }
  return minOffset;
}

async function findLineEndForward(
  handle: FileHandle,
  fromOffset: number,
  maxOffset: number,
): Promise<number> {
  let cursor = fromOffset;
  while (cursor < maxOffset) {
    const readLen = Math.min(FORK_BOUNDARY_PROBE_BYTES, maxOffset - cursor);
    const buf = await readExactRange(handle, cursor, readLen);
    if (buf.length === 0) {
      return cursor;
    }
    const nl = buf.indexOf(0x0a);
    if (nl !== -1) {
      return cursor + nl + 1;
    }
    cursor += buf.length;
  }
  return maxOffset;
}

async function readLineAtExactStart(
  handle: FileHandle,
  lineStart: number,
  maxOffset: number,
): Promise<{ line: string; lineEnd: number }> {
  const lineEnd = await findLineEndForward(handle, lineStart, maxOffset);
  const raw = await readExactRange(handle, lineStart, lineEnd - lineStart);
  const endWithoutNl =
    raw.length > 0 && raw[raw.length - 1] === 0x0a
      ? raw.length - 1
      : raw.length;
  return { line: decodeLine(raw, 0, endWithoutNl), lineEnd };
}

async function scanCompleteLinesInRange(
  handle: FileHandle,
  start: number,
  end: number,
  initialTimestamp: string | null,
): Promise<string | null> {
  let lastForkedTimestamp = initialTimestamp;
  if (start >= end) {
    return lastForkedTimestamp;
  }
  const buffer = await readExactRange(handle, start, end - start);
  let cursor = 0;
  while (cursor < buffer.length) {
    const nl = buffer.indexOf(0x0a, cursor);
    const lineEnd = nl === -1 ? buffer.length : nl;
    const line = decodeLine(buffer, cursor, lineEnd);
    const kind = classifyBoundaryLine(line);
    if (kind === "forked") {
      lastForkedTimestamp = extractForkBoundaryTimestamp(line);
    } else if (kind === "unforked") {
      break;
    }
    if (nl === -1) {
      break;
    }
    cursor = nl + 1;
  }
  return lastForkedTimestamp;
}

async function readForkBoundaryFromHandle(
  transcript: FileHandle,
): Promise<string | null> {
  const { size: fileSize } = await transcript.stat();
  if (fileSize === 0) {
    return null;
  }
  if (fileSize <= FORK_BOUNDARY_LINEAR_THRESHOLD) {
    return scanCompleteLinesInRange(transcript, 0, fileSize, null);
  }

  let lastForkedTimestamp: string | null = null;
  let sawForked = false;
  let lo = 0;

  while (lo < fileSize) {
    const readLen = Math.min(FORK_BOUNDARY_PROBE_BYTES, fileSize - lo);
    const chunk = await readExactRange(transcript, lo, readLen);
    if (chunk.length === 0) {
      return lastForkedTimestamp;
    }
    const lastNl = chunk.lastIndexOf(0x0a);
    if (lastNl === -1) {
      const { line, lineEnd } = await readLineAtExactStart(
        transcript,
        lo,
        fileSize,
      );
      const kind = classifyBoundaryLine(line);
      if (kind === "forked") {
        lastForkedTimestamp = extractForkBoundaryTimestamp(line);
        sawForked = true;
      } else if (kind === "unforked") {
        return lastForkedTimestamp;
      }
      lo = lineEnd;
      if (sawForked) {
        break;
      }
      continue;
    }
    let cursor = 0;
    while (cursor <= lastNl) {
      const nl = chunk.indexOf(0x0a, cursor);
      const line = decodeLine(chunk, cursor, nl);
      const kind = classifyBoundaryLine(line);
      if (kind === "forked") {
        lastForkedTimestamp = extractForkBoundaryTimestamp(line);
        sawForked = true;
      } else if (kind === "unforked") {
        return lastForkedTimestamp;
      }
      cursor = nl + 1;
    }
    lo += lastNl + 1;
    if (sawForked) {
      break;
    }
  }

  if (!sawForked || lo >= fileSize) {
    return lastForkedTimestamp;
  }

  let hi = fileSize;
  while (hi - lo > FORK_BOUNDARY_LINEAR_THRESHOLD) {
    const mid = Math.floor((lo + hi) / 2);
    const windowStart = Math.max(
      lo,
      mid - Math.floor(FORK_BOUNDARY_PROBE_BYTES / 2),
    );
    const windowLen = Math.min(FORK_BOUNDARY_PROBE_BYTES, hi - windowStart);
    const windowBuf = await readExactRange(transcript, windowStart, windowLen);
    const relMid = mid - windowStart;

    const prevNl = relMid > 0 ? windowBuf.lastIndexOf(0x0a, relMid - 1) : -1;
    const lineStart =
      prevNl !== -1
        ? windowStart + prevNl + 1
        : windowStart === lo
          ? lo
          : await findLineStartBackward(transcript, windowStart, lo);

    let scanOffset = lineStart;
    let resolved = false;

    if (
      lineStart >= windowStart &&
      lineStart < windowStart + windowBuf.length
    ) {
      let relCursor = lineStart - windowStart;
      while (relCursor < windowBuf.length) {
        const nl = windowBuf.indexOf(0x0a, relCursor);
        if (nl === -1) {
          break;
        }
        const line = decodeLine(windowBuf, relCursor, nl);
        const kind = classifyBoundaryLine(line);
        if (kind === "forked") {
          lastForkedTimestamp = extractForkBoundaryTimestamp(line);
          lo = windowStart + nl + 1;
          resolved = true;
          break;
        }
        if (kind === "unforked") {
          hi = lineStart;
          resolved = true;
          break;
        }
        relCursor = nl + 1;
      }
      if (!resolved) {
        scanOffset = windowStart + relCursor;
      }
    }

    while (!resolved && scanOffset < hi) {
      const { line, lineEnd } = await readLineAtExactStart(
        transcript,
        scanOffset,
        hi,
      );
      const kind = classifyBoundaryLine(line);
      if (kind === "forked") {
        lastForkedTimestamp = extractForkBoundaryTimestamp(line);
        lo = lineEnd;
        resolved = true;
        break;
      }
      if (kind === "unforked") {
        hi = lineStart;
        resolved = true;
        break;
      }
      scanOffset = lineEnd;
    }

    if (!resolved) {
      hi = lineStart;
    }
  }

  return scanCompleteLinesInRange(transcript, lo, hi, lastForkedTimestamp);
}

async function listProjectDirectories(
  projectsDirectory: string,
): Promise<string[]> {
  try {
    return (await readdir(projectsDirectory, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(projectsDirectory, entry.name));
  } catch {
    return [];
  }
}

function parseTranscriptLine(line: string): unknown {
  if (line.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

if (!isMainThread) {
  const task = parseForkWorkerTask(workerData);
  if (task !== null) {
    void forkInThisThread({
      configDirectory: task.configDirectory,
      sourceSessionId: task.sourceSessionId,
      upToMessageId: task.upToMessageId,
      cwd: task.cwd,
    }).then((result) => {
      parentPort?.postMessage(result);
    });
  }
}
