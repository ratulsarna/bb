import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { StringDecoder } from "node:string_decoder";

const SERVER_NAME = "bb-bridge";
const SEARCH_TOOL_NAME = "bb_search_tools";
const CALL_TOOL_NAME = "bb_call_tool";
const CANCELLED_METHOD = "notifications/cancelled";

const ENV_HOST = "BB_ACP_DYNAMIC_TOOL_HOST";
const ENV_PORT = "BB_ACP_DYNAMIC_TOOL_PORT";
const ENV_TOKEN = "BB_ACP_DYNAMIC_TOOL_TOKEN";
const ENV_THREAD_ID = "BB_ACP_DYNAMIC_TOOL_THREAD_ID";
const ENV_TOOLS_FILE = "BB_ACP_DYNAMIC_TOOLS_FILE";
const ENV_PROGRESS_INTERVAL_MS = "BB_ACP_DYNAMIC_TOOL_PROGRESS_INTERVAL_MS";
const ENV_DEFER_TOOLS = "BB_ACP_DYNAMIC_TOOLS_DEFERRED";

const TOOL_CALL_PROGRESS_INTERVAL_MS = 15_000;
const MAX_JSON_RPC_LINE_BYTES = 64 * 1024 * 1024;
const DIRECT_LISTING_BUDGET_BYTES = 16_000;
const SEARCH_RESULT_MAX_BYTES = 8_000;
const SEARCH_LIMIT_DEFAULT = 8;
const SEARCH_LIMIT_MAX = 20;
const CUT_DESCRIPTION_CHARS = 400;

const BRIDGE_SEARCH_TOOL = {
  name: SEARCH_TOOL_NAME,
  description:
    "Find bb tools that are not in your tool list. Returns each matching tool's name, description and input schema. " +
    `Leave query out to list them in order. Run a tool you found with ${CALL_TOOL_NAME}.`,
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Words to look for in tool names and descriptions, or a tool's exact name.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: SEARCH_LIMIT_MAX,
        description: `How many tools to return. Default ${SEARCH_LIMIT_DEFAULT}.`,
      },
    },
  },
};

const BRIDGE_CALL_TOOL = {
  name: CALL_TOOL_NAME,
  description: `Run a bb tool by its exact name, as ${SEARCH_TOOL_NAME} returns it, with arguments that match its input schema.`,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "The bb tool's exact name." },
      arguments: {
        type: "object",
        description: "The tool's arguments, matching its input schema.",
      },
    },
    required: ["name"],
  },
};

let nextMcpToolCallId = 0;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonRpcId(value) {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isInteger(value))
  );
}

function objectParams(params) {
  return isRecord(params) ? params : {};
}

function utf8Bytes(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function listedShape(tool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

function words(text) {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 1);
}

function rankByWords(items, query) {
  const wanted = words(query);
  if (wanted.length === 0) return [...items];
  return items
    .map((item, index) => {
      const name = words(item.name);
      const rest = words(item.description);
      let score = 0;
      for (const word of wanted) {
        if (name.includes(word)) score += 5;
        else if (name.some((part) => part.startsWith(word))) score += 3;
        if (rest.includes(word)) score += 2;
        else if (rest.some((part) => part.startsWith(word))) score += 1;
      }
      return { item, index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

function planBridgeToolListing(tools, defer) {
  if (!defer) return { listed: [...tools], deferred: [] };
  const listed = [];
  const deferred = [];
  let used = 0;
  for (const tool of tools) {
    const size = utf8Bytes(listedShape(tool));
    if (
      tool.alwaysListed === true &&
      used + size <= DIRECT_LISTING_BUDGET_BYTES
    ) {
      listed.push(tool);
      used += size;
    } else {
      deferred.push(tool);
    }
  }
  if (deferred.length === 0) return { listed, deferred };
  return {
    listed: [...listed, BRIDGE_SEARCH_TOOL, BRIDGE_CALL_TOOL],
    deferred,
  };
}

function withoutDescriptions(schema) {
  if (Array.isArray(schema)) return schema.map(withoutDescriptions);
  if (schema === null || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key, value]) => key !== "description" || typeof value !== "string",
      )
      .map(([key, value]) => [key, withoutDescriptions(value)]),
  );
}

function searchDeferredTools(listing, input) {
  if (!isRecord(input)) {
    return {
      text: `Invalid ${SEARCH_TOOL_NAME} arguments: Expected object`,
      isError: true,
    };
  }
  if (input.query !== undefined && typeof input.query !== "string") {
    return {
      text: `Invalid ${SEARCH_TOOL_NAME} arguments: query must be a string`,
      isError: true,
    };
  }
  if (
    input.limit !== undefined &&
    (typeof input.limit !== "number" ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > SEARCH_LIMIT_MAX)
  ) {
    return {
      text: `Invalid ${SEARCH_TOOL_NAME} arguments: limit must be an integer between 1 and ${SEARCH_LIMIT_MAX}`,
      isError: true,
    };
  }
  const query = (input.query ?? "").trim();
  const exact = listing.deferred.find((tool) => tool.name === query);
  const ranked = rankByWords(listing.deferred, query);
  const found =
    exact === undefined
      ? ranked
      : [exact, ...ranked.filter((tool) => tool !== exact)];
  const shown = [];
  const fits = (entry) =>
    utf8Bytes({ tools: [...shown, entry], matched: found.length }) <=
    SEARCH_RESULT_MAX_BYTES;
  for (const tool of found.slice(0, input.limit ?? SEARCH_LIMIT_DEFAULT)) {
    const candidates = [
      listedShape(tool),
      {
        name: tool.name,
        description: tool.description,
        inputSchema: withoutDescriptions(tool.inputSchema),
      },
      {
        name: tool.name,
        description: tool.description,
        note:
          shown.length === 0
            ? "Its input schema is too large to show here."
            : `Its input schema did not fit beside the tools above; search for "${tool.name}" alone.`,
      },
    ];
    const entry = candidates.find(fits);
    if (entry !== undefined) {
      shown.push(entry);
      continue;
    }
    if (shown.length === 0) {
      shown.push({
        name: tool.name,
        description: `${tool.description.slice(0, CUT_DESCRIPTION_CHARS)} (cut: this tool is too large to describe here)`,
      });
    }
    break;
  }
  return {
    text: JSON.stringify({ tools: shown, matched: found.length }),
    isError: false,
  };
}

function readProxiedToolCall(input) {
  if (!isRecord(input) || typeof input.name !== "string" || input.name === "") {
    return {
      ok: false,
      error: `${CALL_TOOL_NAME} needs a tool "name" and an "arguments" object.`,
    };
  }
  const raw = input.arguments;
  if (raw === undefined) {
    return { ok: true, name: input.name, arguments: {} };
  }
  if (isRecord(raw)) {
    return { ok: true, name: input.name, arguments: raw };
  }
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: `${CALL_TOOL_NAME} needs a tool "name" and an "arguments" object.`,
    };
  }
  let decoded;
  try {
    decoded = JSON.parse(raw);
  } catch {
    decoded = undefined;
  }
  return isRecord(decoded)
    ? { ok: true, name: input.name, arguments: decoded }
    : {
        ok: false,
        error: `${CALL_TOOL_NAME} "arguments" must be a JSON object.`,
      };
}

function parseTools(raw) {
  if (!Array.isArray(raw)) {
    throw new Error("ACP dynamic tools file must contain an array");
  }
  const tools = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.name !== "string" ||
      typeof item.description !== "string" ||
      !isRecord(item.inputSchema)
    ) {
      throw new Error("Invalid tool definition in ACP dynamic tools file");
    }
    tools.push(item);
  }
  return tools;
}

function readEnvironment() {
  const port = Number(process.env[ENV_PORT]);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`${ENV_PORT} must be a positive integer`);
  }
  const host = process.env[ENV_HOST];
  const token = process.env[ENV_TOKEN];
  const threadId = process.env[ENV_THREAD_ID];
  const toolsFile = process.env[ENV_TOOLS_FILE];
  if (!host || !token || !threadId || !toolsFile) {
    throw new Error("Missing ACP dynamic tool MCP server environment");
  }
  const tools = parseTools(JSON.parse(readFileSync(toolsFile, "utf8")));
  const rawProgressInterval = process.env[ENV_PROGRESS_INTERVAL_MS];
  const progressIntervalMs =
    rawProgressInterval !== undefined && Number(rawProgressInterval) > 0
      ? Number(rawProgressInterval)
      : undefined;
  return {
    host,
    listing: planBridgeToolListing(tools, process.env[ENV_DEFER_TOOLS] === "1"),
    port,
    progressIntervalMs,
    threadId,
    token,
    tools,
  };
}

function writeJson(message) {
  if (process.stdout.destroyed) return;
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  } catch {}
}

function writeResult(id, result) {
  writeJson({ jsonrpc: "2.0", id, result });
}

function writeError(id, code, message) {
  writeJson({ jsonrpc: "2.0", id, error: { code, message } });
}

function mcpToolCallId(toolName) {
  nextMcpToolCallId += 1;
  return `acp-mcp-${toolName}-${Date.now()}-${nextMcpToolCallId}`;
}

function parseBridgeResponse(raw) {
  if (!isRecord(raw) || typeof raw.ok !== "boolean") {
    throw new Error("Invalid bridge response");
  }
  if (raw.ok === false) {
    if (typeof raw.error !== "string") {
      throw new Error("Invalid bridge error response");
    }
    return { ok: false, error: raw.error };
  }
  if (typeof raw.content !== "string") {
    throw new Error("Invalid bridge success response");
  }
  let contentBlocks;
  if (raw.contentBlocks !== undefined) {
    if (!Array.isArray(raw.contentBlocks)) {
      throw new Error("Invalid bridge contentBlocks");
    }
    for (const block of raw.contentBlocks) {
      if (
        !isRecord(block) ||
        !(
          (block.type === "text" && typeof block.text === "string") ||
          (block.type === "image" &&
            typeof block.data === "string" &&
            typeof block.mimeType === "string")
        )
      ) {
        throw new Error("Invalid bridge contentBlock entry");
      }
    }
    contentBlocks = raw.contentBlocks;
  }
  const images = [];
  if (raw.images !== undefined) {
    if (!Array.isArray(raw.images)) {
      throw new Error("Invalid bridge images");
    }
    for (const image of raw.images) {
      if (
        !isRecord(image) ||
        typeof image.data !== "string" ||
        typeof image.mimeType !== "string"
      ) {
        throw new Error("Invalid bridge image entry");
      }
      images.push({ data: image.data, mimeType: image.mimeType });
    }
  }
  if (raw.isError !== undefined && typeof raw.isError !== "boolean") {
    throw new Error("Invalid bridge isError flag");
  }
  return {
    ok: true,
    content: raw.content,
    ...(contentBlocks !== undefined ? { contentBlocks } : {}),
    images,
    ...(raw.isError !== undefined ? { isError: raw.isError } : {}),
  };
}

function buildToolCallContent(result) {
  if (result.contentBlocks !== undefined) {
    return result.contentBlocks;
  }
  const blocks = [];
  if (result.content !== "") {
    blocks.push({ type: "text", text: result.content });
  }
  for (const image of result.images ?? []) {
    blocks.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  return blocks;
}

function callBridge(env, request, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const finishReject = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const socket = createConnection({ host: env.host, port: env.port });
    const abort = () => {
      socket.destroy();
      finishReject(new Error("ACP dynamic tool call cancelled"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    socket.once("close", () => signal?.removeEventListener("abort", abort));
    if (signal?.aborted) {
      abort();
      return;
    }
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(
        `${JSON.stringify({
          ...request,
          threadId: env.threadId,
          token: env.token,
        })}\n`,
      );
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) return;
      const line = buffer.slice(0, newlineIndex);
      socket.end();
      try {
        finishResolve(parseBridgeResponse(JSON.parse(line)));
      } catch (error) {
        finishReject(error);
      }
    });
    socket.on("error", finishReject);
    socket.on("end", () => {
      if (!buffer.includes("\n")) {
        finishReject(
          new Error("ACP dynamic tool bridge closed without a response"),
        );
      }
    });
  });
}

function readProgressToken(params) {
  const meta = objectParams(objectParams(params)._meta).progressToken;
  return typeof meta === "string" || typeof meta === "number" ? meta : null;
}

function startProgressHeartbeat(args) {
  let progress = 0;
  const timer = setInterval(() => {
    progress += 1;
    writeJson({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: args.progressToken, progress },
    });
  }, args.intervalMs ?? TOOL_CALL_PROGRESS_INTERVAL_MS);
  return () => clearInterval(timer);
}

function parseJsonRpcMessage(raw) {
  if (!isRecord(raw)) return null;
  if (raw.id !== undefined && !isJsonRpcId(raw.id)) return null;
  if (raw.method !== undefined && typeof raw.method !== "string") return null;
  return {
    id: raw.id,
    method: raw.method,
    params: raw.params,
  };
}

async function handleRequest(env, message, pending) {
  if (message.method === CANCELLED_METHOD) {
    const params = objectParams(message.params);
    if (isJsonRpcId(params.requestId)) {
      pending.get(params.requestId)?.abort();
    }
    return;
  }
  if (message.id === undefined || message.method === undefined) {
    return;
  }

  switch (message.method) {
    case "initialize":
      writeResult(message.id, {
        protocolVersion:
          typeof objectParams(message.params).protocolVersion === "string"
            ? objectParams(message.params).protocolVersion
            : "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: "1.0.0" },
      });
      void callBridge(env, {
        kind: "initialized",
        toolCount: env.tools.length,
      }).catch((error) => {
        process.stderr.write(
          `bb-bridge MCP: failed to report initialize: ${
            error instanceof Error ? error.message : String(error)
          }\n`,
        );
      });
      return;

    case "tools/list":
      writeResult(message.id, {
        tools: env.listing.listed.map(listedShape),
      });
      return;

    case "tools/call": {
      if (pending.has(message.id)) return;
      const params = objectParams(message.params);
      const name = typeof params.name === "string" ? params.name : "";
      const rawArguments = params.arguments;
      const deferring = env.listing.deferred.length > 0;
      if (deferring && name === SEARCH_TOOL_NAME) {
        const found = searchDeferredTools(env.listing, rawArguments ?? {});
        writeResult(message.id, {
          content: [{ type: "text", text: found.text }],
          ...(found.isError ? { isError: true } : {}),
        });
        return;
      }
      let toolName = name;
      let toolArguments = isRecord(rawArguments) ? rawArguments : {};
      if (deferring && name === CALL_TOOL_NAME) {
        const proxied = readProxiedToolCall(rawArguments);
        const known =
          proxied.ok &&
          env.tools.some((candidate) => candidate.name === proxied.name);
        if (!known) {
          writeResult(message.id, {
            content: [
              {
                type: "text",
                text: proxied.ok
                  ? `No bb tool is named "${proxied.name}". Find tools with ${SEARCH_TOOL_NAME}.`
                  : proxied.error,
              },
            ],
            isError: true,
          });
          return;
        }
        toolName = proxied.name;
        toolArguments = proxied.arguments;
      }
      const tool = env.tools.find((candidate) => candidate.name === toolName);
      if (!tool) {
        writeError(message.id, -32602, `Unknown tool: ${name}`);
        return;
      }
      const controller = new AbortController();
      pending.set(message.id, controller);
      const progressToken = readProgressToken(message.params);
      const stopHeartbeat =
        progressToken === null
          ? () => {}
          : startProgressHeartbeat({
              intervalMs: env.progressIntervalMs,
              progressToken,
            });
      controller.signal.addEventListener("abort", stopHeartbeat, {
        once: true,
      });
      try {
        const result = await callBridge(
          env,
          {
            kind: "toolCall",
            arguments: toolArguments,
            callId: mcpToolCallId(tool.name),
            tool: tool.name,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (!result.ok) {
          writeResult(message.id, {
            content: [{ type: "text", text: result.error }],
            isError: true,
          });
          return;
        }
        writeResult(message.id, {
          content: buildToolCallContent(result),
          ...(result.isError ? { isError: true } : {}),
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        writeResult(message.id, {
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
          isError: true,
        });
      } finally {
        stopHeartbeat();
        controller.signal.removeEventListener("abort", stopHeartbeat);
        pending.delete(message.id);
      }
      return;
    }

    default:
      writeError(
        message.id,
        -32601,
        `Unsupported MCP method: ${message.method}`,
      );
  }
}

function readBoundedLines(args) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let pendingBytes = 0;
  let discarding = false;
  let discardedBytes = 0;

  function emit(line) {
    args.onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
  }

  args.input.on("data", (chunk) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    let start = 0;
    for (;;) {
      const newlineIndex = text.indexOf("\n", start);
      if (newlineIndex === -1) break;
      if (discarding) {
        discarding = false;
        args.onOverflow(discardedBytes);
        discardedBytes = 0;
      } else {
        emit(pending + text.slice(start, newlineIndex));
      }
      pending = "";
      pendingBytes = 0;
      start = newlineIndex + 1;
    }
    const tail = text.slice(start);
    const tailBytes = Buffer.byteLength(tail);
    if (discarding) {
      discardedBytes += tailBytes;
      return;
    }
    pending += tail;
    pendingBytes += tailBytes;
    if (pendingBytes > MAX_JSON_RPC_LINE_BYTES) {
      discarding = true;
      discardedBytes = pendingBytes;
      pending = "";
      pendingBytes = 0;
    }
  });

  args.input.on("end", () => {
    const remaining = decoder.end();
    if (!discarding && remaining.length > 0) {
      pending += remaining;
    }
    if (!discarding && pending.length > 0) {
      emit(pending);
    }
    pending = "";
    pendingBytes = 0;
    args.onClose();
  });
}

const env = readEnvironment();
const pending = new Map();

function abortPending() {
  for (const controller of pending.values()) controller.abort();
}

process.stdin.on("error", abortPending);

process.stdout.on("error", () => {
  abortPending();
  process.stdin.destroy();
});

readBoundedLines({
  input: process.stdin,
  onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    const message = parseJsonRpcMessage(parsed);
    if (message === null) return;
    void handleRequest(env, message, pending);
  },
  onOverflow(bytes) {
    process.stderr.write(`bb-bridge MCP: dropped a ${bytes}-byte stdin line\n`);
  },
  onClose: abortPending,
});
