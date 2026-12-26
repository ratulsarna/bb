import { Buffer } from "node:buffer";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { describe, expect, it } from "vitest";
import {
  apiJsonCompression,
  isSameMachineCompressionPeer,
  isSameMachineHttpPeer,
  LOOPBACK_API_RESPONSE_MAX_IDENTITY_BYTES,
} from "../../src/api-response-compression.js";
import { captureTrustedRemoteAddress } from "../../src/request-context.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

const LARGE_PAYLOAD = {
  rows: Array.from({ length: 200 }, (_, index) => ({
    id: `row-${index}`,
    title: `Thread ${index} with a reasonably long title for compression`,
  })),
};
const VERY_LARGE_PAYLOAD = {
  rows: Array.from({ length: 800 }, (_, index) => ({
    id: `row-${index}`,
    title: `Thread ${index} with a reasonably long title for compression across loopback`,
  })),
};
const SMALL_PAYLOAD = { ok: true };
const LARGE_HTML = `<!doctype html><html><body>${"<p>shell</p>".repeat(3_500)}</body></html>`;

function exactJsonPayload(targetBytes: number): { data: string } {
  const overhead = Buffer.byteLength('{"data":""}');
  return { data: "x".repeat(targetBytes - overhead) };
}

function createHarnessApp(): Hono {
  const app = new Hono();
  app.use("*", async (context, next) => {
    captureTrustedRemoteAddress(context);
    await next();
  });
  const compressResponse = compress();
  const compressLoopbackResponse = compress({
    threshold: LOOPBACK_API_RESPONSE_MAX_IDENTITY_BYTES + 1,
  });
  const compressApiJson = apiJsonCompression();
  app.use("*", (context, next) => {
    const middleware = isSameMachineCompressionPeer(context)
      ? compressLoopbackResponse
      : compressResponse;
    return middleware(context, async () => {
      await compressApiJson(context, next);
    });
  });
  app.get(
    "/",
    () =>
      new Response(LARGE_HTML, { headers: { "content-type": "text/html" } }),
  );
  app.get("/api/v1/large", (context) => context.json(LARGE_PAYLOAD));
  app.get("/api/v1/very-large", (context) => context.json(VERY_LARGE_PAYLOAD));
  app.get("/api/v1/boundary-32k", (context) =>
    context.json(exactJsonPayload(LOOPBACK_API_RESPONSE_MAX_IDENTITY_BYTES)),
  );
  app.get("/api/v1/boundary-32k-plus-1", (context) =>
    context.json(
      exactJsonPayload(LOOPBACK_API_RESPONSE_MAX_IDENTITY_BYTES + 1),
    ),
  );
  app.get("/api/v1/small", (context) => context.json(SMALL_PAYLOAD));
  app.get("/api/v1/plugins/demo/http/*", () => {
    let pushed = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pushed) {
          controller.close();
          return;
        }
        pushed = true;
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify(LARGE_PAYLOAD)),
        );
      },
    });
    return new Response(body, {
      headers: { "content-type": "application/json" },
    });
  });
  app.get("/internal/tool", (context) => context.json(LARGE_PAYLOAD));
  return app;
}

describe("API JSON compression", () => {
  it("sends Brotli with an exact Content-Length and Vary for large JSON", async () => {
    const app = createHarnessApp();
    const response = await app.request("/api/v1/large", {
      headers: { "accept-encoding": "gzip, deflate, br" },
    });
    expect(response.headers.get("content-encoding")).toBe("br");
    expect(response.headers.get("vary")).toBe("Accept-Encoding");
    expect(response.headers.get("content-type")).toContain("application/json");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get("content-length")).toBe(String(bytes.length));
    expect(JSON.parse(brotliDecompressSync(bytes).toString("utf8"))).toEqual(
      LARGE_PAYLOAD,
    );
  });

  it("falls back to gzip when Brotli is not accepted and honours q=0", async () => {
    const app = createHarnessApp();
    const gzipResponse = await app.request("/api/v1/large", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(gzipResponse.headers.get("content-encoding")).toBe("gzip");
    const gzipBytes = Buffer.from(await gzipResponse.arrayBuffer());
    expect(gzipResponse.headers.get("content-length")).toBe(
      String(gzipBytes.length),
    );
    expect(JSON.parse(gunzipSync(gzipBytes).toString("utf8"))).toEqual(
      LARGE_PAYLOAD,
    );

    const gzipPreferred = await app.request("/api/v1/large", {
      headers: { "accept-encoding": "br;q=0, gzip;q=1" },
    });
    expect(gzipPreferred.headers.get("content-encoding")).toBe("gzip");
  });

  it("leaves small JSON identity-encoded with a Content-Length", async () => {
    const app = createHarnessApp();
    const response = await app.request("/api/v1/small", {
      headers: { "accept-encoding": "gzip, br" },
    });
    expect(response.headers.has("content-encoding")).toBe(false);
    expect(response.headers.get("content-length")).toBe(
      String(JSON.stringify(SMALL_PAYLOAD).length),
    );
    expect(await response.json()).toEqual(SMALL_PAYLOAD);
  });

  it("does not buffer plugin http handlers or internal routes", async () => {
    const app = createHarnessApp();
    for (const path of [
      "/api/v1/plugins/demo/http/stream",
      "/api/v1/plugins/demo/http",
      "/internal/tool",
    ]) {
      const response = await app.request(path, {
        headers: { "accept-encoding": "gzip, br" },
      });
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(response.headers.has("content-length")).toBe(false);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(JSON.parse(gunzipSync(bytes).toString("utf8"))).toEqual(
        LARGE_PAYLOAD,
      );
    }
  });

  it("applies to the real app's API routes", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request("/api/v1/system/config", {
        headers: { "accept-encoding": "br, gzip" },
      });
      expect(response.status).toBe(200);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(response.headers.get("content-encoding")).toBe("br");
      expect(
        response.headers
          .get("vary")
          ?.split(",")
          .map((value) => value.trim()),
      ).toContain("Accept-Encoding");
      expect(response.headers.get("content-length")).toBe(String(bytes.length));
      expect(() =>
        JSON.parse(brotliDecompressSync(bytes).toString("utf8")),
      ).not.toThrow();
    });
  });

  it("identifies only unforwarded loopback addresses as same-machine HTTP peers", () => {
    expect(isSameMachineHttpPeer("127.0.0.1", false)).toBe(true);
    expect(isSameMachineHttpPeer("::1", false)).toBe(true);
    expect(isSameMachineHttpPeer("::ffff:127.0.0.1", false)).toBe(true);
    expect(isSameMachineHttpPeer("127.0.0.1", true)).toBe(false);
    expect(isSameMachineHttpPeer("192.168.1.42", false)).toBe(false);
    expect(isSameMachineHttpPeer(undefined, false)).toBe(false);
  });

  it("keeps <= 32 KB loopback JSON uncompressed, compresses > 32 KB loopback JSON with fast gzip, compresses large loopback HTML, and keeps Brotli for forwarded/remote peers", async () => {
    const app = createHarnessApp();

    for (const remoteAddress of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      const loopbackSmall = await app.fetch(
        new Request("http://127.0.0.1:3334/api/v1/large", {
          headers: { "accept-encoding": "br, gzip" },
        }),
        { incoming: { socket: { remoteAddress } } },
      );
      expect(loopbackSmall.headers.has("content-encoding")).toBe(false);
      expect(loopbackSmall.headers.has("vary")).toBe(false);
      expect(await loopbackSmall.json()).toEqual(LARGE_PAYLOAD);

      const loopbackBoundary = await app.fetch(
        new Request("http://127.0.0.1:3334/api/v1/boundary-32k", {
          headers: { "accept-encoding": "br, gzip" },
        }),
        { incoming: { socket: { remoteAddress } } },
      );
      expect(loopbackBoundary.headers.has("content-encoding")).toBe(false);
      expect(loopbackBoundary.headers.get("content-length")).toBe(
        String(LOOPBACK_API_RESPONSE_MAX_IDENTITY_BYTES),
      );

      const loopbackAboveBoundary = await app.fetch(
        new Request("http://127.0.0.1:3334/api/v1/boundary-32k-plus-1", {
          headers: { "accept-encoding": "br, gzip" },
        }),
        { incoming: { socket: { remoteAddress } } },
      );
      expect(loopbackAboveBoundary.headers.get("content-encoding")).toBe(
        "gzip",
      );
      expect(loopbackAboveBoundary.headers.get("vary")).toBe("Accept-Encoding");
      const aboveBytes = Buffer.from(await loopbackAboveBoundary.arrayBuffer());
      expect(loopbackAboveBoundary.headers.get("content-length")).toBe(
        String(aboveBytes.length),
      );
      expect(JSON.parse(gunzipSync(aboveBytes).toString("utf8"))).toEqual(
        exactJsonPayload(LOOPBACK_API_RESPONSE_MAX_IDENTITY_BYTES + 1),
      );

      const loopbackLarge = await app.fetch(
        new Request("http://127.0.0.1:3334/api/v1/very-large", {
          headers: { "accept-encoding": "br, gzip" },
        }),
        { incoming: { socket: { remoteAddress } } },
      );
      expect(loopbackLarge.headers.get("content-encoding")).toBe("gzip");
      expect(loopbackLarge.headers.get("vary")).toBe("Accept-Encoding");
      const largeBytes = Buffer.from(await loopbackLarge.arrayBuffer());
      expect(loopbackLarge.headers.get("content-length")).toBe(
        String(largeBytes.length),
      );
      expect(largeBytes.length).toBeLessThan(
        Buffer.byteLength(JSON.stringify(VERY_LARGE_PAYLOAD)) / 3,
      );
      expect(JSON.parse(gunzipSync(largeBytes).toString("utf8"))).toEqual(
        VERY_LARGE_PAYLOAD,
      );
    }

    const loopbackHtml = await app.fetch(
      new Request("http://127.0.0.1:3334/", {
        headers: { "accept-encoding": "br, gzip" },
      }),
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
    expect(loopbackHtml.headers.get("content-encoding")).toBe("gzip");
    const htmlBytes = Buffer.from(await loopbackHtml.arrayBuffer());
    expect(gunzipSync(htmlBytes).toString("utf8")).toBe(LARGE_HTML);

    const forwardedHeadersList: Array<Record<string, string>> = [
      {
        "accept-encoding": "br, gzip",
        "x-forwarded-for": "203.0.113.10",
      },
      {
        "accept-encoding": "br, gzip",
        forwarded: "for=203.0.113.10",
      },
      {
        "accept-encoding": "br, gzip",
        "x-bb-tunnel-marker": "tunnel-marker",
      },
    ];
    for (const headers of forwardedHeadersList) {
      for (const [path, payload] of [
        ["/api/v1/large", LARGE_PAYLOAD],
        ["/api/v1/very-large", VERY_LARGE_PAYLOAD],
      ] as const) {
        const forwardedResponse = await app.fetch(
          new Request(`http://127.0.0.1:3334${path}`, { headers }),
          { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
        );
        expect(forwardedResponse.headers.get("content-encoding")).toBe("br");
        const bytes = Buffer.from(await forwardedResponse.arrayBuffer());
        expect(
          JSON.parse(brotliDecompressSync(bytes).toString("utf8")),
        ).toEqual(payload);
      }
    }

    const remoteResponse = await app.fetch(
      new Request("http://192.168.1.42:3334/api/v1/very-large", {
        headers: { "accept-encoding": "br, gzip" },
      }),
      { incoming: { socket: { remoteAddress: "192.168.1.42" } } },
    );
    expect(remoteResponse.headers.get("content-encoding")).toBe("br");
    const remoteBytes = Buffer.from(await remoteResponse.arrayBuffer());
    expect(
      JSON.parse(brotliDecompressSync(remoteBytes).toString("utf8")),
    ).toEqual(VERY_LARGE_PAYLOAD);
  });

  it("serves <= 32 KB JSON uncompressed, > 32 KB JSON with gzip over real loopback HTTP, and Brotli when X-Forwarded-For is set", async () => {
    const server = await startTestServer();
    try {
      const smallLoopback = await fetch(`${server.baseUrl}/api/v1/projects`, {
        headers: {
          authorization: server.localAuthorization,
          "accept-encoding": "br, gzip",
        },
      });
      expect(smallLoopback.status).toBe(200);
      expect(smallLoopback.headers.has("content-encoding")).toBe(false);

      const largeLoopback = await fetch(
        `${server.baseUrl}/api/v1/system/config`,
        {
          headers: {
            authorization: server.localAuthorization,
            "accept-encoding": "br, gzip",
          },
        },
      );
      expect(largeLoopback.status).toBe(200);
      expect(largeLoopback.headers.get("content-encoding")).toBe("gzip");

      const forwarded = await fetch(`${server.baseUrl}/api/v1/system/config`, {
        headers: {
          authorization: server.localAuthorization,
          "accept-encoding": "br, gzip",
          "x-forwarded-for": "203.0.113.10",
        },
      });
      expect(forwarded.status).toBe(200);
      expect(forwarded.headers.get("content-encoding")).toBe("br");
    } finally {
      await server.close();
    }
  });
});
