import type { CliConfig } from "@bb/config/cli";
import {
  createHostDaemonLocalClient,
  DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST,
} from "@bb/host-daemon-contract";
import { createGuideArea } from "./areas/guide.js";
import { createBbSdk, type BbSdk, type BbSdkAreas } from "./core.js";
import {
  createNodeTransport,
  resolveCliConfig,
  type CreateNodeTransportArgs,
} from "./node-transport.js";
import {
  createRequestTimeoutFetch,
  DEFAULT_BB_REQUEST_TIMEOUT_MS,
  type FetchImplementation,
} from "./response.js";
import { createHttpTransport } from "./transport-http.js";
import type { BbSdkContext, BbSdkTransport } from "./transport.js";

export type { CreateNodeTransportArgs };
export { createNodeTransport };

export interface CreateNodeBbSdkArgs extends CreateNodeTransportArgs {
  context?: BbSdkContext;
}

export interface FetchLocalHostIdArgs {
  cliConfig?: CliConfig;
  hostDaemonUrl?: string;
}

export function createNodeBbSdk(args: CreateNodeBbSdkArgs = {}): BbSdk {
  return createBbSdk({
    context: args.context,
    guide: createGuideArea(),
    transport: createNodeTransport(args),
  });
}

export async function fetchLocalHostId(
  args: FetchLocalHostIdArgs = {},
): Promise<string | null> {
  try {
    const hostDaemonUrl =
      args.hostDaemonUrl ??
      `http://${DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST}:${resolveCliConfig(args.cliConfig).BB_HOST_DAEMON_PORT}`;
    const client = createHostDaemonLocalClient(hostDaemonUrl);
    const response = await client.status.$get();
    if (!response.ok) {
      return null;
    }
    const body = await response.json();
    return body.hostId;
  } catch {
    return null;
  }
}

export {
  createBbSdk,
  createHttpTransport,
  createRequestTimeoutFetch,
  DEFAULT_BB_REQUEST_TIMEOUT_MS,
};
export { BbHttpError } from "./http-error.js";
export { BbRequestTimeoutError } from "./response.js";
export {
  createDpopProof,
  normalizeDpopHtu,
  type DpopPublicJwk,
  type DpopSigner,
} from "./dpop.js";
export {
  createNodeDpopSigner,
  dpopPrivateJwkSchema,
  generateDpopPrivateJwk,
  type DpopPrivateJwk,
} from "./node-dpop.js";
export {
  createNodeWebsocketFactory,
  type CreateNodeWebsocketFactoryArgs,
} from "./node-websocket.js";
export {
  pluginMutationResponseSchema,
  type PluginMutationResponse,
} from "./areas/plugins.js";
export { createBuiltinPlanCommandTextInput } from "./core.js";
export { createGuideArea } from "./areas/guide.js";
export { createRetiredEnvironmentMembers } from "./areas/retired-environment-members.js";
export {
  DEFAULT_THREAD_WAIT_TIMEOUT_MS,
  ThreadWaitTimeoutError,
  ThreadWaitUnreachableError,
} from "./areas/threads.js";
export type {
  BbSdk,
  BbSdkAreas,
  BbSdkContext,
  BbSdkTransport,
  FetchImplementation,
};
export type * from "./areas/skills.js";
export type {
  BbRealtimeSocket,
  BbRealtimeSocketFactory,
  BbRealtimeSocketMessageEvent,
} from "./transport.js";
export type { BbHttpErrorArgs } from "./http-error.js";
export type * from "./public-types.js";
