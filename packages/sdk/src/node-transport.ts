import { homedir } from "node:os";
import { loadCliConfig, type CliConfig } from "@bb/config/cli";
import { readLocalAccessTokenSync } from "@bb/config/local-access-token";
import { isLoopbackHostname } from "@bb/config/loopback";
import { parseDataDirEnvValue, resolveProdDataDir } from "@bb/config/runtime";
import { createNodeWebsocketFactory } from "./node-websocket.js";
import {
  createRequestTimeoutFetch,
  DEFAULT_BB_REQUEST_TIMEOUT_MS,
  type FetchImplementation,
} from "./response.js";
import { createHttpTransport } from "./transport-http.js";
import type { BbRealtimeSocketFactory, BbSdkTransport } from "./transport.js";

export interface CreateNodeTransportArgs {
  baseUrl?: string;
  cliConfig?: CliConfig;
  fetch?: FetchImplementation;
  realtimeUrl?: string;
  timeoutMs?: number;
  websocket?: BbRealtimeSocketFactory;
}

export function resolveCliConfig(cliConfig?: CliConfig): CliConfig {
  return cliConfig ?? loadCliConfig();
}

function localServerAuthorization(url: string): string | null {
  if (!URL.canParse(url) || !isLoopbackHostname(new URL(url).hostname)) {
    return null;
  }
  const homeDir = homedir();
  const configured = process.env.BB_DATA_DIR?.trim();
  const dataDir =
    configured === undefined || configured.length === 0
      ? resolveProdDataDir({ homeDir })
      : parseDataDirEnvValue({ homeDir, rawDataDir: configured });
  const token = readLocalAccessTokenSync(dataDir);
  return token === null ? null : `Bearer ${token}`;
}

function withLocalServerAuthorization(
  fetchImpl: FetchImplementation,
): FetchImplementation {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("authorization")) {
      const authorization = localServerAuthorization(
        input instanceof Request ? input.url : String(input),
      );
      if (authorization !== null) headers.set("authorization", authorization);
    }
    return fetchImpl(input, { ...init, headers });
  };
}

export function createNodeTransport(
  args: CreateNodeTransportArgs = {},
): BbSdkTransport {
  return createHttpTransport({
    baseUrl: args.baseUrl ?? resolveCliConfig(args.cliConfig).BB_SERVER_URL,
    fetch:
      args.fetch ??
      withLocalServerAuthorization(
        createRequestTimeoutFetch({
          timeoutMs: args.timeoutMs ?? DEFAULT_BB_REQUEST_TIMEOUT_MS,
        }),
      ),
    realtimeUrl: args.realtimeUrl,
    runtime: "node",
    websocket:
      args.websocket ??
      createNodeWebsocketFactory({
        headers: (url): Record<string, string> => {
          const authorization = localServerAuthorization(url);
          return authorization === null ? {} : { authorization };
        },
      }),
  });
}
