import type {
  HostDaemonBridgeLaunch,
  HostDaemonContributedEnvEntry,
  HostDaemonOnlineRpcResult,
} from "@bb/host-daemon-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import { resolveHostProviderEnv } from "../plugins/plugin-agent-contributions.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";

export type ProviderHealthResult = HostDaemonOnlineRpcResult<"provider.health">;

export const PROVIDER_HEALTH_READY_TTL_MS = 45_000;
export const PROVIDER_HEALTH_UNHEALTHY_TTL_MS = 5_000;
export const PROVIDER_HEALTH_CACHE_MAX_ENTRIES = 1_024;

interface ProviderHealthRequestArgs {
  cwd?: string;
  hostId: string;
  providerId: string;
}

interface InFlightHealthRequest {
  bridgeKey: string;
  hostId: string;
  promise: Promise<ProviderHealthResult>;
  providerId: string;
  revision: number;
  sessionId: string | null;
}

interface SettledHealthEntry {
  expiresAt: number;
  hostId: string;
  providerId: string;
  result: ProviderHealthResult;
}

interface ProviderHealthCacheState {
  generation: number;
  hostGenerations: Map<string, number>;
  inFlight: Map<string, InFlightHealthRequest>;
  providerGenerations: Map<string, number>;
  settled: Map<string, SettledHealthEntry>;
  subscribedHubs: WeakSet<object>;
}

const stateByRegistry = new WeakMap<
  ProviderRegistryService,
  ProviderHealthCacheState
>();

function cacheState(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
): ProviderHealthCacheState {
  let state = stateByRegistry.get(deps.providerRegistry);
  if (state === undefined) {
    state = {
      generation: 0,
      hostGenerations: new Map(),
      inFlight: new Map(),
      providerGenerations: new Map(),
      settled: new Map(),
      subscribedHubs: new WeakSet(),
    };
    stateByRegistry.set(deps.providerRegistry, state);
  }
  return state;
}

function providerScopeKey(hostId: string, providerId: string): string {
  return `${hostId}\0${providerId}`;
}

function requestKey(args: ProviderHealthRequestArgs): string {
  return JSON.stringify([args.hostId, args.providerId, args.cwd ?? null]);
}

function settledCacheKey(args: {
  bridgeKey: string;
  contributedEnv: readonly HostDaemonContributedEnvEntry[];
  cwd?: string;
  hostId: string;
  providerId: string;
  revision: number;
  sessionId: string | null;
}): string {
  return JSON.stringify([
    args.hostId,
    args.providerId,
    args.cwd ?? null,
    args.revision,
    args.sessionId,
    args.bridgeKey,
    args.contributedEnv.map((entry) => [entry.name, entry.value]),
  ]);
}

function resultTtlMs(result: ProviderHealthResult): number {
  return result.supported && result.health.status === "ready"
    ? PROVIDER_HEALTH_READY_TTL_MS
    : PROVIDER_HEALTH_UNHEALTHY_TTL_MS;
}

function invalidateAllInState(state: ProviderHealthCacheState): void {
  state.generation += 1;
  state.settled.clear();
  state.inFlight.clear();
}

function invalidateHostInState(
  state: ProviderHealthCacheState,
  hostId: string,
): void {
  state.hostGenerations.set(
    hostId,
    (state.hostGenerations.get(hostId) ?? 0) + 1,
  );
  for (const [key, entry] of state.settled) {
    if (entry.hostId === hostId) state.settled.delete(key);
  }
  for (const [key, entry] of state.inFlight) {
    if (entry.hostId === hostId) state.inFlight.delete(key);
  }
}

function invalidateProviderInState(
  state: ProviderHealthCacheState,
  hostId: string,
  providerId: string,
): void {
  const scopeKey = providerScopeKey(hostId, providerId);
  state.providerGenerations.set(
    scopeKey,
    (state.providerGenerations.get(scopeKey) ?? 0) + 1,
  );
  for (const [key, entry] of state.settled) {
    if (entry.hostId === hostId && entry.providerId === providerId) {
      state.settled.delete(key);
    }
  }
  for (const [key, entry] of state.inFlight) {
    if (entry.hostId === hostId && entry.providerId === providerId) {
      state.inFlight.delete(key);
    }
  }
}

function ensureHubInvalidationSubscription(
  deps: Pick<LoggedWorkSessionDeps, "hub" | "providerRegistry">,
  state: ProviderHealthCacheState,
): void {
  if (state.subscribedHubs.has(deps.hub)) return;
  state.subscribedHubs.add(deps.hub);
  deps.hub.onChangedMessage((message) => {
    if (
      message.entity === "host" &&
      message.changes.some(
        (change) =>
          change === "host-connected" ||
          change === "host-disconnected" ||
          change === "provider-cli-status-changed" ||
          change === "provider-cli-install-jobs-changed",
      )
    ) {
      if (message.id === undefined) {
        invalidateAllInState(state);
      } else {
        invalidateHostInState(state, message.id);
      }
      return;
    }
    if (
      message.entity === "system" &&
      message.changes.some(
        (change) =>
          change === "config-changed" ||
          change === "plugins-changed" ||
          change === "provider-registrations-changed",
      )
    ) {
      invalidateAllInState(state);
    }
  });
}

function pruneAndStoreSettled(
  state: ProviderHealthCacheState,
  key: string,
  entry: SettledHealthEntry,
  nowMs: number,
): void {
  for (const [existingKey, existingEntry] of state.settled) {
    if (existingEntry.expiresAt <= nowMs) {
      state.settled.delete(existingKey);
    }
  }
  state.settled.delete(key);
  while (state.settled.size >= PROVIDER_HEALTH_CACHE_MAX_ENTRIES) {
    const oldest = state.settled.keys().next();
    if (oldest.done) break;
    state.settled.delete(oldest.value);
  }
  state.settled.set(key, entry);
}

export function invalidateProviderHealth(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  args: { hostId: string; providerId?: string },
): void {
  const state = stateByRegistry.get(deps.providerRegistry);
  if (state === undefined) return;
  if (args.providerId === undefined) {
    invalidateHostInState(state, args.hostId);
    return;
  }
  invalidateProviderInState(state, args.hostId, args.providerId);
}

export function invalidateProviderHealthForHost(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  hostId: string,
): void {
  invalidateProviderHealth(deps, { hostId });
}

export function invalidateAllProviderHealth(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
): void {
  const state = stateByRegistry.get(deps.providerRegistry);
  if (state === undefined) return;
  invalidateAllInState(state);
}

export function findProviderHealthRequest(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  args: ProviderHealthRequestArgs,
): Promise<ProviderHealthResult> | undefined {
  return cacheState(deps).inFlight.get(requestKey(args))?.promise;
}

export function requestProviderHealth(
  deps: LoggedWorkSessionDeps,
  args: ProviderHealthRequestArgs & {
    bridgeLaunch: HostDaemonBridgeLaunch;
    forceRefresh?: boolean;
    timeoutMs: number;
  },
): Promise<ProviderHealthResult> {
  const state = cacheState(deps);
  ensureHubInvalidationSubscription(deps, state);
  const key = requestKey(args);
  const bridgeKey = JSON.stringify(args.bridgeLaunch);
  const revision = deps.providerRegistry.getRegistrationRevision();
  const sessionId = deps.hub.getDaemonSessionIdForHost(args.hostId);
  const forceRefresh = args.forceRefresh === true;

  if (!forceRefresh) {
    const existing = state.inFlight.get(key);
    if (
      existing !== undefined &&
      existing.bridgeKey === bridgeKey &&
      existing.revision === revision &&
      existing.sessionId === sessionId
    ) {
      return existing.promise;
    }
  } else {
    state.inFlight.delete(key);
  }

  const startGlobalGeneration = state.generation;
  const startHostGeneration = state.hostGenerations.get(args.hostId) ?? 0;
  const scopeKey = providerScopeKey(args.hostId, args.providerId);
  const startProviderGeneration = state.providerGenerations.get(scopeKey) ?? 0;

  let entry!: InFlightHealthRequest;
  const promise = resolveHostProviderEnv(args.hostId, args.providerId)
    .then(async (contributedEnv) => {
      const cacheKey = settledCacheKey({
        bridgeKey,
        contributedEnv,
        cwd: args.cwd,
        hostId: args.hostId,
        providerId: args.providerId,
        revision,
        sessionId,
      });
      if (!forceRefresh) {
        const cached = state.settled.get(cacheKey);
        if (cached !== undefined) {
          if (cached.expiresAt > Date.now()) {
            return cached.result;
          }
          state.settled.delete(cacheKey);
        }
      }
      const result = await callHostRetryableOnlineRpc(deps, {
        hostId: args.hostId,
        timeoutMs: args.timeoutMs,
        command: {
          type: "provider.health",
          providerId: args.providerId,
          bridgeLaunch: args.bridgeLaunch,
          ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
          contributedEnv,
        },
      });
      if (
        state.generation === startGlobalGeneration &&
        (state.hostGenerations.get(args.hostId) ?? 0) === startHostGeneration &&
        (state.providerGenerations.get(scopeKey) ?? 0) ===
          startProviderGeneration &&
        deps.hub.getDaemonSessionIdForHost(args.hostId) === sessionId &&
        deps.providerRegistry.getRegistrationRevision() === revision
      ) {
        const settledAt = Date.now();
        pruneAndStoreSettled(
          state,
          cacheKey,
          {
            hostId: args.hostId,
            providerId: args.providerId,
            result,
            expiresAt: settledAt + resultTtlMs(result),
          },
          settledAt,
        );
      }
      return result;
    })
    .finally(() => {
      if (state.inFlight.get(key) === entry) {
        state.inFlight.delete(key);
      }
    });

  entry = {
    bridgeKey,
    hostId: args.hostId,
    promise,
    providerId: args.providerId,
    revision,
    sessionId,
  };
  state.inFlight.set(key, entry);
  return promise;
}
