import { randomBytes } from "node:crypto";
import { ProtocolErrorCode } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
} from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { NeedsSignInError } from "../oauth/errors.js";
import { createSecretBox } from "../secrets.js";
import { createGateway } from "./gateway.js";
import type { View } from "./gateway.js";
import { NO_INPUT, Upstream } from "./upstream.js";
import {
  ANONYMOUS,
  createTestRig,
  firstText,
  modernRequest,
} from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const VIEWS: { label: string; view: View; tool: (name: string) => string }[] = [
  {
    label: "aggregate",
    view: { kind: "aggregate" },
    tool: (name) => `fake__${name}`,
  },
  {
    label: "one connection",
    view: { kind: "connection", slug: "fake" },
    tool: (name) => name,
  },
];
const answerWith =
  (...colors: string[]) =>
  (_params: ElicitRequest["params"]): ElicitResult => ({
    action: "accept",
    content: { color: colors.shift() ?? "none" },
  });

describe.each(
  ERAS.flatMap((client) =>
    ERAS.flatMap((server) =>
      VIEWS.map((view) => ({ client, server, ...view })),
    ),
  ),
)(
  "$client client, $server server, $label",
  ({ client: clientEra, server, view, tool }) => {
    it("lists and calls tools", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({ era: clientEra, view });
      const { tools } = await client.listTools();
      expect(tools.map((entry) => entry.name)).toContain(tool("echo"));
      const result = await client.callTool({
        name: tool("echo"),
        arguments: { text: "hi" },
      });
      expect(firstText(result)).toBe(`echo(${server}): hi`);
    });

    it("carries a server's question to the client and the answer back", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({
        era: clientEra,
        view,
        answer: answerWith("teal"),
      });
      const result = await client.callTool({
        name: tool("ask_color"),
        arguments: {},
      });
      expect(firstText(result)).toBe(`colour(${server}): teal`);
    });

    it("carries two questions asked one after the other", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({
        era: clientEra,
        view,
        answer: answerWith("teal", "amber"),
      });
      const result = await client.callTool({
        name: tool("ask_twice"),
        arguments: {},
      });
      expect(firstText(result)).toBe(`colours(${server}): teal, amber`);
    });

    it("relays progress and passes a cancellation on to the server", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({ era: clientEra, view });
      const seen: number[] = [];
      const done = await client.callTool(
        { name: tool("slow_count"), arguments: { steps: 3, delayMs: 5 } },
        { onprogress: (progress) => seen.push(progress.progress) },
      );
      expect(firstText(done)).toBe("counted to 3");
      expect(seen).toEqual([1, 2, 3]);

      const abort = new AbortController();
      const cancelled = client.callTool(
        { name: tool("slow_count"), arguments: { steps: 50, delayMs: 20 } },
        { signal: abort.signal },
      );
      setTimeout(() => abort.abort(), 50);
      await expect(cancelled).rejects.toThrow();
      await expect
        .poll(() => rig?.servers.fake?.cancelled)
        .toEqual(["slow_count"]);
    });
  },
);

describe("the aggregate view", () => {
  it("names each tool after its connection and leaves out a server that is down", async () => {
    rig = createTestRig({
      servers: { alpha: "modern", beta: "legacy", gamma: "modern" },
      headers: { gamma: {} },
      requireHeader: { gamma: { name: "x-key", value: "secret" } },
    });
    const client = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
    });
    const names = (await client.listTools()).tools.map((entry) => entry.name);
    expect(names).toContain("alpha__echo");
    expect(names).toContain("beta__echo");
    expect(names.some((name) => name.startsWith("gamma__"))).toBe(false);
    expect(
      (await rig.gateway.listTools(null)).failed.map((entry) => entry.slug),
    ).toEqual(["gamma"]);

    const alpha = await client.callTool({
      name: "alpha__echo",
      arguments: { text: "a" },
    });
    const beta = await client.callTool({
      name: "beta__echo",
      arguments: { text: "b" },
    });
    expect([firstText(alpha), firstText(beta)]).toEqual([
      "echo(modern): a",
      "echo(legacy): b",
    ]);
  });

  it("sends a connection's stored headers and builds the parameter headers itself", async () => {
    rig = createTestRig({
      servers: { fake: "modern" },
      headers: { fake: { "x-key": "secret" } },
      requireHeader: { fake: { name: "x-key", value: "secret" } },
    });

    const client = await rig.connect({
      era: "legacy",
      view: { kind: "aggregate" },
    });
    const listed = (await client.listTools()).tools.find(
      (entry) => entry.name === "fake__region_lookup",
    );
    expect(JSON.stringify(listed?.inputSchema)).not.toContain("x-mcp-header");
    const result = await client.callTool({
      name: "fake__region_lookup",
      arguments: { region: "eu-west-1" },
    });
    expect(firstText(result)).toBe("region: eu-west-1");
    const call = rig.servers.fake?.received.find(
      (request) => request.rpcMethod === "tools/call",
    );
    expect(call?.headers["mcp-param-region"]).toBe("eu-west-1");
    expect(call?.headers["mcp-name"]).toBe("region_lookup");
  });

  it("tells clients of both eras when a server's tools change", async () => {
    rig = createTestRig({ servers: { fake: "dual" } });
    let modernChanges = 0;
    let legacyChanges = 0;
    const modern = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
      onToolsChanged: () => {
        modernChanges += 1;
      },
    });
    const legacy = await rig.connect({
      era: "legacy",
      view: { kind: "aggregate" },
      onToolsChanged: () => {
        legacyChanges += 1;
      },
    });
    expect(
      (await modern.listTools()).tools.map((entry) => entry.name),
    ).not.toContain("fake__extra_tool");
    await legacy.listTools();
    rig.servers.fake?.setExtraTool(true);
    await expect.poll(() => modernChanges).toBeGreaterThan(0);
    await expect.poll(() => legacyChanges).toBeGreaterThan(0);
    const names = (await legacy.listTools()).tools.map((entry) => entry.name);
    expect(names).toContain("fake__extra_tool");
    expect(
      firstText(
        await legacy.callTool({ name: "fake__extra_tool", arguments: {} }),
      ),
    ).toBe("extra tool ran");
  });
});

describe("one connection as it is", () => {
  it.each(ERAS)("relays resources and prompts to a %s client", async (era) => {
    rig = createTestRig({ servers: { fake: "dual" } });
    const client = await rig.connect({
      era,
      view: { kind: "connection", slug: "fake" },
    });
    expect(
      (await client.listResources()).resources.map((entry) => entry.uri),
    ).toEqual(["fixture://greeting"]);
    const read = await client.readResource({ uri: "fixture://greeting" });
    expect(read.contents[0]).toMatchObject({ text: "hello from fake" });
    expect(
      (await client.listPrompts()).prompts.map((entry) => entry.name),
    ).toEqual(["greet"]);
    const prompt = await client.getPrompt({
      name: "greet",
      arguments: { who: "Ada" },
    });
    expect(prompt.messages[0]?.content).toMatchObject({
      text: "Say hello to Ada.",
    });
  });

  it("answers 404 for a connection that does not exist", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    await expect(
      rig.connect({
        era: "modern",
        view: { kind: "connection", slug: "nope" },
      }),
    ).rejects.toThrow();
    await expect(
      rig.connect({
        era: "legacy",
        view: { kind: "connection", slug: "nope" },
      }),
    ).rejects.toThrow();
  });

  it("surfaces upstream connection and sign-in errors instead of masking them as 404", async () => {
    let enabled = true;
    const target = {
      id: "mcpc_down",
      slug: "down",
      name: "Down Server",
      url: "http://down.test/mcp",
      headers: {},
      era: "auto" as const,
    };
    const authTarget = {
      id: "mcpc_auth",
      slug: "auth",
      name: "Auth Server",
      url: "http://auth.test/mcp",
      headers: {},
      era: "auto" as const,
      authorize: (): typeof fetch => () =>
        Promise.reject(new NeedsSignInError(authTarget)),
    };
    const gateway = createGateway({
      connections: () => (enabled ? [target, authTarget] : []),
      box: createSecretBox(randomBytes(32)),
      version: "0.0.0-test",
      log: () => undefined,
      fetch: () =>
        Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:9")),
    });

    const postModern = (slug: string): Promise<Response> =>
      gateway.handle(
        new Request(`http://gateway.test/mcp?connection=${slug}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/list",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                  name: "raw",
                  version: "1.0.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        }),
        { kind: "connection", slug },
        ANONYMOUS,
      );

    try {
      const unreachable = await postModern("down");
      expect(unreachable.status).toBe(502);
      expect(await unreachable.json()).toEqual({
        jsonrpc: "2.0",
        error: {
          code: ProtocolErrorCode.InternalError,
          message: expect.stringContaining("connect ECONNREFUSED 127.0.0.1:9"),
        },
        id: null,
      });

      const needsSignIn = await postModern("auth");
      expect(needsSignIn.status).toBe(502);
      expect(await needsSignIn.json()).toEqual({
        jsonrpc: "2.0",
        error: {
          code: ProtocolErrorCode.InternalError,
          message: expect.stringContaining("needs you to sign in"),
        },
        id: null,
      });

      enabled = false;
      const missing = await postModern("down");
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message: "Connection not found",
        },
        id: null,
      });
    } finally {
      await gateway.close();
    }
  });
});

describe("who answers a server's question", () => {
  it.each(ERAS)(
    "asks the person through bb when the %s caller's thread is known",
    async (server) => {
      const asked: { threadId: string; connection: string; message: string }[] =
        [];
      rig = createTestRig({
        servers: { fake: server },
        gateway: {
          askUser: ({ threadId, connection, params }) => {
            asked.push({
              threadId,
              connection: connection.name,
              message: params.message,
            });
            return Promise.resolve({
              action: "accept",
              content: { color: "indigo" },
            });
          },
        },
      });

      const client = await rig.connect({
        era: "modern",
        view: { kind: "aggregate" },
        principal: {
          tokenId: "t1",
          threadId: "thr_1",
          projectId: null,
          hostId: null,
        },
        answer: answerWith("from the client"),
      });
      const result = await client.callTool({
        name: "fake__ask_color",
        arguments: {},
      });
      expect(firstText(result)).toBe(`colour(${server}): indigo`);
      expect(asked).toEqual([
        {
          threadId: "thr_1",
          connection: "fake server",
          message: "What is your favourite colour?",
        },
      ]);
    },
  );

  it("does not lose the question of a legacy server whose own stream opens late", async () => {
    const asked: string[] = [];
    rig = createTestRig({
      servers: { fake: "legacy" },
      standaloneStreamDelayMs: 80,
      gateway: {
        askUser: ({ params }) => {
          asked.push(params.message);
          return Promise.resolve({
            action: "accept",
            content: { color: "late" },
          });
        },
      },
    });
    const result = await rig.gateway.callTool({
      name: "fake__ask_color",
      arguments: {},
      principal: {
        tokenId: "thread:thr_1",
        threadId: "thr_1",
        projectId: null,
        hostId: null,
      },
      signal: new AbortController().signal,
    });
    expect(asked).toEqual(["What is your favourite colour?"]);
    expect(firstText(result)).toBe("colour(legacy): late");
  });

  it("does not tell a server it can ask when nobody could answer", async () => {
    rig = createTestRig({ servers: { fake: "modern", old: "legacy" } });
    const legacy = await rig.connect({
      era: "legacy",
      view: { kind: "aggregate" },
    });
    const modern = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
    });
    await expect(
      modern.callTool({ name: "fake__ask_color", arguments: {} }),
    ).rejects.toMatchObject({ code: -32021 });
    await expect(
      legacy.callTool({ name: "fake__ask_color", arguments: {} }),
    ).rejects.toThrow(/capabilit/u);
    const declared = rig.servers.fake?.received
      .filter((request) => request.rpcMethod === "tools/call")
      .map((request) => JSON.stringify(request.body).includes('"elicitation"'));
    expect(declared).toEqual([false, false]);

    const refused = await modern.callTool({
      name: "old__ask_color",
      arguments: {},
    });
    expect(refused.isError).toBe(true);
    const initialize = rig.servers.old?.received
      .filter((request) => request.rpcMethod === "initialize")
      .map((request) => JSON.stringify(request.body).includes('"elicitation"'));
    expect(initialize).toEqual([false, false]);
  });

  it("gives each of two calls running at once on one legacy session its own answer", async () => {
    const release: Record<string, (result: ElicitResult) => void> = {};
    rig = createTestRig({
      servers: { fake: "legacy" },
      gateway: {
        askUser: ({ threadId }) =>
          new Promise<ElicitResult>((resolve) => {
            release[threadId] = resolve;
          }),
      },
    });
    const one = await rig.connect({
      era: "legacy",
      view: { kind: "aggregate" },
      principal: {
        tokenId: "t1",
        threadId: "thr_one",
        projectId: null,
        hostId: null,
      },
    });
    const two = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
      principal: {
        tokenId: "t2",
        threadId: "thr_two",
        projectId: null,
        hostId: null,
      },
    });
    const first = one.callTool({ name: "fake__ask_color", arguments: {} });
    const second = two.callTool({ name: "fake__ask_color", arguments: {} });
    await expect
      .poll(() => Object.keys(release).sort())
      .toEqual(["thr_one", "thr_two"]);

    release.thr_two?.({ action: "accept", content: { color: "two" } });
    release.thr_one?.({ action: "accept", content: { color: "one" } });
    expect(firstText(await first)).toBe("colour(legacy): one");
    expect(firstText(await second)).toBe("colour(legacy): two");
  });
});

describe("calls from inside bb", () => {
  it("lists and calls tools without an MCP client", async () => {
    rig = createTestRig({
      servers: { fake: "legacy" },
      gateway: {
        askUser: () =>
          Promise.resolve({ action: "accept", content: { color: "teal" } }),
      },
    });
    const { tools } = await rig.gateway.listTools(null);
    expect(
      tools.find((entry) => entry.name === "fake__echo")?.connection.slug,
    ).toBe("fake");
    const call = (name: string, threadId: string | null) =>
      rig?.gateway.callTool({
        name,
        arguments: {},
        principal: {
          tokenId: "direct",
          threadId,
          projectId: null,
          hostId: null,
        },
        signal: new AbortController().signal,
      });
    expect(
      firstText((await call("fake__ask_color", "thr_1")) ?? { content: [] }),
    ).toBe("colour(legacy): teal");
    const unanswerable = await call("fake__ask_color", null);
    expect(unanswerable?.isError).toBe(true);
    const unknown = await call("nope__echo", null);
    expect(firstText(unknown ?? { content: [] })).toBe(
      "Unknown tool: nope__echo",
    );
  });

  it("reports what a server says about itself", async () => {
    rig = createTestRig({ servers: { fake: "legacy", other: "modern" } });
    const target = (slug: string, url: string) => ({
      id: slug,
      slug,
      name: slug,
      url,
      headers: {},
      era: "auto" as const,
    });
    const legacy = await rig.gateway.probe(
      target("fake", rig.servers.fake?.url ?? ""),
    );
    expect(legacy).toMatchObject({ ok: true, era: "legacy", toolCount: 5 });
    const modern = await rig.gateway.probe(
      target("other", rig.servers.other?.url ?? ""),
    );
    expect(modern).toMatchObject({
      ok: true,
      era: "modern",
      protocolVersion: "2026-07-28",
    });
    const missing = await rig.gateway.probe(
      target("gone", "http://gone.test/mcp"),
    );
    expect(missing.ok).toBe(false);
  });

  it("connects to a modern server that does not say its name", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const nameless = (inner: typeof fetch): typeof fetch => {
      return async (resource, init) => {
        const response = await inner(resource, init);
        if (
          response.headers.get("content-type")?.includes("json") !== true ||
          !response.ok
        )
          return response;
        const text = await response.text();
        return new Response(
          text.replaceAll(
            "io.modelcontextprotocol/serverInfo",
            "test.invalid/removed",
          ),
          { status: response.status, headers: response.headers },
        );
      };
    };
    const probe = await rig.gateway.probe({
      id: "fake",
      slug: "fake",
      name: "fake",
      url: rig.servers.fake?.url ?? "",
      headers: {},
      era: "auto",
      authorize: nameless,
    });
    expect(probe).toMatchObject({
      ok: true,
      era: "modern",
      server: { name: "fake.test", version: "unknown" },
      toolCount: 5,
    });
  });
});

describe("legacy sessions", () => {
  it("answer only to the token that opened them", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const { gateway } = rig;
    const post = (
      principal: typeof ANONYMOUS,
      body: unknown,
      session?: string,
    ) =>
      gateway.handle(
        new Request("http://gateway.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(session === undefined
              ? {}
              : {
                  "mcp-session-id": session,
                  "mcp-protocol-version": "2025-11-25",
                }),
          },
          body: JSON.stringify(body),
        }),
        { kind: "aggregate" },
        principal,
      );
    const opened = await post(ANONYMOUS, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });
    const session = opened.headers.get("mcp-session-id") ?? "";
    expect(session).not.toBe("");
    await opened.body?.cancel();
    const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };
    expect(
      (
        await post(
          {
            tokenId: "someone-else",
            threadId: null,
            projectId: null,
            hostId: null,
          },
          list,
          session,
        )
      ).status,
    ).toBe(404);
    expect((await post(ANONYMOUS, list, session)).status).toBe(200);
  });
});

describe("how a modern client is answered", () => {
  const rawCall = (
    gateway: TestRig["gateway"],
    name: string,
    args: Record<string, unknown>,
  ): Promise<Response> =>
    gateway.handle(
      new Request("http://gateway.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": name,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name,
            arguments: args,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": {
                name: "raw",
                version: "1.0.0",
              },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { kind: "aggregate" },
      ANONYMOUS,
    );

  it("answers a quick call as JSON, and keeps the status of an error", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const quick = await rawCall(rig.gateway, "fake__echo", { text: "hi" });
    expect(quick.status).toBe(200);
    expect(quick.headers.get("content-type")).toContain("application/json");
    expect(await quick.text()).toContain("echo(modern): hi");

    const refused = await rawCall(rig.gateway, "fake__ask_color", {});
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("-32021");
  });

  it("sends the head of a slow call at once and the result when it is ready", async () => {
    rig = createTestRig({
      servers: { fake: "modern" },
      gateway: { earlyHeadAfterMs: 20 },
    });
    const started = Date.now();
    const slow = await rawCall(rig.gateway, "fake__slow_count", {
      steps: 3,
      delayMs: 60,
    });
    expect(Date.now() - started).toBeLessThan(150);
    expect(slow.status).toBe(200);
    expect(slow.headers.get("content-type")).toContain("text/event-stream");
    const body = await slow.text();
    expect(body.startsWith(": waiting")).toBe(true);
    expect(body).toContain("event: message");
    expect(body).toContain("counted to 3");
  });
});

describe("the state between a question and its answer", () => {
  const ask = { name: "fake__ask_color", arguments: {} };
  const view: View = { kind: "aggregate" };
  const alice = {
    tokenId: "alice",
    threadId: null,
    projectId: null,
    hostId: null,
  };

  it.each(ERAS)(
    "is refused from another caller or for another request (%s server)",
    async (server) => {
      rig = createTestRig({ servers: { fake: server } });
      const { gateway } = rig;
      const first = await modernRequest(gateway, {
        view,
        principal: alice,
        method: "tools/call",
        params: ask,
      });
      expect(first.result?.resultType).toBe("input_required");
      const requestState = String(first.result?.requestState);

      expect(requestState).not.toContain("fixture-state");
      const inputRequests = first.result?.inputRequests as
        | Record<string, unknown>
        | undefined;
      const key = Object.keys(inputRequests ?? {})[0] ?? "";
      const retry = {
        ...ask,
        requestState,
        inputResponses: {
          [key]: { action: "accept", content: { color: "teal" } },
        },
      };

      const stolen = await modernRequest(gateway, {
        view,
        principal: {
          tokenId: "mallory",
          threadId: null,
          projectId: null,
          hostId: null,
        },
        method: "tools/call",
        params: retry,
      });
      expect(stolen.error?.code).toBe(-32602);
      const moved = await modernRequest(gateway, {
        view,
        principal: alice,
        method: "tools/call",
        params: { ...retry, name: "fake__ask_twice" },
      });
      expect(moved.error?.code).toBe(-32602);
      const forged = await modernRequest(gateway, {
        view,
        principal: alice,
        method: "tools/call",
        params: { ...retry, requestState: "v1.AAAA.BBBB.CCCC" },
      });
      expect(forged.error?.code).toBe(-32602);

      const honest = await modernRequest(gateway, {
        view,
        principal: alice,
        method: "tools/call",
        params: retry,
      });
      expect(JSON.stringify(honest.result?.content)).toContain(
        `colour(${server}): teal`,
      );
    },
  );

  it("ends a call to a legacy server whose question is never answered", async () => {
    rig = createTestRig({
      servers: { fake: "legacy" },
      gateway: { parkTtlMs: 40 },
    });
    const { gateway } = rig;
    const first = await modernRequest(gateway, {
      view,
      principal: alice,
      method: "tools/call",
      params: ask,
    });
    const requestState = String(first.result?.requestState);
    await expect
      .poll(() => rig?.events.map((entry) => entry.event))
      .toContain("parked-call-expired");
    const late = await modernRequest(gateway, {
      view,
      principal: alice,
      method: "tools/call",
      params: {
        ...ask,
        requestState,
        inputResponses: {
          question: { action: "accept", content: { color: "teal" } },
        },
      },
    });
    expect(late.error?.message ?? "").toMatch(/expired|not valid/u);
  });
});

describe("upstream tool catalog cache", () => {
  it("serves repeated tools/list and tools/call from cache in aggregate and connection views", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const aggregate = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
    });
    const connection = await rig.connect({
      era: "modern",
      view: { kind: "connection", slug: "fake" },
    });

    const listCount = () =>
      rig?.servers.fake?.received.filter(
        (entry) => entry.rpcMethod === "tools/list",
      ).length ?? 0;

    await aggregate.listTools();
    expect(listCount()).toBe(1);

    await aggregate.listTools();
    await connection.listTools();
    await connection.listTools();
    expect(listCount()).toBe(1);

    for (let i = 0; i < 5; i += 1) {
      const aggRes = await aggregate.callTool({
        name: "fake__echo",
        arguments: { text: `a-${i}` },
      });
      expect(firstText(aggRes)).toBe(`echo(modern): a-${i}`);
      const connRes = await connection.callTool({
        name: "echo",
        arguments: { text: `c-${i}` },
      });
      expect(firstText(connRes)).toBe(`echo(modern): c-${i}`);
    }
    expect(listCount()).toBe(1);
  });

  it("invalidates cached tools on notifications/tools/list_changed and caches the refreshed list", async () => {
    rig = createTestRig({ servers: { fake: "dual" } });
    let changed = 0;
    const connection = await rig.connect({
      era: "modern",
      view: { kind: "connection", slug: "fake" },
      onToolsChanged: () => {
        changed += 1;
      },
    });
    const listCount = () =>
      rig?.servers.fake?.received.filter(
        (entry) => entry.rpcMethod === "tools/list",
      ).length ?? 0;

    expect(
      (await connection.listTools()).tools.map((entry) => entry.name),
    ).not.toContain("extra_tool");
    expect(listCount()).toBe(1);

    rig.servers.fake?.setExtraTool(true);
    await expect.poll(() => changed).toBeGreaterThan(0);

    expect(
      (await connection.listTools()).tools.map((entry) => entry.name),
    ).toContain("extra_tool");
    expect(listCount()).toBe(2);

    await connection.listTools();
    expect(listCount()).toBe(2);
  });

  it("refreshes the cached catalog on unknown-tool miss without list_changed", async () => {
    let includeSilentTool = false;
    let upstreamListCalls = 0;
    const handler = createMcpHandler(
      () => {
        const server = new McpServer(
          { name: "silent", version: "1.0.0" },
          { capabilities: { tools: {} } },
        );
        server.registerTool("ping", { description: "ping" }, () => ({
          content: [{ type: "text", text: "pong" }],
        }));
        if (includeSilentTool) {
          server.registerTool("added_later", { description: "later" }, () => ({
            content: [{ type: "text", text: "later-ok" }],
          }));
        }
        return server;
      },
      { legacy: "reject" },
    );
    const target = {
      id: "mcpc_silent",
      slug: "silent",
      name: "Silent Server",
      url: "http://silent.test/mcp",
      headers: {},
      era: "modern" as const,
    };
    const gateway = createGateway({
      connections: () => [target],
      box: createSecretBox(randomBytes(32)),
      version: "0.0.0-test",
      log: () => undefined,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const clone = request.clone();
        const text = await clone.text();
        if (text.includes('"tools/list"')) {
          upstreamListCalls += 1;
        }
        return handler.fetch(request);
      },
    });
    try {
      const first = await gateway.listTools(null);
      expect(first.tools.map((entry) => entry.name)).toEqual(["silent__ping"]);
      expect(upstreamListCalls).toBe(1);

      includeSilentTool = true;
      const cached = await gateway.listTools(null);
      expect(cached.tools.map((entry) => entry.name)).toEqual(["silent__ping"]);
      expect(upstreamListCalls).toBe(1);

      const called = await gateway.callTool({
        name: "silent__added_later",
        arguments: {},
        principal: ANONYMOUS,
        signal: new AbortController().signal,
      });
      expect(firstText(called)).toBe("later-ok");
      expect(upstreamListCalls).toBe(2);

      const secondCall = await gateway.callTool({
        name: "silent__added_later",
        arguments: {},
        principal: ANONYMOUS,
        signal: new AbortController().signal,
      });
      expect(firstText(secondCall)).toBe("later-ok");
      expect(upstreamListCalls).toBe(2);
    } finally {
      await gateway.close();
      await handler.close();
    }
  });

  it("invalidates cached tools when the upstream connection closes and reconnects", async () => {
    let toolVersion = 1;
    let upstreamListCalls = 0;
    let closedCount = 0;
    const activeTransports: WebStandardStreamableHTTPServerTransport[] = [];
    const buildTransport = async () => {
      const server = new McpServer(
        { name: "flaky", version: "1.0.0" },
        { capabilities: { tools: {} } },
      );
      server.registerTool(`tool_v${toolVersion}`, { description: "v" }, () => ({
        content: [{ type: "text", text: `v${toolVersion}` }],
      }));
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      activeTransports.push(transport);
      return transport;
    };
    const upstream = new Upstream(
      {
        id: "mcpc_flaky",
        slug: "flaky",
        name: "Flaky",
        url: "http://flaky.test/mcp",
        headers: {},
        era: "legacy",
      },
      {
        clientInfo: { name: "test", version: "1.0.0" },
        declares: NO_INPUT,
        watchCatalog: false,
        requestTimeoutMs: 5_000,
        onCatalogChanged: () => undefined,
        onClosed: () => {
          closedCount += 1;
        },
        log: () => undefined,
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const text = await request.clone().text();
          if (text.includes('"tools/list"')) {
            upstreamListCalls += 1;
          }
          const transport = await buildTransport();
          return transport.handleRequest(request);
        },
      },
    );
    try {
      const firstClient = await upstream.client();
      expect((await firstClient.listTools()).tools.map((t) => t.name)).toEqual([
        "tool_v1",
      ]);
      expect((await firstClient.listTools()).tools.map((t) => t.name)).toEqual([
        "tool_v1",
      ]);
      expect(upstreamListCalls).toBe(1);

      toolVersion = 2;
      await firstClient.close();
      expect(closedCount).toBe(1);

      const reconnectedClient = await upstream.client();
      expect(
        (await reconnectedClient.listTools()).tools.map((t) => t.name),
      ).toEqual(["tool_v2"]);
      expect(upstreamListCalls).toBe(2);
    } finally {
      await upstream.close();
      await Promise.all(
        activeTransports.map((transport) =>
          transport.close().catch(() => undefined),
        ),
      );
    }
  });

  it("refreshes the gateway tool cache after the 5-minute TTL expires", async () => {
    let clock = 1_000_000;
    rig = createTestRig({
      servers: { fake: "modern" },
      gateway: { now: () => clock },
    });
    const listCount = () =>
      rig?.servers.fake?.received.filter(
        (entry) => entry.rpcMethod === "tools/list",
      ).length ?? 0;

    await rig.gateway.listTools(null);
    expect(listCount()).toBe(1);

    clock += 4 * 60_000;
    await rig.gateway.listTools(null);
    expect(listCount()).toBe(1);

    clock += 2 * 60_000;
    await rig.gateway.listTools(null);
    expect(listCount()).toBe(2);
  });
});
