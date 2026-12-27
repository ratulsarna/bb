import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket as NodeWebSocket } from "ws";
import { decodeFrame, encodeFrame, type Frame } from "@bb/tunnel-contract";
import { TunnelSession } from "../src/session.js";

class FakeTunnel extends EventEmitter {
  readonly readyState = 1;
  readonly frames: Frame[] = [];
  readonly terminate = vi.fn();

  send(data: Uint8Array): void {
    this.frames.push(decodeFrame(data));
  }
}

describe("tunnel origin websockets", () => {
  it("does not offer permessage-deflate on the loopback relay", async () => {
    const origin = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      perMessageDeflate: true,
    });
    await new Promise<void>((resolve) => origin.once("listening", resolve));
    const address = origin.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a TCP address");
    }
    const upgrades: IncomingMessage[] = [];
    origin.on("connection", (socket, request) => {
      upgrades.push(request);
      socket.send("x".repeat(64 * 1024));
    });
    const tunnel = new FakeTunnel();
    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      monotonicNow: () => 0,
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${address.port}`,
          publicOrigin: "https://share.example",
        },
      }),
    });
    session.start();
    try {
      tunnel.emit(
        "message",
        Buffer.from(
          encodeFrame({
            type: "open-ws",
            streamId: 1,
            path: "/ws",
            headers: [],
            protocols: [],
          }),
        ),
        true,
      );
      await vi.waitFor(() =>
        expect(tunnel.frames).toContainEqual(
          expect.objectContaining({ type: "ws-data", streamId: 1 }),
        ),
      );
      expect(upgrades).toHaveLength(1);
      expect(upgrades[0]?.headers["sec-websocket-extensions"]).toBe(undefined);
    } finally {
      session.dispose();
      for (const client of origin.clients) client.terminate();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
    }
  });

  it("preserves exact UTF-8 text and binary bytes across origin websocket relays", async () => {
    const origin = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
    });
    await new Promise<void>((resolve) => origin.once("listening", resolve));
    const address = origin.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a TCP address");
    }
    const textPayload = "hello 🌍 日本語 — line\n2";
    const binaryPayload = Uint8Array.from([0, 1, 127, 128, 254, 255]);
    origin.on("connection", (socket) => {
      socket.send(textPayload);
      socket.send(binaryPayload, { binary: true });
    });
    const tunnel = new FakeTunnel();
    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      monotonicNow: () => 0,
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${address.port}`,
          publicOrigin: "https://share.example",
        },
      }),
    });
    session.start();
    try {
      tunnel.emit(
        "message",
        Buffer.from(
          encodeFrame({
            type: "open-ws",
            streamId: 2,
            path: "/ws",
            headers: [],
            protocols: [],
          }),
        ),
        true,
      );
      await vi.waitFor(() =>
        expect(
          tunnel.frames.filter((f) => f.type === "ws-data" && f.streamId === 2),
        ).toHaveLength(2),
      );
      const dataFrames = tunnel.frames.filter(
        (f): f is Extract<Frame, { type: "ws-data" }> =>
          f.type === "ws-data" && f.streamId === 2,
      );
      expect(dataFrames[0]?.isBinary).toBe(false);
      expect(new TextDecoder().decode(dataFrames[0]?.data)).toBe(textPayload);
      expect(dataFrames[1]?.isBinary).toBe(true);
      expect(Array.from(dataFrames[1]?.data ?? [])).toEqual(
        Array.from(binaryPayload),
      );
    } finally {
      session.dispose();
      for (const client of origin.clients) client.terminate();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
    }
  });
});
