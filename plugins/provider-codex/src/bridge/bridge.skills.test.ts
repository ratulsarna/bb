import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { experimental_killAllChildrenForTests, handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

it("resolves selected skills for both turn start and steering through the app-server catalog", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "bb-codex-skill-input-"));
  const log = join(cwd, "requests.jsonl");
  const script = join(cwd, "script.json");
  const skillPath = join(cwd, ".agents", "skills", "teach", "SKILL.md");
  writeFileSync(
    script,
    JSON.stringify({
      requestLogPath: log,
      skillsList: {
        data: [
          { cwd, skills: [{ name: "teach", path: skillPath, enabled: true }] },
        ],
      },
    }),
  );
  stubFakeCodexAppServer(script);
  const harness = createBridgeJsonRpcTestHarness(handleLine);
  const threadId = "thr_skill_input_1";
  try {
    harness.sendRequest(1, "thread/start", {
      threadId,
      cwd,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    const started = await harness.waitForResponse(1);
    expect(started.error).toBeUndefined();
    const { providerThreadId } = z
      .object({ providerThreadId: z.string() })
      .parse(started.result);
    const selection = {
      type: "text",
      text: "/teach",
      mentions: [
        {
          start: 0,
          end: 6,
          resource: {
            kind: "command",
            trigger: "/",
            source: "skill",
            origin: "project",
            name: "teach",
            label: "teach",
            argumentHint: null,
          },
        },
      ],
    };
    harness.sendRequest(2, "turn/start", {
      threadId,
      providerThreadId,
      clientRequestId: "creq_2345678923",
      input: [
        { type: "text", text: "/wait-for-interrupt", mentions: [] },
        selection,
      ],
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(2)).error).toBeUndefined();
    harness.sendRequest(3, "turn/steer", {
      threadId,
      providerThreadId,
      expectedTurnId: "turn-fx-1",
      clientRequestId: "creq_2345678924",
      input: [selection],
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(3)).error).toBeUndefined();
    const requests = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) =>
        z
          .object({
            method: z.string(),
            params: z.record(z.string(), z.unknown()),
          })
          .parse(JSON.parse(line)),
      );
    expect(
      requests
        .filter((request) => request.method === "skills/list")
        .map((request) => request.params),
    ).toEqual([{ cwds: [cwd], forceReload: false }]);
    for (const method of ["turn/start", "turn/steer"]) {
      expect(
        requests.find((request) => request.method === method)?.params.input,
      ).toEqual(
        expect.arrayContaining([
          { type: "skill", name: "teach", path: skillPath },
        ]),
      );
    }
  } finally {
    harness.sendRequest(4, "thread/stop", {
      threadId,
      providerThreadId: "skills-cleanup",
      intent: "release",
      activeTurnId: null,
    });
    await harness.waitForResponse(4).catch(() => undefined);
    experimental_killAllChildrenForTests();
    harness.restore();
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("applies a repeated skills/configure to an open session's app-server without relaunching it", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "bb-codex-skill-reconfigure-"));
  const requestLogPath = join(cwd, "requests.jsonl");
  const launchLogPath = join(cwd, "launches.jsonl");
  const script = join(cwd, "script.json");
  writeFileSync(script, JSON.stringify({ requestLogPath, launchLogPath }));
  stubFakeCodexAppServer(script);
  const harness = createBridgeJsonRpcTestHarness(handleLine);
  const threadId = "thr_skill_reconfigure_1";
  const firstRoot = join(cwd, "catalog-1", "skills");
  const secondRoot = join(cwd, "catalog-2", "skills");
  const roots = (rootPath: string) => [
    { id: "global-skills", path: rootPath, skills: [] },
  ];
  try {
    harness.sendRequest(1, "initialize", {
      protocolVersion: 1,
      client: { name: "test", version: "0" },
    });
    expect((await harness.waitForResponse(1)).result).toMatchObject({
      capabilities: { skills: { configure: true, reconfigure: true } },
    });
    harness.sendRequest(2, "skills/configure", { roots: roots(firstRoot) });
    expect((await harness.waitForResponse(2)).error).toBeUndefined();
    harness.sendRequest(3, "thread/start", {
      threadId,
      cwd,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(3)).error).toBeUndefined();

    harness.sendRequest(4, "skills/configure", { roots: roots(secondRoot) });
    expect((await harness.waitForResponse(4)).error).toBeUndefined();

    const requests = readFileSync(requestLogPath, "utf8")
      .trim()
      .split("\n")
      .map((line) =>
        z
          .object({ method: z.string(), params: z.unknown() })
          .parse(JSON.parse(line)),
      );
    expect(
      requests
        .filter((request) => request.method === "skills/extraRoots/set")
        .map((request) => request.params),
    ).toEqual([{ extraRoots: [firstRoot] }, { extraRoots: [secondRoot] }]);
    expect(readFileSync(launchLogPath, "utf8").trim().split("\n")).toHaveLength(
      1,
    );
  } finally {
    harness.sendRequest(5, "thread/stop", {
      threadId,
      providerThreadId: "skills-cleanup",
      intent: "release",
      activeTurnId: null,
    });
    await harness.waitForResponse(5).catch(() => undefined);
    experimental_killAllChildrenForTests();
    harness.restore();
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("invalidates cached session skills on miss, skills/configure, and skills/changed", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "bb-codex-skill-cache-inv-"));
  const log = join(cwd, "requests.jsonl");
  const script = join(cwd, "script.json");
  const teachV1 = join(cwd, ".agents", "skills", "teach-v1", "SKILL.md");
  const teachV2 = join(cwd, ".agents", "skills", "teach-v2", "SKILL.md");
  const teachV3 = join(cwd, ".agents", "skills", "teach-v3", "SKILL.md");
  const reviewPath = join(cwd, ".agents", "skills", "review", "SKILL.md");
  const writeScript = (
    skills: { name: string; path: string; enabled: boolean }[],
  ) => {
    writeFileSync(
      script,
      JSON.stringify({
        requestLogPath: log,
        skillsList: { data: [{ cwd, skills }] },
        turns: [
          [
            {
              method: "turn/started",
              params: { turn: { id: "turn-1", status: "inProgress" } },
            },
            {
              method: "turn/completed",
              params: { turn: { id: "turn-1", status: "completed" } },
            },
          ],
          [
            {
              method: "turn/started",
              params: { turn: { id: "turn-2", status: "inProgress" } },
            },
            {
              method: "turn/completed",
              params: { turn: { id: "turn-2", status: "completed" } },
            },
          ],
          [
            {
              method: "turn/started",
              params: { turn: { id: "turn-3", status: "inProgress" } },
            },
            { method: "skills/changed", params: {} },
            {
              method: "turn/completed",
              params: { turn: { id: "turn-3", status: "completed" } },
            },
          ],
          [
            {
              method: "turn/started",
              params: { turn: { id: "turn-4", status: "inProgress" } },
            },
            {
              method: "turn/completed",
              params: { turn: { id: "turn-4", status: "completed" } },
            },
          ],
        ],
      }),
    );
  };
  writeScript([{ name: "teach", path: teachV1, enabled: true }]);
  stubFakeCodexAppServer(script);
  const harness = createBridgeJsonRpcTestHarness(handleLine);
  const threadId = "thr_skill_cache_inv_1";
  const skillChunk = (name: string) => ({
    type: "text" as const,
    text: `/${name}`,
    mentions: [
      {
        start: 0,
        end: name.length + 1,
        resource: {
          kind: "command" as const,
          trigger: "/" as const,
          source: "skill" as const,
          origin: "project" as const,
          name,
          label: name,
          argumentHint: null,
        },
      },
    ],
  });
  try {
    harness.sendRequest(1, "thread/start", {
      threadId,
      cwd,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    const started = await harness.waitForResponse(1);
    expect(started.error).toBeUndefined();
    const { providerThreadId } = z
      .object({ providerThreadId: z.string() })
      .parse(started.result);

    harness.sendRequest(2, "turn/start", {
      threadId,
      providerThreadId,
      clientRequestId: "creq_234567893a",
      input: [skillChunk("teach")],
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(2)).error).toBeUndefined();

    writeScript([
      { name: "teach", path: teachV1, enabled: true },
      { name: "review", path: reviewPath, enabled: true },
    ]);
    harness.sendRequest(3, "turn/start", {
      threadId,
      providerThreadId,
      clientRequestId: "creq_234567893b",
      input: [skillChunk("review")],
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(3)).error).toBeUndefined();

    writeScript([{ name: "teach", path: teachV2, enabled: true }]);
    harness.sendRequest(4, "skills/configure", {
      roots: [{ id: "global-skills", path: join(cwd, "extra"), skills: [] }],
    });
    expect((await harness.waitForResponse(4)).error).toBeUndefined();

    harness.sendRequest(5, "turn/start", {
      threadId,
      providerThreadId,
      clientRequestId: "creq_234567893c",
      input: [skillChunk("teach")],
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(5)).error).toBeUndefined();

    await vi.waitFor(() => {
      expect(
        harness.messages.some(
          (message) =>
            message.method === "thread/delta" &&
            JSON.stringify(message.params).includes("turn-3"),
        ),
      ).toBe(true);
    });

    writeScript([{ name: "teach", path: teachV3, enabled: true }]);
    harness.sendRequest(6, "turn/start", {
      threadId,
      providerThreadId,
      clientRequestId: "creq_234567893d",
      input: [skillChunk("teach")],
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(6)).error).toBeUndefined();

    const requests = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) =>
        z
          .object({
            method: z.string(),
            params: z.record(z.string(), z.unknown()),
          })
          .parse(JSON.parse(line)),
      );
    expect(
      requests
        .filter((request) => request.method === "skills/list")
        .map((request) => request.params),
    ).toEqual([
      { cwds: [cwd], forceReload: false },
      { cwds: [cwd], forceReload: true },
      { cwds: [cwd], forceReload: true },
      { cwds: [cwd], forceReload: true },
    ]);
    const turnInputs = requests
      .filter((request) => request.method === "turn/start")
      .map((request) => request.params.input);
    expect(turnInputs[0]).toEqual(
      expect.arrayContaining([{ type: "skill", name: "teach", path: teachV1 }]),
    );
    expect(turnInputs[1]).toEqual(
      expect.arrayContaining([
        { type: "skill", name: "review", path: reviewPath },
      ]),
    );
    expect(turnInputs[2]).toEqual(
      expect.arrayContaining([{ type: "skill", name: "teach", path: teachV2 }]),
    );
    expect(turnInputs[3]).toEqual(
      expect.arrayContaining([{ type: "skill", name: "teach", path: teachV3 }]),
    );
  } finally {
    harness.sendRequest(7, "thread/stop", {
      threadId,
      providerThreadId: "skills-cleanup",
      intent: "release",
      activeTurnId: null,
    });
    await harness.waitForResponse(7).catch(() => undefined);
    experimental_killAllChildrenForTests();
    harness.restore();
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
});
