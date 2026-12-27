import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createServer, type Server, type Socket } from "node:net";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import type { DynamicTool } from "@bb/domain";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACP_MCP_STDIO_PROXY_SOURCE,
  resolveAcpMcpStdioProxyPath,
} from "./mcp-stdio-proxy-source.js";
import {
  buildAcpMcpServerConfig,
  type AcpMcpServerConfig,
} from "./tool-proxy-mcp.js";

const here = dirname(fileURLToPath(import.meta.url));
const BRIDGE_MODULE = resolve(here, "bridge.ts");
const STANDALONE_PROXY_PATH = resolve(here, "mcp-stdio-proxy.mjs");
const TSX_LOADER = import.meta.resolve("tsx");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function listenFakeBridge(args: {
  responseDelayMs: number | null;
  response?: unknown;
}): Promise<{
  port: number;
  server: Server;
  requests: unknown[];
  cancelled: unknown[];
  releaseResponses(): void;
}> {
  const requests: unknown[] = [];
  const cancelled: unknown[] = [];
  const sockets = new Set<Socket>();
  const heldResponses: Array<() => void> = [];
  const responseTimers = new Set<ReturnType<typeof setTimeout>>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const request = JSON.parse(buffer.slice(0, newline)) as {
        kind?: unknown;
      };
      if (request.kind === "initialized") {
        socket.end(`${JSON.stringify({ ok: true, content: "" })}\n`);
        return;
      }
      requests.push(request);
      let responded = false;
      socket.once("close", () => {
        if (!responded) cancelled.push(request);
      });
      const response = args.response ?? {
        ok: true,
        content: '{"answers":{"Which?":"B"}}',
      };
      const respond = () => {
        responded = true;
        socket.end(`${JSON.stringify(response)}\n`);
      };
      if (args.responseDelayMs === null) {
        heldResponses.push(respond);
      } else {
        const timer = setTimeout(() => {
          responseTimers.delete(timer);
          respond();
        }, args.responseDelayMs);
        responseTimers.add(timer);
      }
    });
  });
  await new Promise<void>((resolveListen) =>
    server.listen(0, "127.0.0.1", () => resolveListen()),
  );
  cleanups.push(
    () =>
      new Promise<void>((resolveClose) => {
        for (const timer of responseTimers) clearTimeout(timer);
        responseTimers.clear();
        heldResponses.length = 0;
        for (const socket of sockets) socket.destroy();
        server.close(() => resolveClose());
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fake bridge did not bind a port");
  }
  return {
    port: address.port,
    server,
    requests,
    cancelled,
    releaseResponses() {
      for (const respond of heldResponses.splice(0)) respond();
    },
  };
}

function testMcpConfig(
  port: number,
  tools?: DynamicTool[],
  deferTools = false,
): AcpMcpServerConfig {
  return buildAcpMcpServerConfig({
    bridgeArgs: [
      "--conditions=source",
      "--import",
      TSX_LOADER,
      BRIDGE_MODULE,
      "--mcp-stdio",
    ],
    command: process.execPath,
    deferTools,
    dynamicTools: tools ?? [
      {
        name: "AskUserQuestion",
        description: "Ask the user a question.",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    host: "127.0.0.1",
    port,
    runtimeEnv: [],
    threadId: "thread-ask",
    token: "secret-token",
  });
}

function toolsFilePath(config: AcpMcpServerConfig): string {
  const path = config.env.find(
    ({ name }) => name === "BB_ACP_DYNAMIC_TOOLS_FILE",
  )?.value;
  if (path === undefined) throw new Error("Missing tools file");
  return path;
}

async function connectLikeOpenCode(
  port: number,
  tools?: DynamicTool[],
  existingConfig?: AcpMcpServerConfig,
): Promise<Client> {
  const config = existingConfig ?? testMcpConfig(port, tools);
  const toolsFile = toolsFilePath(config);
  if (process.platform !== "win32") {
    expect(statSync(toolsFile).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(toolsFile)).mode & 0o777).toBe(0o700);
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  for (const { name, value } of config.env) env[name] = value;
  env.BB_ACP_DYNAMIC_TOOL_PROGRESS_INTERVAL_MS = "200";
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "opencode-like", version: "0" });
  await client.connect(transport);
  transport.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(`[bb-bridge mcp] ${chunk.toString()}`);
  });
  cleanups.push(() => client.close());
  return client;
}

describe("bb-bridge MCP server for an agent that defers bb tools", () => {
  it("lists always-listed tools plus search and call, and runs any tool through call", async () => {
    const fakeBridge = await listenFakeBridge({
      responseDelayMs: 0,
      response: { ok: true, content: "ran" },
    });
    const tools: DynamicTool[] = [
      {
        name: "AskUserQuestion",
        description: "Ask the user a question.",
        inputSchema: { type: "object", properties: {} },
        alwaysListed: true,
      },
      ...Array.from({ length: 20 }, (_, i) => ({
        name: `probe_${String(i).padStart(2, "0")}`,
        description: `Probe tool ${i}. ${"Detailed description. ".repeat(10 + i * 6)}`,
        inputSchema: {
          type: "object",
          properties: { note: { type: "string" } },
        },
      })),
    ];
    const config = testMcpConfig(fakeBridge.port, tools, true);
    const client = await connectLikeOpenCode(fakeBridge.port, tools, config);

    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "AskUserQuestion",
      "bb_search_tools",
      "bb_call_tool",
    ]);

    const search = await client.callTool({
      name: "bb_search_tools",
      arguments: { query: "probe_19" },
    });
    const searchText = CallToolResultSchema.parse(search).content[0];
    if (searchText?.type !== "text") throw new Error("expected text");
    expect(Buffer.byteLength(searchText.text)).toBeLessThanOrEqual(8_000);
    const found = JSON.parse(searchText.text) as {
      tools: Array<{ name: string; inputSchema?: unknown }>;
    };
    expect(found.tools[0]).toMatchObject({
      name: "probe_19",
      inputSchema: { type: "object", properties: { note: { type: "string" } } },
    });

    const called = await client.callTool({
      name: "bb_call_tool",
      arguments: {
        name: "probe_19",
        arguments: '{"note":"hi"}',
        toolSummary: "Call probe_19",
      },
    });
    expect(called.isError).toBeFalsy();
    expect(fakeBridge.requests).toEqual([
      expect.objectContaining({
        kind: "toolCall",
        tool: "probe_19",
        arguments: { note: "hi" },
      }),
    ]);

    const unknown = await client.callTool({
      name: "bb_call_tool",
      arguments: { name: "probe_99", arguments: {} },
    });
    expect(unknown.isError).toBe(true);
    expect(fakeBridge.requests).toHaveLength(1);
  }, 20_000);
});

describe("bb-bridge MCP server keeps long tool calls alive", () => {
  it("starts with tool definitions larger than the Linux environment entry limit and supports reconnect", async () => {
    const fakeBridge = await listenFakeBridge({ responseDelayMs: 0 });
    const tools = Array.from({ length: 160 }, (_, i) => ({
      name: `large_tool_${i}`,
      description: "x".repeat(1_000),
      inputSchema: { type: "object", properties: {} },
    }));
    expect(Buffer.byteLength(JSON.stringify(tools))).toBeGreaterThan(131_072);
    const config = testMcpConfig(fakeBridge.port, tools);
    const client = await connectLikeOpenCode(fakeBridge.port, tools, config);
    expect(config.env.some(({ name }) => name === "BB_ACP_DYNAMIC_TOOLS")).toBe(
      false,
    );
    expect((await client.listTools()).tools).toEqual(tools);
    expect(
      (await client.callTool({ name: "large_tool_0", arguments: {} })).isError,
    ).toBeFalsy();
    const second = await connectLikeOpenCode(fakeBridge.port, tools, config);
    expect((await second.listTools()).tools).toEqual(tools);
  }, 20_000);

  it("reuses one catalog file for identical tool lists across sessions", () => {
    const tools = [
      {
        name: "shared_tool",
        description: "Shared tool",
        inputSchema: { type: "object", properties: {} },
      },
    ];
    const first = toolsFilePath(testMcpConfig(1, tools));
    const fileCount = readdirSync(dirname(first)).length;
    expect(toolsFilePath(testMcpConfig(1, [...tools]))).toBe(first);
    expect(readdirSync(dirname(first))).toHaveLength(fileCount);
    expect(
      toolsFilePath(
        testMcpConfig(1, [{ ...tools[0], description: "Changed tool" }]),
      ),
    ).not.toBe(first);
  });

  it("removes catalog files when the owning launcher exits", () => {
    const module = new URL("./tool-proxy-mcp.ts", import.meta.url).href;
    const code = `
      import { buildAcpMcpServerConfig } from ${JSON.stringify(module)};
      const config = buildAcpMcpServerConfig({ command: process.execPath,
        bridgeArgs: [], dynamicTools: [], host: "127.0.0.1", port: 1,
        runtimeEnv: [], threadId: "cleanup-test", token: "test-token" });
      console.log(config.env.find(({ name }) => name === "BB_ACP_DYNAMIC_TOOLS_FILE").value);
    `;
    const result = spawnSync(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        TSX_LOADER,
        "--input-type=module",
        "-e",
        code,
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    const file = result.stdout.trim();
    expect(file).toContain("bb-acp-tools-");
    expect(existsSync(dirname(file))).toBe(false);
  });

  it("sends progress notifications so an OpenCode-style client does not time out while the user answers", async () => {
    const fakeBridge = await listenFakeBridge({ responseDelayMs: 2_500 });
    const client = await connectLikeOpenCode(fakeBridge.port);

    let progressCount = 0;
    const result = await client.callTool(
      {
        name: "AskUserQuestion",
        arguments: { questions: [] },
      },
      CallToolResultSchema,
      {
        timeout: 1_000,
        resetTimeoutOnProgress: true,
        onprogress: () => {
          progressCount += 1;
        },
      },
    );

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([
      { type: "text", text: '{"answers":{"Which?":"B"}}' },
    ]);
    expect(progressCount).toBeGreaterThan(0);
    expect(fakeBridge.requests).toHaveLength(1);
  }, 20_000);

  it("forwards tool arguments containing Unicode line separators", async () => {
    const fakeBridge = await listenFakeBridge({ responseDelayMs: 0 });
    const client = await connectLikeOpenCode(fakeBridge.port);
    const text = "first\u2028second\u2029third";

    const result = await client.callTool(
      { name: "AskUserQuestion", arguments: { text } },
      CallToolResultSchema,
      { timeout: 5_000 },
    );

    expect(result.isError).toBeFalsy();
    expect(fakeBridge.requests).toMatchObject([{ arguments: { text } }]);
  }, 20_000);

  it("relays an image-only result as an MCP image block", async () => {
    const fakeBridge = await listenFakeBridge({
      responseDelayMs: 0,
      response: {
        ok: true,
        content: "",
        contentBlocks: [
          { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
        ],
        images: [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
      },
    });
    const client = await connectLikeOpenCode(fakeBridge.port);

    const result = await client.callTool(
      { name: "AskUserQuestion", arguments: {} },
      CallToolResultSchema,
      { timeout: 5_000 },
    );

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);
  }, 20_000);
});

describe("bb-bridge MCP cancellation", () => {
  it.each(["timeout", "abort", "disconnect"] as const)(
    "closes the bridge call on %s without a late MCP reply",
    async (kind) => {
      const bridge = await listenFakeBridge({ responseDelayMs: null });
      const client = await connectLikeOpenCode(bridge.port);
      const errors: string[] = [];
      client.onerror = (error) => errors.push(error.message);
      const controller = new AbortController();
      const result = client
        .callTool(
          { name: "AskUserQuestion", arguments: {} },
          CallToolResultSchema,
          {
            timeout: kind === "timeout" ? 200 : 5_000,
            signal: controller.signal,
          },
        )
        .catch((error) => error);
      await expect.poll(() => bridge.requests.length).toBe(1);
      if (kind === "abort") controller.abort();
      if (kind === "disconnect") await client.close();
      expect(await result).toBeInstanceOf(Error);
      await expect
        .poll(() => bridge.cancelled.length, { timeout: 1_000 })
        .toBe(1);
      bridge.releaseResponses();
      if (kind !== "disconnect") {
        expect((await client.listTools()).tools).toContainEqual(
          expect.objectContaining({ name: "AskUserQuestion" }),
        );
      }
      expect(
        errors.filter((error) => error.includes("unknown message ID")),
      ).toEqual([]);
    },
    20_000,
  );

  it("ignores unknown and malformed cancellations and preserves a normal answer", async () => {
    const bridge = await listenFakeBridge({ responseDelayMs: 300 });
    const client = await connectLikeOpenCode(bridge.port);
    const result = client.callTool({ name: "AskUserQuestion", arguments: {} });
    await expect.poll(() => bridge.requests.length).toBe(1);
    await client.notification({
      method: "notifications/cancelled",
      params: { requestId: "unrelated" },
    });
    await client.notification({
      method: "notifications/cancelled",
      params: { requestId: { invalid: true } },
    });
    expect((await result).isError).toBeFalsy();
    expect(bridge.cancelled).toHaveLength(0);
  }, 20_000);
});

describe("standalone zero-dependency MCP stdio proxy", () => {
  it("stays in sync with the embedded source and imports only Node built-ins", () => {
    const onDisk = readFileSync(STANDALONE_PROXY_PATH, "utf8");
    expect(onDisk).toBe(ACP_MCP_STDIO_PROXY_SOURCE);
    const imports = [
      ...onDisk.matchAll(/^\s*import\s+[^"']*["']([^"']+)["']/gmu),
    ].map((match) => match[1]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((specifier) => specifier.startsWith("node:"))).toBe(
      true,
    );
  });

  it("rewrites --mcp-stdio launch args to the standalone proxy and leaves non-stdio args intact", () => {
    const stdioConfig = testMcpConfig(12345);
    expect(stdioConfig.args).toEqual([STANDALONE_PROXY_PATH, "--mcp-stdio"]);
    expect(stdioConfig.args.some((arg) => arg.includes("tsx"))).toBe(false);
    expect(stdioConfig.args.some((arg) => arg.includes("bridge.ts"))).toBe(
      false,
    );

    const customArgs = ["--custom-flag", "/tmp/custom.mjs"];
    const nonStdioConfig = buildAcpMcpServerConfig({
      bridgeArgs: customArgs,
      command: process.execPath,
      deferTools: false,
      dynamicTools: [],
      host: "127.0.0.1",
      port: 12345,
      runtimeEnv: [],
      threadId: "thread-custom",
      token: "token",
    });
    expect(nonStdioConfig.args).toEqual(customArgs);
  });

  it("materializes the standalone proxy for single-file host bundles, reuses it, and removes it on exit", async () => {
    const fakeBundleDir = mkdtempSync(join(tmpdir(), "bb-acp-bundle-test-"));
    cleanups.push(() =>
      rmSync(fakeBundleDir, { recursive: true, force: true }),
    );
    const fakeHostUrl = pathToFileURL(join(fakeBundleDir, "host.mjs")).href;

    const firstPath = resolveAcpMcpStdioProxyPath({ baseUrl: fakeHostUrl });
    const secondPath = resolveAcpMcpStdioProxyPath({ baseUrl: fakeHostUrl });
    expect(firstPath).toBe(secondPath);
    expect(firstPath).not.toBe(STANDALONE_PROXY_PATH);
    expect(firstPath).toContain("bb-acp-mcp-proxy-");
    if (process.platform !== "win32") {
      expect(statSync(firstPath).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(firstPath)).mode & 0o777).toBe(0o700);
    }

    const fakeBridge = await listenFakeBridge({
      responseDelayMs: 0,
      response: { ok: true, content: "from-bundled-proxy" },
    });
    const config = testMcpConfig(fakeBridge.port);
    const client = await connectLikeOpenCode(fakeBridge.port, undefined, {
      ...config,
      args: [firstPath, "--mcp-stdio"],
    });
    const result = await client.callTool(
      { name: "AskUserQuestion", arguments: {} },
      CallToolResultSchema,
      { timeout: 5_000 },
    );
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([
      { type: "text", text: "from-bundled-proxy" },
    ]);

    const moduleUrl = new URL("./mcp-stdio-proxy-source.ts", import.meta.url)
      .href;
    const probe = spawnSync(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        TSX_LOADER,
        "--input-type=module",
        "-e",
        `import { resolveAcpMcpStdioProxyPath } from ${JSON.stringify(moduleUrl)};
console.log(resolveAcpMcpStdioProxyPath({ baseUrl: ${JSON.stringify(fakeHostUrl)} }));`,
      ],
      { encoding: "utf8" },
    );
    expect(probe.status, probe.stderr).toBe(0);
    const ephemeralPath = probe.stdout.trim();
    expect(ephemeralPath).toContain("bb-acp-mcp-proxy-");
    expect(existsSync(dirname(ephemeralPath))).toBe(false);
  }, 20_000);

  it("handles protocol errors, malformed lines, bridge failures, and clean EOF teardown", async () => {
    const fakeBridge = await listenFakeBridge({
      responseDelayMs: 0,
      response: { ok: false, error: "tool boom" },
    });
    const config = testMcpConfig(fakeBridge.port);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    for (const { name, value } of config.env) env[name] = value;

    const child = spawn(config.command, config.args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exitPromise = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolveExit) => {
      child.once("exit", (code, signal) => resolveExit({ code, signal }));
    });
    cleanups.push(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    });

    const responses: Array<Record<string, unknown>> = [];
    if (!child.stdout || !child.stdin) {
      throw new Error("Standalone proxy child missing stdio");
    }
    createInterface({ input: child.stdout }).on("line", (line) => {
      responses.push(JSON.parse(line) as Record<string, unknown>);
    });

    child.stdin.write("not-json\n");
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "unknown/method" })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "missing_tool", arguments: {} },
      })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "AskUserQuestion", arguments: {} },
      })}\n`,
    );

    await expect.poll(() => responses.length, { timeout: 5_000 }).toBe(3);
    expect(responses[0]).toMatchObject({
      id: 1,
      error: { code: -32601 },
    });
    expect(responses[1]).toMatchObject({
      id: 2,
      error: { code: -32602 },
    });
    expect(responses[2]).toMatchObject({
      id: 3,
      result: {
        isError: true,
        content: [{ type: "text", text: "tool boom" }],
      },
    });

    child.stdin.end();
    const exited = await exitPromise;
    expect(exited).toEqual({ code: 0, signal: null });
  }, 20_000);

  it("exits non-zero when required environment variables are missing", () => {
    const result = spawnSync(
      process.execPath,
      [STANDALONE_PROXY_PATH, "--mcp-stdio"],
      { env: {}, encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("BB_ACP_DYNAMIC_TOOL_PORT");
  });

  it("keeps legacy bridge --mcp-stdio entrypoint working as a fallback", async () => {
    const fakeBridge = await listenFakeBridge({
      responseDelayMs: 0,
      response: { ok: true, content: "legacy-ok" },
    });
    const config = testMcpConfig(fakeBridge.port);
    const legacyClient = await connectLikeOpenCode(fakeBridge.port, undefined, {
      ...config,
      args: [
        "--conditions=source",
        "--import",
        TSX_LOADER,
        BRIDGE_MODULE,
        "--mcp-stdio",
      ],
    });
    const result = await legacyClient.callTool(
      { name: "AskUserQuestion", arguments: {} },
      CallToolResultSchema,
      { timeout: 10_000 },
    );
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "legacy-ok" }]);
  }, 20_000);
});
