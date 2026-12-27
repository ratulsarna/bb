import {
  buildHostDaemonWebSocketProtocols,
  HOST_DAEMON_PROTOCOL_VERSION,
} from "@bb/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  handleDaemonSessionResumeExpired,
  handleDaemonSessionSilent,
} from "../../src/internal/session-owner-side-effects.js";
import {
  createDaemonSocketEvents,
  validateDaemonWebSocket,
} from "../../src/ws/daemon-protocol.js";
import {
  createTestDaemonHostKey,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const HOST_ID = "host-log-safety";
const AUTHORIZATION = `Bearer ${createTestDaemonHostKey({ hostId: HOST_ID })}`;

interface CapturedLogEntry {
  level: string;
  message: string | undefined;
  payload: unknown;
}

function createSpyLogger() {
  const entries: CapturedLogEntry[] = [];
  const record =
    (level: string) =>
    (payload: unknown, message?: string): void => {
      entries.push({ level, message, payload });
    };
  return {
    entries,
    logger: {
      child: () => {
        throw new Error("unexpected child logger");
      },
      debug: record("debug"),
      error: record("error"),
      fatal: record("fatal"),
      info: record("info"),
      trace: record("trace"),
      warn: record("warn"),
    },
  };
}

function mockRawSocket() {
  return {
    close: vi.fn<(code?: number, reason?: string) => void>(),
    send: vi.fn<(data: string) => void>(),
  };
}

async function openSession(harness: TestAppHarness): Promise<string> {
  const response = await harness.app.request("/internal/session/open", {
    method: "POST",
    headers: {
      authorization: AUTHORIZATION,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      hostId: HOST_ID,
      instanceId: "instance-log-safety",
      hostName: "Log Safety Host",
      hasMachineCredential: false,
      platform: "linux",
      dataDir: "/tmp/host-log-safety",
      localApiPort: null,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      activeThreads: [],
      openThreadWork: [],
    }),
  });
  return z.object({ sessionId: z.string() }).parse(await response.json())
    .sessionId;
}

describe("daemon protocol and lease-expiry log payloads", () => {
  it("never serializes DaemonChannel or socket objects on resume, detach, or lease expiry", async () => {
    await withTestHarness(async (harness) => {
      const spy = createSpyLogger();
      const deps = {
        ...harness.deps,
        logger: spy.logger as unknown as TestAppHarness["deps"]["logger"],
      };
      const sessionId = await openSession(harness);
      const protocolHeader = buildHostDaemonWebSocketProtocols().join(",");

      const openTarget = await validateDaemonWebSocket(deps, {
        authorizationHeader: AUTHORIZATION,
        protocolHeader,
        resumeFrom: null,
        sessionId,
      });
      const openEvents = createDaemonSocketEvents(deps, openTarget);
      const firstSocket = mockRawSocket();
      openEvents.onOpen(firstSocket);

      const channel = deps.hub.getDaemonSessionSocket(sessionId);
      expect(channel).not.toBeNull();
      for (let i = 0; i < 16; i += 1) {
        channel?.send(
          JSON.stringify({ type: "buffer-fill", payload: "x".repeat(4096) }),
        );
      }

      openEvents.onClose(firstSocket, "");

      const resumeTarget = await validateDaemonWebSocket(deps, {
        authorizationHeader: AUTHORIZATION,
        protocolHeader,
        resumeFrom: "0",
        sessionId,
      });
      expect(resumeTarget.kind).toBe("resume");
      const resumeEvents = createDaemonSocketEvents(deps, resumeTarget);
      const secondSocket = mockRawSocket();
      resumeEvents.onOpen(secondSocket);

      resumeEvents.onClose(secondSocket, "");

      handleDaemonSessionResumeExpired(deps, { sessionId });
      handleDaemonSessionSilent(deps, { sessionId });

      const resumedLog = spy.entries.find(
        (entry) => entry.message === "Daemon WebSocket resumed its session",
      );
      expect(resumedLog).toBeDefined();
      expect(resumedLog?.payload).toEqual({
        hostId: HOST_ID,
        kind: "resume",
        resumeFrom: 0,
        sessionId,
      });

      const detachedLogs = spy.entries.filter(
        (entry) =>
          entry.message ===
          "Daemon WebSocket closed; holding its session for a reconnect",
      );
      expect(detachedLogs).toHaveLength(2);

      for (const entry of spy.entries) {
        if (typeof entry.payload === "object" && entry.payload !== null) {
          expect(entry.payload).not.toHaveProperty("channel");
          expect(entry.payload).not.toHaveProperty("socket");
          expect(entry.payload).not.toHaveProperty("sequencer");
          expect(JSON.stringify(entry.payload).length).toBeLessThan(512);
        }
      }
    });
  });
});
