import { createHash, randomBytes } from "node:crypto";
import { isLoopbackHostname } from "@bb/config/loopback";
import {
  createNodeBbSdk,
  createNodeWebsocketFactory,
  createRequestTimeoutFetch,
  DEFAULT_BB_REQUEST_TIMEOUT_MS,
  type BbSdk,
  type FetchImplementation,
} from "@bb/sdk";
import type { ExperimentalPluginRpcCaller } from "@get-bb/plugin-sdk";

export const PLUGIN_RPC_CALLER_HEADER = "x-bb-plugin-caller";

export type InProcessLoopbackFetch = (
  request: Request,
  env?: unknown,
) => Response | Promise<Response>;

export interface PluginRpcCallerCredential {
  readonly token: string;
  revoke(): void;
}

export type PluginRpcCallerResolution =
  | { ok: true; caller: ExperimentalPluginRpcCaller }
  | { ok: false };

export interface PluginRpcCallerRegistry {
  issue(pluginId: string): PluginRpcCallerCredential;
  resolve(token: string | undefined): PluginRpcCallerResolution;
}

const IN_PROCESS_LOOPBACK_ENV = Object.freeze({
  incoming: Object.freeze({
    socket: Object.freeze({
      remoteAddress: "127.0.0.1",
      remoteFamily: "IPv4",
    }),
  }),
});

const inProcessLoopbackFetches = new Map<string, InProcessLoopbackFetch>();

function parseOrigin(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  return parsed.origin;
}

function parseLoopbackOrigin(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  return isLoopbackHostname(parsed.hostname) ? parsed.origin : null;
}

export function registerInProcessLoopbackFetch(args: {
  baseUrl: string;
  fetch: InProcessLoopbackFetch;
}): () => void {
  const origin = parseLoopbackOrigin(args.baseUrl);
  if (origin === null) {
    throw new Error(
      `In-process loopback fetch requires an http(s) loopback baseUrl, received "${args.baseUrl}"`,
    );
  }
  inProcessLoopbackFetches.set(origin, args.fetch);
  return () => {
    if (inProcessLoopbackFetches.get(origin) === args.fetch) {
      inProcessLoopbackFetches.delete(origin);
    }
  };
}

function tokenKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createPluginRpcCallerRegistry(): PluginRpcCallerRegistry {
  const callers = new Map<string, string>();
  return {
    issue(pluginId) {
      const token = randomBytes(32).toString("base64url");
      const key = tokenKey(token);
      callers.set(key, pluginId);
      return {
        token,
        revoke() {
          callers.delete(key);
        },
      };
    },
    resolve(token) {
      if (token === undefined) return { ok: true, caller: { kind: "client" } };
      const pluginId = callers.get(tokenKey(token));
      return pluginId === undefined
        ? { ok: false }
        : { ok: true, caller: { kind: "plugin", pluginId } };
    },
  };
}

function isStreamingBody(body: BodyInit | null | undefined): boolean {
  if (body === null || body === undefined) return false;
  return (
    body instanceof ReadableStream ||
    (typeof body === "object" && Symbol.asyncIterator in body)
  );
}

function resolveRequestUrlString(input: RequestInfo | URL): string {
  if (input instanceof Request) return input.url;
  if (input instanceof URL) return input.href;
  return String(input);
}

async function dispatchInProcessRequest(
  handler: InProcessLoopbackFetch,
  request: Request,
  signal: AbortSignal | null | undefined,
): Promise<Response> {
  if (signal?.aborted) {
    throw signal.reason;
  }
  const responsePromise = Promise.resolve().then(() =>
    handler(request, IN_PROCESS_LOOPBACK_ENV),
  );
  if (signal === null || signal === undefined) {
    return responsePromise;
  }
  return await new Promise<Response>((resolve, reject) => {
    const handleAbort = (): void => {
      void responsePromise.then(
        (response) => {
          void response.body?.cancel(signal.reason).catch(() => undefined);
        },
        () => undefined,
      );
      reject(signal.reason);
    };
    signal.addEventListener("abort", handleAbort, { once: true });
    responsePromise.then(
      (response) => {
        signal.removeEventListener("abort", handleAbort);
        resolve(response);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", handleAbort);
        reject(error);
      },
    );
  });
}

function createPluginCallerBaseFetch(args: {
  baseUrl: string;
  token: string;
  inProcessFetch?: InProcessLoopbackFetch;
}): FetchImplementation {
  const expectedLoopbackOrigin = parseLoopbackOrigin(args.baseUrl);
  const explicitOrigin =
    args.inProcessFetch !== undefined ? parseOrigin(args.baseUrl) : null;

  return (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set(PLUGIN_RPC_CALLER_HEADER, args.token);

    const targetOrigin = parseOrigin(resolveRequestUrlString(input));
    let inProcessHandler: InProcessLoopbackFetch | undefined;
    if (args.inProcessFetch !== undefined) {
      if (explicitOrigin !== null && targetOrigin === explicitOrigin) {
        inProcessHandler = args.inProcessFetch;
      }
    } else if (
      expectedLoopbackOrigin !== null &&
      targetOrigin === expectedLoopbackOrigin
    ) {
      inProcessHandler = inProcessLoopbackFetches.get(expectedLoopbackOrigin);
    }

    if (inProcessHandler !== undefined) {
      headers.set("accept-encoding", "identity");
      const signal =
        init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const requestInit: RequestInit & { duplex?: "half" } = {
        ...init,
        headers,
      };
      if (isStreamingBody(init?.body) && requestInit.duplex === undefined) {
        requestInit.duplex = "half";
      }
      const request = new Request(input, requestInit);
      return dispatchInProcessRequest(inProcessHandler, request, signal);
    }

    return fetch(input, { ...init, headers });
  };
}

export function createPluginRpcCallerSdk(args: {
  baseUrl: string;
  token: string;
  inProcessFetch?: InProcessLoopbackFetch;
  timeoutMs?: number;
}): BbSdk {
  const timeoutFetch = createRequestTimeoutFetch({
    fetch: createPluginCallerBaseFetch(args),
    timeoutMs: args.timeoutMs ?? DEFAULT_BB_REQUEST_TIMEOUT_MS,
  });
  return createNodeBbSdk({
    baseUrl: args.baseUrl,
    fetch: timeoutFetch,
    websocket: createNodeWebsocketFactory({
      headers: () => ({ [PLUGIN_RPC_CALLER_HEADER]: args.token }),
    }),
  });
}
