import {
  forkSession,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  claudeConfigDirectory,
  forkClaudeSession,
  readClaudeForkBoundary,
} from "./session-fork.js";

const execFileAsync = promisify(execFile);
const legacyForkBoundarySchema = z.looseObject({
  timestamp: z.iso.datetime(),
});

function referenceReadForkBoundary(content: string): string | null {
  let lastForkedLine: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    if (rawLine.includes('"forkedFrom":')) {
      lastForkedLine = rawLine;
    } else if (rawLine.includes('"uuid":')) {
      break;
    }
  }
  if (lastForkedLine === null || lastForkedLine.trim().length === 0) {
    return null;
  }
  try {
    const parsed = legacyForkBoundarySchema.safeParse(
      JSON.parse(lastForkedLine),
    );
    return parsed.success ? parsed.data.timestamp : null;
  } catch {
    return null;
  }
}

function normalizeForkedTranscript(
  rawJsonl: string,
  forkedSessionId: string,
): Record<string, unknown>[] {
  const entries = rawJsonl
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const uuidAliases = new Map<string, string>();
  let nextAlias = 0;
  const aliasFor = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    if (value === forkedSessionId) return "<FORKED_SESSION_ID>";
    const existing = uuidAliases.get(value);
    if (existing !== undefined) return existing;
    const alias = `<UUID_${nextAlias++}>`;
    uuidAliases.set(value, alias);
    return alias;
  };
  for (const entry of entries) {
    if (typeof entry.uuid === "string") {
      aliasFor(entry.uuid);
    }
  }
  let lastForkedIndex = -1;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if ("forkedFrom" in entries[i]!) {
      lastForkedIndex = i;
      break;
    }
  }
  const replaceDeep = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") {
      if (value === forkedSessionId) return "<FORKED_SESSION_ID>";
      if (uuidAliases.has(value)) return uuidAliases.get(value);
      if (key === "ts") return "<TS>";
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => replaceDeep(item));
    }
    if (typeof value === "object" && value !== null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = replaceDeep(v, k);
      }
      return out;
    }
    return value;
  };
  return entries.map((entry, index) => {
    const normalized = replaceDeep(entry) as Record<string, unknown>;
    if (
      index === lastForkedIndex ||
      normalized.type === "custom-title" ||
      normalized.type === "content-replacement"
    ) {
      if ("timestamp" in normalized) {
        normalized.timestamp = "<FORK_TIMESTAMP>";
      }
    }
    return normalized;
  });
}

async function legacySdkFork(
  sourceEntries: SessionStoreEntry[],
  sourceSessionId: string,
  upToMessageId?: string,
): Promise<{ sessionId: string; rawJsonl: string }> {
  let appended: SessionStoreEntry[] = [];
  const result = await forkSession(sourceSessionId, {
    ...(upToMessageId !== undefined ? { upToMessageId } : {}),
    sessionStore: {
      async load(key) {
        return key.subpath === undefined ? sourceEntries : null;
      },
      async append(_key, entries) {
        appended = entries;
      },
    },
  });
  return {
    sessionId: result.sessionId,
    rawJsonl: appended.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
  };
}

describe("forkClaudeSession", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createConfigDirectory(slug = "-tmp-worktree"): {
    configDirectory: string;
    transcriptDir: string;
  } {
    const configDirectory = mkdtempSync(join(tmpdir(), "bb-claude-fork-"));
    tempDirs.push(configDirectory);
    const transcriptDir = join(configDirectory, "projects", slug);
    mkdirSync(transcriptDir, { recursive: true });
    return { configDirectory, transcriptDir };
  }

  it("rejects with the SDK's error when the source session does not exist", async () => {
    const { configDirectory } = createConfigDirectory();
    const sourceSessionId = randomUUID();

    await expect(
      forkClaudeSession({
        configDirectory,
        sourceSessionId,
        upToMessageId: undefined,
      }),
    ).rejects.toThrow(`Session ${sourceSessionId} not found`);
  });

  it("streams a 128 MB transcript within a 32 MB heap limit without running out of memory", async () => {
    const { configDirectory, transcriptDir } = createConfigDirectory();
    const sourceSessionId = randomUUID();
    const toolOutput = "x".repeat(64 * 1024);
    const descriptor = openSync(
      join(transcriptDir, `${sourceSessionId}.jsonl`),
      "w",
    );
    let parentUuid: string | null = null;
    for (let bytes = 0; bytes < 128 * 1024 * 1024;) {
      const uuid = randomUUID();
      const line = `${JSON.stringify({
        type: "user",
        uuid,
        parentUuid,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:00.000Z",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: uuid, content: toolOutput },
          ],
        },
      })}\n`;
      writeSync(descriptor, line);
      bytes += line.length;
      parentUuid = uuid;
    }
    closeSync(descriptor);
    const sessionForkModule = new URL("./session-fork.ts", import.meta.url);

    const callerScript = join(configDirectory, "fork-caller.mjs");
    writeFileSync(
      callerScript,
      `import { forkClaudeSession } from ${JSON.stringify(sessionForkModule.href)};
const result = await forkClaudeSession(${JSON.stringify({ configDirectory, sourceSessionId, cwd: "/tmp/worktree" })});
console.log("forked:" + Boolean(result.sessionId) + ":" + Boolean(result.forkBoundary));
`,
    );

    const { stdout } = await execFileAsync(process.execPath, [
      "--max-old-space-size=32",
      "--no-warnings",
      callerScript,
    ]);

    expect(stdout).toBe("forked:true:true\n");
  }, 30_000);

  it("fails a fork that runs out of memory without stopping the calling thread", async () => {
    const { configDirectory, transcriptDir } = createConfigDirectory();
    const sourceSessionId = randomUUID();
    const descriptor = openSync(
      join(transcriptDir, `${sourceSessionId}.jsonl`),
      "w",
    );
    const uuid = randomUUID();
    writeSync(
      descriptor,
      `${JSON.stringify({
        type: "user",
        uuid,
        parentUuid: null,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:00.000Z",
        message: { role: "user", content: "hello" },
      })}\n`,
    );
    const chunk = "y".repeat(64 * 1024);
    for (let i = 0; i < 1_024; i += 1) {
      writeSync(
        descriptor,
        `${JSON.stringify({
          type: "content-replacement",
          sessionId: sourceSessionId,
          replacements: [{ toolUseId: `tu_${i}`, summary: chunk }],
        })}\n`,
      );
    }
    closeSync(descriptor);
    const sessionForkModule = new URL("./session-fork.ts", import.meta.url);

    const callerScript = join(configDirectory, "fork-oom-caller.mjs");
    writeFileSync(
      callerScript,
      `import { forkClaudeSession } from ${JSON.stringify(sessionForkModule.href)};
const callerState = Array.from({ length: 1000 }, (_, index) => index);
try {
  await forkClaudeSession(${JSON.stringify({ configDirectory, sourceSessionId, cwd: "/tmp/worktree" })});
  console.log("forked");
} catch (error) {
  console.log(error.message);
}
console.log("caller still running with " + callerState.length + " entries");
`,
    );

    const { stdout } = await execFileAsync(process.execPath, [
      "--max-old-space-size=32",
      "--no-warnings",
      callerScript,
    ]);

    expect(stdout).toBe(
      `Claude session ${sourceSessionId} is too large to fork: forking it ran out of memory\ncaller still running with 1000 entries\n`,
    );
  }, 30_000);

  it("matches legacy SDK forkSession output line-for-line for complex single-pass transcripts", async () => {
    const { configDirectory, transcriptDir } = createConfigDirectory();
    const sourceSessionId = randomUUID();
    const u1 = randomUUID();
    const p1 = randomUUID();
    const a1 = randomUUID();
    const side1 = randomUUID();
    const s1 = randomUUID();
    const u2 = randomUUID();
    const a2 = randomUUID();

    const entries: SessionStoreEntry[] = [
      {
        type: "api-request-route",
        provider: "anthropic",
        credential: "login",
        sessionId: sourceSessionId,
      },
      {
        type: "user",
        uuid: u1,
        parentUuid: null,
        sessionId: sourceSessionId,
        cwd: "/tmp/worktree",
        isSidechain: false,
        teamName: "team-a",
        slug: "slug-a",
        timestamp: "2026-10-26T00:00:00.000Z",
        message: { role: "user", content: "Hello 世界 🚀\nsecond line" },
      },
      {
        type: "progress",
        uuid: p1,
        parentUuid: u1,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:01.000Z",
        data: { kind: "hook" },
      },
      {
        type: "assistant",
        uuid: a1,
        parentUuid: p1,
        sessionId: sourceSessionId,
        isSidechain: false,
        agentName: "worker",
        timestamp: "2026-10-26T00:00:02.000Z",
        message: {
          id: "msg_1",
          role: "assistant",
          content: [{ type: "text", text: "Response 1" }],
        },
      },
      {
        type: "user",
        uuid: side1,
        parentUuid: a1,
        sessionId: sourceSessionId,
        isSidechain: true,
        timestamp: "2026-10-26T00:00:03.000Z",
        message: { role: "user", content: "sidechain prompt" },
      },
      {
        type: "system",
        subtype: "model_refusal_fallback",
        uuid: s1,
        parentUuid: a1,
        logicalParentUuid: u1,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:04.000Z",
        content: "fallback",
      },
      {
        type: "user",
        uuid: u2,
        parentUuid: s1,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:05.000Z",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "tu_1", content: "output" },
          ],
        },
      },
      {
        type: "assistant",
        uuid: a2,
        parentUuid: u2,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:06.000Z",
        message: {
          id: "msg_2",
          role: "assistant",
          content: [{ type: "text", text: "Final answer" }],
        },
      },
      {
        type: "content-replacement",
        sessionId: sourceSessionId,
        replacements: [{ toolUseId: "tu_1", summary: "trimmed" }],
      },
      {
        type: "atis-latch",
        sessionId: sourceSessionId,
        atis: "v1-latch",
      },
      {
        type: "tools-used",
        sessionId: sourceSessionId,
        tools: ["Bash", "Read"],
      },
      {
        type: "relocated",
        sessionId: sourceSessionId,
        relocatedCwd: "/tmp/relocated",
      },
      {
        type: "custom-title",
        sessionId: sourceSessionId,
        customTitle: "My Thread",
      },
    ];

    writeFileSync(
      join(transcriptDir, `${sourceSessionId}.jsonl`),
      `${entries.map((entry) => JSON.stringify(entry)).join("\r\n")}\r\nnot-json\r\n\r\n`,
    );

    const streamed = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: undefined,
      cwd: "/tmp/worktree",
    });
    const legacy = await legacySdkFork(entries, sourceSessionId);

    const streamedRaw = readFileSync(
      join(transcriptDir, `${streamed.sessionId}.jsonl`),
      "utf8",
    );
    expect(normalizeForkedTranscript(streamedRaw, streamed.sessionId)).toEqual(
      normalizeForkedTranscript(legacy.rawJsonl, legacy.sessionId),
    );
    expect(streamed.forkBoundary).toBe(
      await readClaudeForkBoundary(
        configDirectory,
        streamed.sessionId,
        "/tmp/worktree",
      ),
    );
  });

  it("matches legacy SDK forkSession output for upToMessageId truncation and fallback features", async () => {
    const { configDirectory, transcriptDir } = createConfigDirectory();
    const sourceSessionId = randomUUID();
    const u1 = randomUUID();
    const a1 = randomUUID();
    const att1 = randomUUID();
    const u2 = randomUUID();
    const a2 = randomUUID();

    const entries: SessionStoreEntry[] = [
      {
        type: "user",
        uuid: u1,
        parentUuid: null,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:00.000Z",
        message: { role: "user", content: "First prompt" },
      },
      {
        type: "assistant",
        uuid: a1,
        parentUuid: u1,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:01.000Z",
        message: {
          id: "msg_a1",
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "tool_1",
              name: "Bash",
              input: { command: "echo hi" },
            },
          ],
        },
      },
      {
        type: "attachment",
        uuid: att1,
        parentUuid: a1,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:02.000Z",
        attachment: {
          type: "attachment_answer",
          rowUuid: u1,
          answer: "accepted",
        },
      },
      {
        type: "user",
        uuid: u2,
        parentUuid: att1,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:03.000Z",
        toolUseResult: { stdout: "z".repeat(8192), stderr: "" },
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool_1",
              content: "z".repeat(8192),
            },
          ],
        },
      },
      {
        type: "assistant",
        uuid: a2,
        parentUuid: u2,
        sessionId: sourceSessionId,
        timestamp: "2026-10-26T00:00:04.000Z",
        message: {
          id: "msg_a2",
          role: "assistant",
          content: [{ type: "text", text: "Should be dropped after cutoff" }],
        },
      },
    ];

    writeFileSync(
      join(transcriptDir, `${sourceSessionId}.jsonl`),
      `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );

    const streamedTruncated = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: u2,
      cwd: "/tmp/worktree",
    });
    const legacyTruncated = await legacySdkFork(entries, sourceSessionId, u2);
    const truncatedRaw = readFileSync(
      join(transcriptDir, `${streamedTruncated.sessionId}.jsonl`),
      "utf8",
    );
    expect(
      normalizeForkedTranscript(truncatedRaw, streamedTruncated.sessionId),
    ).toEqual(
      normalizeForkedTranscript(
        legacyTruncated.rawJsonl,
        legacyTruncated.sessionId,
      ),
    );
    expect(truncatedRaw).toContain("z".repeat(8192));
    expect(truncatedRaw).not.toContain("Should be dropped after cutoff");
    expect(streamedTruncated.forkBoundary).toBe(
      await readClaudeForkBoundary(
        configDirectory,
        streamedTruncated.sessionId,
        "/tmp/worktree",
      ),
    );

    const streamedFullFallback = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: undefined,
      cwd: "/tmp/worktree",
    });
    const legacyFull = await legacySdkFork(entries, sourceSessionId);
    const fullRaw = readFileSync(
      join(transcriptDir, `${streamedFullFallback.sessionId}.jsonl`),
      "utf8",
    );
    expect(
      normalizeForkedTranscript(fullRaw, streamedFullFallback.sessionId),
    ).toEqual(
      normalizeForkedTranscript(legacyFull.rawJsonl, legacyFull.sessionId),
    );
  });
});

describe("readClaudeForkBoundary", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function writeTranscript(args: {
    sessionId: string;
    texts: string[];
    timestamps: string[];
    slug?: string;
  }): { configDirectory: string; transcriptDir: string } {
    const configDirectory = mkdtempSync(join(tmpdir(), "bb-claude-fork-"));
    tempDirs.push(configDirectory);
    const transcriptDir = join(
      configDirectory,
      "projects",
      args.slug ?? "-tmp-worktree",
    );
    mkdirSync(transcriptDir, { recursive: true });
    const uuids = args.texts.map(() => randomUUID());
    writeFileSync(
      join(transcriptDir, `${args.sessionId}.jsonl`),
      args.texts
        .map((text, index) =>
          JSON.stringify({
            type: index % 2 === 0 ? "user" : "assistant",
            uuid: uuids[index],
            parentUuid: index === 0 ? null : uuids[index - 1],
            sessionId: args.sessionId,
            cwd: "/tmp/worktree",
            isSidechain: false,
            timestamp: args.timestamps[index],
            message: {
              role: index % 2 === 0 ? "user" : "assistant",
              content: text,
            },
          }),
        )
        .join("\n") + "\n",
    );
    return { configDirectory, transcriptDir };
  }

  it("returns null for a session that did not start as a fork", async () => {
    const sessionId = randomUUID();
    const { configDirectory } = writeTranscript({
      sessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });

    await expect(
      readClaudeForkBoundary(configDirectory, sessionId),
    ).resolves.toBeNull();
    await expect(
      readClaudeForkBoundary(configDirectory, randomUUID()),
    ).resolves.toBeNull();
  });

  it("returns the fork time of a forked session, not the time of its own later messages", async () => {
    const sourceSessionId = randomUUID();
    const { configDirectory, transcriptDir } = writeTranscript({
      sessionId: sourceSessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });
    const before = new Date().toISOString();
    const forked = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: undefined,
    });
    const after = new Date().toISOString();
    const forkedTranscript = join(transcriptDir, `${forked.sessionId}.jsonl`);
    writeFileSync(
      forkedTranscript,
      `${readFileSync(forkedTranscript, "utf8")}${JSON.stringify({
        type: "user",
        uuid: randomUUID(),
        sessionId: forked.sessionId,
        timestamp: "2099-01-01T00:00:00.000Z",
        message: { role: "user", content: "side chat question" },
      })}\n`,
    );

    const boundary = await readClaudeForkBoundary(
      configDirectory,
      forked.sessionId,
    );

    expect(forked.forkBoundary).toBe(boundary);
    expect(boundary).not.toBeNull();
    expect(boundary! >= before && boundary! <= after).toBe(true);
    await expect(
      readClaudeForkBoundary(configDirectory, sourceSessionId),
    ).resolves.toBeNull();
  });

  it("finds a session among many project folders, skipping empty copies of it, and forks it beside the source", async () => {
    const sourceSessionId = randomUUID();
    const { configDirectory, transcriptDir } = writeTranscript({
      sessionId: sourceSessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });
    for (let index = 0; index < 60; index += 1) {
      const projectDirectory = join(
        configDirectory,
        "projects",
        `-tmp-project-${String(index).padStart(2, "0")}`,
      );
      mkdirSync(projectDirectory);
      writeFileSync(join(projectDirectory, `${sourceSessionId}.jsonl`), "");
    }

    const forked = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: undefined,
    });

    expect(
      readdirSync(join(configDirectory, "projects")).filter((name) =>
        readdirSync(join(configDirectory, "projects", name)).includes(
          `${forked.sessionId}.jsonl`,
        ),
      ),
    ).toEqual([basename(transcriptDir)]);
    await expect(
      readClaudeForkBoundary(configDirectory, forked.sessionId),
    ).resolves.toBe(forked.forkBoundary);
  });

  it("probes the cwd-slug directory directly and falls back when the transcript lives in another directory", async () => {
    const sourceSessionId = randomUUID();
    const { configDirectory } = writeTranscript({
      sessionId: sourceSessionId,
      texts: ["hello", "world"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
      slug: "-home-user-my-repo",
    });
    for (let index = 0; index < 130; index += 1) {
      mkdirSync(
        join(
          configDirectory,
          "projects",
          `-tmp-noise-${String(index).padStart(3, "0")}`,
        ),
      );
    }

    const forked = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: undefined,
      cwd: "/home/user/my.repo",
    });
    expect(
      await readClaudeForkBoundary(
        configDirectory,
        forked.sessionId,
        "/home/user/my.repo",
      ),
    ).toBe(forked.forkBoundary);

    expect(
      await readClaudeForkBoundary(
        configDirectory,
        forked.sessionId,
        "/some/other/cwd",
      ),
    ).toBe(forked.forkBoundary);
  });

  it.each([
    {
      name: "large non-forked transcript with neutral headers",
      forkedCount: 0,
      unforkedCount: 250,
      payloadSize: 2048,
      neutralBetween: 0,
    },
    {
      name: "large forked transcript with boundary in the first 64 KB",
      forkedCount: 5,
      unforkedCount: 250,
      payloadSize: 2048,
      neutralBetween: 2,
    },
    {
      name: "large forked transcript with boundary in the middle",
      forkedCount: 150,
      unforkedCount: 150,
      payloadSize: 2048,
      neutralBetween: 5,
    },
    {
      name: "large forked transcript with boundary at the very end",
      forkedCount: 300,
      unforkedCount: 1,
      payloadSize: 2048,
      neutralBetween: 0,
    },
    {
      name: "large forked transcript with zero unforked lines",
      forkedCount: 200,
      unforkedCount: 0,
      payloadSize: 2048,
      neutralBetween: 3,
    },
    {
      name: "large forked transcript with oversized 150 KB lines spanning probe windows",
      forkedCount: 6,
      unforkedCount: 4,
      payloadSize: 150_000,
      neutralBetween: 2,
    },
  ])(
    "binary-search boundary matches linear reference scan for $name",
    async ({ forkedCount, unforkedCount, payloadSize, neutralBetween }) => {
      const configDirectory = mkdtempSync(join(tmpdir(), "bb-claude-bsearch-"));
      tempDirs.push(configDirectory);
      const transcriptDir = join(configDirectory, "projects", "-tmp-worktree");
      mkdirSync(transcriptDir, { recursive: true });
      const sessionId = randomUUID();
      const sourceSessionId = randomUUID();
      const payload = "αβγ🚀".repeat(Math.ceil(payloadSize / 10));
      const lines: string[] = [
        JSON.stringify({
          type: "api-request-route",
          provider: "unrecorded",
          credential: "unrecorded",
          sessionId,
        }),
      ];
      for (let i = 0; i < forkedCount; i += 1) {
        const seconds = String(i % 60).padStart(2, "0");
        const minutes = String(Math.floor(i / 60) % 60).padStart(2, "0");
        lines.push(
          JSON.stringify({
            type: i % 2 === 0 ? "user" : "assistant",
            uuid: randomUUID(),
            sessionId,
            timestamp: `2026-10-26T00:${minutes}:${seconds}.000Z`,
            forkedFrom: {
              sessionId: sourceSessionId,
              messageUuid: randomUUID(),
            },
            message: { role: "user", content: payload },
          }),
        );
      }
      for (let i = 0; i < neutralBetween; i += 1) {
        lines.push(
          JSON.stringify({
            type: "tools-used",
            sessionId,
            tools: ["Bash", payload.slice(0, 256)],
          }),
        );
      }
      for (let i = 0; i < unforkedCount; i += 1) {
        lines.push(
          JSON.stringify({
            type: i % 2 === 0 ? "user" : "assistant",
            uuid: randomUUID(),
            sessionId,
            timestamp: "2099-01-01T00:00:00.000Z",
            message: { role: "user", content: payload },
          }),
        );
      }
      const content = `${lines.join("\n")}\n`;
      writeFileSync(join(transcriptDir, `${sessionId}.jsonl`), content);

      const expected = referenceReadForkBoundary(content);
      const actual = await readClaudeForkBoundary(
        configDirectory,
        sessionId,
        "/tmp/worktree",
      );
      expect(actual).toBe(expected);
    },
  );
});

describe("claudeConfigDirectory", () => {
  const cwd = resolve("/workspace");

  it("resolves a relative CLAUDE_CONFIG_DIR against the session's cwd", () => {
    expect(claudeConfigDirectory({ CLAUDE_CONFIG_DIR: "profile" }, cwd)).toBe(
      join(cwd, "profile"),
    );
  });

  it("uses ~/.claude when CLAUDE_CONFIG_DIR is unset or empty", () => {
    expect(claudeConfigDirectory({}, cwd)).toBe(join(homedir(), ".claude"));
    expect(claudeConfigDirectory({ CLAUDE_CONFIG_DIR: "" }, cwd)).toBe(
      join(homedir(), ".claude"),
    );
  });
});
