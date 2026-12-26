import type { ProviderHealth } from "@bb/host-daemon-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import { describe, expect, it, vi } from "vitest";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { resolveBridgeLaunchForProviderId } from "../../src/services/system/provider-bridge-launch.js";
import {
  invalidateAllProviderHealth,
  invalidateProviderHealth,
  invalidateProviderHealthForHost,
  PROVIDER_HEALTH_READY_TTL_MS,
  PROVIDER_HEALTH_UNHEALTHY_TTL_MS,
  requestProviderHealth,
} from "../../src/services/system/provider-health-requests.js";
import { forgetHostDerivedState } from "../../src/services/system/provider-installations.js";
import { getProviderStates } from "../../src/services/system/provider-states.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { seedHostSession, seedSession } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

function healthResult(
  providerId: string,
  status: ProviderHealth["status"] = "ready",
): HostRpcHandlerResult {
  return {
    ok: true,
    result: {
      supported: true,
      health: {
        status,
        statusMessage: null,
        accountEmail: status === "ready" ? `${providerId}@example.com` : null,
        planLabel: null,
        installedVersion: status === "not_installed" ? null : "1.0.0",
        minimumSupportedVersion: null,
        canInstall: status === "not_installed",
        canUpdate: false,
        loginCommand: status === "unauthenticated" ? "claude /login" : null,
      },
    },
  };
}

describe("requestProviderHealth caching and invalidation", () => {
  it("caches ready health for the ready TTL and deduplicates concurrent callers", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps);
        const bridgeLaunch = resolveBridgeLaunchForProviderId(
          harness.deps,
          "claude-code",
        );
        if (bridgeLaunch === null) throw new Error("Missing bridgeLaunch");
        const firstProbe = createDeferredPromise<HostRpcHandlerResult>();
        let calls = 0;
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            if (request.command.type !== "provider.health") {
              throw new Error(`Unexpected command ${request.command.type}`);
            }
            calls += 1;
            return calls === 1
              ? firstProbe.promise
              : healthResult("claude-code", "ready");
          },
        });

        const reqA = requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        const reqB = requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(calls).toBe(0);
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).toBe(1);
        firstProbe.resolve(healthResult("claude-code", "ready"));
        const [resA, resB] = await Promise.all([reqA, reqB]);
        expect(resA).toEqual(resB);
        expect(calls).toBe(1);

        await vi.advanceTimersByTimeAsync(PROVIDER_HEALTH_READY_TTL_MS - 1);
        const warm = await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(warm).toEqual(resA);
        expect(calls).toBe(1);

        await vi.advanceTimersByTimeAsync(1);
        await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(calls).toBe(2);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses a shorter TTL for unhealthy states and never caches RPC failures", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps);
        const bridgeLaunch = resolveBridgeLaunchForProviderId(
          harness.deps,
          "claude-code",
        );
        if (bridgeLaunch === null) throw new Error("Missing bridgeLaunch");
        let mode: "error" | "unauthenticated" | "ready" = "error";
        let calls = 0;
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            if (request.command.type !== "provider.health") {
              throw new Error(`Unexpected command ${request.command.type}`);
            }
            calls += 1;
            if (mode === "error") {
              return {
                ok: false,
                errorCode: "command_failed",
                errorMessage: "temporary probe failure",
              };
            }
            return healthResult("claude-code", mode);
          },
        });

        await expect(
          requestProviderHealth(harness.deps, {
            hostId: host.id,
            providerId: "claude-code",
            bridgeLaunch,
            timeoutMs: 10_000,
          }),
        ).rejects.toThrow();
        expect(calls).toBe(1);

        mode = "unauthenticated";
        const unauth = await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(unauth.supported && unauth.health.status).toBe(
          "unauthenticated",
        );
        expect(calls).toBe(2);

        mode = "ready";
        await vi.advanceTimersByTimeAsync(PROVIDER_HEALTH_UNHEALTHY_TTL_MS - 1);
        const stillUnauth = await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(stillUnauth.supported && stillUnauth.health.status).toBe(
          "unauthenticated",
        );
        expect(calls).toBe(2);

        await vi.advanceTimersByTimeAsync(1);
        const recovered = await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(recovered.supported && recovered.health.status).toBe("ready");
        expect(calls).toBe(3);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("bypasses the cache immediately on forceRefresh", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      let status: ProviderHealth["status"] = "unauthenticated";
      let calls = 0;
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected command ${request.command.type}`);
          }
          if (request.command.providerId === "claude-code") calls += 1;
          return healthResult(
            request.command.providerId,
            request.command.providerId === "claude-code" ? status : "ready",
          );
        },
      });

      const first = await getProviderStates(harness.deps, {
        hostId: host.id,
        providerId: "claude-code",
      });
      expect(first.providers[0]?.status).toBe("unauthenticated");
      expect(calls).toBe(1);

      status = "ready";
      const cached = await getProviderStates(harness.deps, {
        hostId: host.id,
        providerId: "claude-code",
      });
      expect(cached.providers[0]?.status).toBe("unauthenticated");
      expect(calls).toBe(1);

      const refreshed = await getProviderStates(
        harness.deps,
        { hostId: host.id, providerId: "claude-code" },
        { forceRefresh: true },
      );
      expect(refreshed.providers[0]?.status).toBe("ready");
      expect(calls).toBe(2);
    });
  });

  it("invalidates cached health on host reconnect, config/plugin events, and explicit invalidation", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const bridgeLaunch = resolveBridgeLaunchForProviderId(
        harness.deps,
        "claude-code",
      );
      if (bridgeLaunch === null) throw new Error("Missing bridgeLaunch");
      let calls = 0;
      const attachResponder = (sessionId: string) =>
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId,
          handle: (request) => {
            if (request.command.type !== "provider.health") {
              throw new Error(`Unexpected command ${request.command.type}`);
            }
            calls += 1;
            return healthResult("claude-code", "ready");
          },
        });
      attachResponder(session.id);

      const probe = () =>
        requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });

      await probe();
      await probe();
      expect(calls).toBe(1);

      harness.hub.notifyHost(host.id, ["provider-cli-status-changed"]);
      await probe();
      expect(calls).toBe(2);

      harness.hub.notifySystem(["config-changed"]);
      await probe();
      expect(calls).toBe(3);

      harness.hub.notifySystem(["plugins-changed"]);
      await probe();
      expect(calls).toBe(4);

      forgetHostDerivedState(harness.deps, host.id);
      await probe();
      expect(calls).toBe(5);

      invalidateProviderHealth(harness.deps, {
        hostId: host.id,
        providerId: "claude-code",
      });
      await probe();
      expect(calls).toBe(6);

      invalidateAllProviderHealth(harness.deps);
      await probe();
      expect(calls).toBe(7);

      harness.hub.unregisterDaemon(session.id);
      const nextSession = seedSession(harness.deps, host.id);
      attachResponder(nextSession.id);
      harness.hub.notifyHost(host.id, ["host-connected"]);
      await probe();
      expect(calls).toBe(8);
    });
  });

  it("invalidates immediately after CLI installation and does not cache a stale in-flight probe", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const bridgeLaunch = resolveBridgeLaunchForProviderId(
        harness.deps,
        "claude-code",
      );
      if (bridgeLaunch === null) throw new Error("Missing bridgeLaunch");
      const slowOldProbe = createDeferredPromise<HostRpcHandlerResult>();
      let healthCalls = 0;
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            healthCalls += 1;
            return healthCalls === 1
              ? slowOldProbe.promise
              : healthResult("claude-code", "ready");
          }
          if (request.command.type === "provider.installation.run") {
            return {
              ok: true,
              result: {
                events: [
                  {
                    type: "completed",
                    provider: request.command.providerId,
                    exitCode: 0,
                    signal: null,
                    success: true,
                  },
                ],
              },
            };
          }
          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const inFlight = requestProviderHealth(harness.deps, {
        hostId: host.id,
        providerId: "claude-code",
        bridgeLaunch,
        timeoutMs: 10_000,
      });
      await vi.waitFor(() => expect(healthCalls).toBe(1));

      const install = await harness.app.request(
        `/api/v1/hosts/${host.id}/provider-clis/install`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "claude-code",
            actionKind: "install",
          }),
        },
      );
      expect(install.status).toBe(200);

      slowOldProbe.resolve(healthResult("claude-code", "not_installed"));
      await inFlight;

      const afterInstall = await requestProviderHealth(harness.deps, {
        hostId: host.id,
        providerId: "claude-code",
        bridgeLaunch,
        timeoutMs: 10_000,
      });
      expect(afterInstall.supported && afterInstall.health.status).toBe(
        "ready",
      );
      expect(healthCalls).toBe(2);

      invalidateProviderHealthForHost(harness.deps, host.id);
      await requestProviderHealth(harness.deps, {
        hostId: host.id,
        providerId: "claude-code",
        bridgeLaunch,
        timeoutMs: 10_000,
      });
      expect(healthCalls).toBe(3);
    });
  });

  it("misses cache when contributed provider env changes", async () => {
    await withTestHarness(async (harness) => {
      let token = "account-a";
      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({ success: false, contentItems: [] }),
        resolveMention: async () => ({ ok: false, error: "unused" }),
        resolveProviderEnv: async ({ providerId }) => ({
          entries:
            providerId === "claude-code"
              ? [
                  {
                    name: "ANTHROPIC_AUTH_TOKEN",
                    value: token,
                    source: { plugin: "accounts" },
                    reason: "account switch",
                    recordValue: false,
                  },
                ]
              : [],
        }),
      });
      try {
        const { host, session } = seedHostSession(harness.deps);
        const bridgeLaunch = resolveBridgeLaunchForProviderId(
          harness.deps,
          "claude-code",
        );
        if (bridgeLaunch === null) throw new Error("Missing bridgeLaunch");
        let calls = 0;
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            if (request.command.type !== "provider.health") {
              throw new Error(`Unexpected command ${request.command.type}`);
            }
            calls += 1;
            return healthResult("claude-code", "ready");
          },
        });

        await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(calls).toBe(1);

        token = "account-b";
        await requestProviderHealth(harness.deps, {
          hostId: host.id,
          providerId: "claude-code",
          bridgeLaunch,
          timeoutMs: 10_000,
        });
        expect(calls).toBe(2);
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });
});
