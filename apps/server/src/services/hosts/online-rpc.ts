import { hostCommandMayWake } from "./wake-policy.js";
import { isHostCleanupAllowed } from "./cleanup-context.js";
import { assertMachineLifecycleAdmission } from "../machines/lifecycle.js";
import {
  getHost,
  getLatestSessionForHost,
  getSessionById,
  getThread,
} from "@bb/db";
import { randomUUID } from "node:crypto";
import {
  hostDaemonSupportsEnvironmentCleanupInspection,
  type HostDaemonOnlineRpcResponseMessage,
  type HostDaemonOnlineRpcResultForCommand,
  type HostDaemonRetryableOnlineRpcCommand,
  parseHostDaemonRpcResultForCommand,
  type HostDaemonRpcCommand,
  type HostDaemonRpcResultForCommand,
} from "@bb/host-daemon-contract";
import { ApiError, HostConnectionLostApiError } from "../../errors.js";
import type { WorkSessionDeps } from "../../types.js";
import {
  HostOnlineRpcCancelledError,
  HostOnlineRpcConnectionLostError,
  HostOnlineRpcTimeoutError,
  HostOnlineRpcUnavailableError,
} from "../../ws/hub.js";
import { ensureHostSessionReadyForWork } from "./host-lifecycle.js";
import { inactiveHostUnavailableDetails } from "../lib/lifecycle-api-errors.js";
import { isHostDisconnectHidden } from "./host-disconnect-display.js";
import { LEASE_TIMEOUT_MS } from "../../constants.js";
import { traceTurnRpc } from "../system/turn-trace.js";

const HOST_DAEMON_REGISTRATION_WAIT_MS = 1_000;
export const HOST_DAEMON_RECONNECT_WAIT_MS = 1_500;

interface CallHostOnlineRpcArgs<TCommand extends HostDaemonRpcCommand> {
  command: TCommand;
  hostId: string;
  reconnectWaitMs?: number;
  signal?: AbortSignal;
  timeoutMs: number;
}

type PluginHostCallCommand = Extract<
  HostDaemonRpcCommand,
  { type: "plugin.host.call" }
>;

interface CallHostRetryableOnlineRpcArgs<
  TCommand extends HostDaemonRetryableOnlineRpcCommand,
> {
  command: TCommand;
  hostId: string;
  reconnectWaitMs?: number;
  signal?: AbortSignal;
  timeoutMs: number;
}

export function callHostOnlineRpc<TCommand extends HostDaemonRpcCommand>(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<TCommand>,
): Promise<HostDaemonRpcResultForCommand<TCommand>>;
export async function callHostOnlineRpc(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
): Promise<HostDaemonRpcResultForCommand> {
  await waitForReconnectingDaemon(deps, args);
  assertHostActiveForRead(deps, args);
  return callHostOnlineRpcWithRetry(deps, args, {
    retryOnTransportFailure: false,
    waitForTransportFailure: false,
  });
}

export function callHostOnlineRpcForWork<TCommand extends HostDaemonRpcCommand>(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<TCommand>,
): Promise<HostDaemonRpcResultForCommand<TCommand>>;
export async function callHostOnlineRpcForWork(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
): Promise<HostDaemonRpcResultForCommand> {
  await waitForReconnectingDaemon(deps, args);
  await prepareHostForWork(deps, args, false);
  return callHostOnlineRpcWithRetry(deps, args, {
    retryOnTransportFailure: false,
    waitForTransportFailure: false,
  });
}

export function callHostRetryableOnlineRpc<
  TCommand extends HostDaemonRetryableOnlineRpcCommand,
>(
  deps: WorkSessionDeps,
  args: CallHostRetryableOnlineRpcArgs<TCommand>,
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>>;
export async function callHostRetryableOnlineRpc(
  deps: WorkSessionDeps,
  args: CallHostRetryableOnlineRpcArgs<HostDaemonRetryableOnlineRpcCommand>,
): Promise<HostDaemonOnlineRpcResultForCommand> {
  await waitForReconnectingDaemon(deps, args);
  assertHostActiveForRead(deps, args);
  return callHostOnlineRpcWithRetry(deps, args, {
    retryOnTransportFailure: true,
    waitForTransportFailure: false,
  });
}

export async function callHostRetryablePluginHostCall(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<PluginHostCallCommand> & {
    retryCommand: (command: PluginHostCallCommand) => PluginHostCallCommand;
  },
): Promise<HostDaemonRpcResultForCommand<PluginHostCallCommand>> {
  await waitForReconnectingDaemon(deps, args);
  assertHostActiveForRead(deps, args);
  const { retryCommand, ...callArgs } = args;
  return callHostOnlineRpcWithRetry(deps, callArgs, {
    retryOnTransportFailure: true,
    waitForTransportFailure: false,
    retryCommand,
  });
}

export function callHostRetryableOnlineRpcForWork<
  TCommand extends HostDaemonRetryableOnlineRpcCommand,
>(
  deps: WorkSessionDeps,
  args: CallHostRetryableOnlineRpcArgs<TCommand>,
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>>;
export async function callHostRetryableOnlineRpcForWork(
  deps: WorkSessionDeps,
  args: CallHostRetryableOnlineRpcArgs<HostDaemonRetryableOnlineRpcCommand>,
): Promise<HostDaemonOnlineRpcResultForCommand> {
  await waitForReconnectingDaemon(deps, args);
  await prepareHostForWork(deps, args, true);
  return callHostOnlineRpcWithRetry(deps, args, {
    retryOnTransportFailure: true,
    waitForTransportFailure: true,
  });
}

function isCleanupRpc(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
): boolean {
  return (
    getHost(deps.db, args.hostId)?.phase === "removing" &&
    isHostCleanupAllowed(deps, args.hostId) &&
    (args.command.type === "plugin.host.call" ||
      (args.command.type === "environment.hook.run" &&
        args.command.kind === "teardown"))
  );
}

function assertHostActiveForRead(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
): void {
  if (
    isCleanupRpc(deps, args) ||
    args.command.type === "thread.stop" ||
    args.command.type === "thread.storage.delete" ||
    args.command.type === "environment.hook.cancel" ||
    args.command.type === "environment.inspect_cleanup" ||
    args.command.type === "plugin.host.cancel" ||
    args.command.type === "plugin.host.dispose"
  ) {
    return;
  }
  const host = getHost(deps.db, args.hostId);
  if (host !== null && host.phase !== "active") {
    const details = inactiveHostUnavailableDetails("disconnected", host);
    throw new ApiError(
      502,
      "host_unavailable",
      details.reason === "suspended"
        ? "Host is suspended"
        : "Host is not connected",
      { details, retryable: false },
    );
  }
}

async function prepareHostForWork(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
  retryOnTransportFailure: boolean,
): Promise<void> {
  if (isCleanupRpc(deps, args)) return;
  if (!hostCommandMayWake(args.command)) {
    assertHostActiveForRead(deps, args);
    return;
  }
  const host = getHost(deps.db, args.hostId);
  if (host?.phase === "suspended" || host?.phase === "resuming") {
    deps.logger.info(
      {
        hostId: args.hostId,
        commandType: args.command.type,
        ...("threadId" in args.command
          ? { threadId: args.command.threadId }
          : {}),
      },
      "Host command requested machine wake",
    );
  }
  await ensureHostSessionReadyForWork(deps, { hostId: args.hostId }).catch(
    async (error) => {
      if (!retryOnTransportFailure || !isHostUnavailableApiError(error)) {
        throw error;
      }
      await waitForRetryableHostRpcTransport(deps, args);
    },
  );
  assertMachineLifecycleAdmission(deps, args.hostId);
  if (
    (args.command.type === "thread.start" ||
      args.command.type === "turn.submit") &&
    getHost(deps.db, args.hostId)?.machineOperationId !== null &&
    !["active", "starting"].includes(
      getThread(deps.db, args.command.threadId)?.status ?? "",
    )
  ) {
    throw new ApiError(
      409,
      "machine_dispatch_interrupted",
      "This turn was interrupted while waiting for machine preservation; submit a new continuation turn",
    );
  }
}

async function callHostOnlineRpcWithRetry(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
  options: {
    retryOnTransportFailure: false;
    waitForTransportFailure: false;
  },
): Promise<HostDaemonRpcResultForCommand>;
async function callHostOnlineRpcWithRetry(
  deps: WorkSessionDeps,
  args: CallHostRetryableOnlineRpcArgs<HostDaemonRetryableOnlineRpcCommand>,
  options: {
    retryOnTransportFailure: true;
    waitForTransportFailure: boolean;
  },
): Promise<HostDaemonOnlineRpcResultForCommand>;
async function callHostOnlineRpcWithRetry(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<PluginHostCallCommand>,
  options: {
    retryOnTransportFailure: true;
    waitForTransportFailure: false;
    retryCommand: (command: PluginHostCallCommand) => PluginHostCallCommand;
  },
): Promise<HostDaemonRpcResultForCommand<PluginHostCallCommand>>;
async function callHostOnlineRpcWithRetry(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
  options: {
    retryOnTransportFailure: boolean;
    waitForTransportFailure: boolean;
    retryCommand?: (command: PluginHostCallCommand) => PluginHostCallCommand;
  },
): Promise<HostDaemonRpcResultForCommand> {
  const retryArgs = (): CallHostOnlineRpcArgs<HostDaemonRpcCommand> =>
    options.retryCommand !== undefined &&
    args.command.type === "plugin.host.call"
      ? { ...args, command: options.retryCommand(args.command) }
      : args;
  const timeoutRetryDeadline =
    options.retryOnTransportFailure && args.timeoutMs > 1
      ? Date.now() + args.timeoutMs
      : null;
  const firstAttemptArgs =
    timeoutRetryDeadline === null
      ? args
      : {
          ...args,
          timeoutMs: Math.max(1, Math.floor(args.timeoutMs / 2)),
        };
  const response = await requestHostOnlineRpcResponse(
    deps,
    firstAttemptArgs,
  ).catch(async (error) => {
    if (!options.retryOnTransportFailure) {
      throwOnlineRpcError(error);
    }
    if (error instanceof HostOnlineRpcUnavailableError) {
      if (
        !options.waitForTransportFailure ||
        !(error instanceof HostOnlineRpcConnectionLostError)
      ) {
        throwOnlineRpcError(error);
      }
      await waitForRetryableHostRpcTransport(deps, args);
      return requestHostOnlineRpcResponse(deps, retryArgs()).catch(
        (retryError) => {
          throwOnlineRpcError(retryError);
        },
      );
    }
    if (!(error instanceof HostOnlineRpcTimeoutError)) {
      throwOnlineRpcError(error);
    }
    if (!deps.hub.hasAttachedDaemonForHost(args.hostId)) {
      throwOnlineRpcError(new HostOnlineRpcUnavailableError());
    }
    const retryTimeoutMs =
      timeoutRetryDeadline === null ? 0 : timeoutRetryDeadline - Date.now();
    if (retryTimeoutMs <= 0) {
      throwOnlineRpcError(error);
    }
    return requestHostOnlineRpcResponse(deps, {
      ...retryArgs(),
      timeoutMs: retryTimeoutMs,
    }).catch((retryError) => {
      throwOnlineRpcError(retryError);
    });
  });

  if (!response.ok) {
    if (response.errorCode === "provider_process_exited") {
      reportProviderBridgeExit(deps, args, response.errorMessage);
    }
    throw new ApiError(502, response.errorCode, response.errorMessage, false);
  }

  if (response.commandType !== args.command.type) {
    throw new ApiError(
      500,
      "command_result_type_mismatch",
      `Host RPC ${response.requestId} completed with unexpected type ${response.commandType}`,
    );
  }

  return parseHostDaemonRpcResultForCommand(args.command, response.result);
}

function reportProviderBridgeExit(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
  message: string,
): void {
  const { command } = args;
  if (!("bridgeLaunch" in command)) return;
  const registration =
    "providerId" in command
      ? deps.providerRegistry.get(command.providerId)
      : deps.providerRegistry
          .list()
          .find(
            (candidate) => candidate.pluginId === command.bridgeLaunch.pluginId,
          );
  if (registration?.pluginId !== command.bridgeLaunch.pluginId) return;
  registration.reportBridgeFailure({
    hostId: args.hostId,
    operation: command.type,
    message,
  });
}

function boundedRemainingWaitMs(args: {
  since: number;
  now: number;
  windowMs: number;
  timeoutMs: number;
}): number {
  const remaining = args.since + args.windowMs - args.now;
  return Math.min(args.windowMs, args.timeoutMs, Math.max(0, remaining));
}

async function waitForReconnectingDaemon(
  deps: WorkSessionDeps,
  args: Pick<
    CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
    "hostId" | "reconnectWaitMs" | "signal" | "timeoutMs"
  >,
): Promise<void> {
  const connectionState = deps.hub.getDaemonConnectionState(args.hostId);
  if (connectionState === "connected") {
    return;
  }
  if (args.signal?.aborted) {
    throwOnlineRpcError(new HostOnlineRpcCancelledError());
  }
  const reconnectWindowMs = Math.max(
    0,
    args.reconnectWaitMs ?? HOST_DAEMON_RECONNECT_WAIT_MS,
  );
  if (reconnectWindowMs === 0 || args.timeoutMs <= 0) {
    return;
  }
  if (getHost(deps.db, args.hostId)?.phase !== "active") {
    return;
  }
  const now = Date.now();
  if (connectionState === "reconnecting") {
    const detachedAt = deps.hub.getDaemonDetachedAtForHost(args.hostId);
    const waitMs =
      detachedAt === null
        ? Math.min(reconnectWindowMs, args.timeoutMs)
        : boundedRemainingWaitMs({
            since: detachedAt,
            now,
            windowMs: reconnectWindowMs,
            timeoutMs: args.timeoutMs,
          });
    if (waitMs > 0) {
      await deps.hub.waitForAttachedDaemonForHost(
        args.hostId,
        waitMs,
        args.signal,
      );
      if (args.signal?.aborted) {
        throwOnlineRpcError(new HostOnlineRpcCancelledError());
      }
    }
    return;
  }

  const latestSession = getLatestSessionForHost(deps.db, {
    hostId: args.hostId,
  });
  if (latestSession === null) {
    return;
  }
  let waitMs = 0;
  if (
    latestSession.status === "active" &&
    latestSession.updatedAt + LEASE_TIMEOUT_MS > now
  ) {
    waitMs = Math.min(reconnectWindowMs, args.timeoutMs);
  } else if (
    isHostDisconnectHidden(latestSession, now) &&
    latestSession.closedAt !== null
  ) {
    waitMs = boundedRemainingWaitMs({
      since: latestSession.closedAt,
      now,
      windowMs: reconnectWindowMs,
      timeoutMs: args.timeoutMs,
    });
  }
  if (waitMs > 0) {
    await deps.hub.waitForDaemonForHost(args.hostId, waitMs, args.signal);
    if (args.signal?.aborted) {
      throwOnlineRpcError(new HostOnlineRpcCancelledError());
    }
  }
}

async function waitForRetryableHostRpcTransport(
  deps: WorkSessionDeps,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
): Promise<void> {
  const connectionState = deps.hub.getDaemonConnectionState(args.hostId);
  if (connectionState === "reconnecting") {
    await deps.hub.waitForAttachedDaemonForHost(
      args.hostId,
      HOST_DAEMON_REGISTRATION_WAIT_MS,
      args.signal,
    );
  } else if (connectionState === "disconnected") {
    await deps.hub.waitForDaemonForHost(
      args.hostId,
      HOST_DAEMON_REGISTRATION_WAIT_MS,
      args.signal,
    );
  }
  if (args.signal?.aborted) {
    throwOnlineRpcError(new HostOnlineRpcCancelledError());
  }
  await prepareHostForWork(deps, args, false);
}

export function isHostUnavailableApiError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 502 &&
    error.body.code === "host_unavailable"
  );
}

function requestHostOnlineRpcResponse(
  deps: Pick<WorkSessionDeps, "hub" | "db">,
  args: CallHostOnlineRpcArgs<HostDaemonRpcCommand>,
): Promise<HostDaemonOnlineRpcResponseMessage> {
  if (args.command.type === "environment.inspect_cleanup") {
    const sessionId = deps.hub.getDaemonSessionIdForHost(args.hostId);
    const session = sessionId ? getSessionById(deps.db, { sessionId }) : null;
    if (
      session &&
      !hostDaemonSupportsEnvironmentCleanupInspection(session.protocolVersion)
    )
      return Promise.reject(
        new ApiError(
          409,
          "environment_cleanup_upgrade_required",
          "Update this machine before recovering environment cleanup",
        ),
      );
  }
  return traceTurnRpc(args.command.type, () =>
    deps.hub.requestHostOnlineRpc({
      hostId: args.hostId,
      message: {
        type: "host-rpc.request",
        requestId: randomUUID(),
        command: args.command,
      },
      requireAttached: true,
      ...(args.signal ? { signal: args.signal } : {}),
      timeoutMs: args.timeoutMs,
    }),
  );
}

export function hostCommandTimeoutError(): ApiError {
  return new ApiError(
    504,
    "command_timeout",
    "Timed out waiting for command result",
  );
}

function throwOnlineRpcError(error: unknown): never {
  if (error instanceof HostOnlineRpcTimeoutError) {
    throw hostCommandTimeoutError();
  }

  if (error instanceof HostOnlineRpcCancelledError) {
    throw new ApiError(
      408,
      "request_cancelled",
      "Request was cancelled by the client",
      false,
    );
  }

  if (error instanceof HostOnlineRpcConnectionLostError) {
    throw new HostConnectionLostApiError();
  }

  if (error instanceof HostOnlineRpcUnavailableError) {
    throw new ApiError(502, "host_unavailable", "Host is not connected", false);
  }

  throw error;
}
