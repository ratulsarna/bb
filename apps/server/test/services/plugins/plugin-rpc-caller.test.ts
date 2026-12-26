import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setExperiments, setRequireSignIn } from "@bb/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  BbHttpError,
  BbRequestTimeoutError,
  DEFAULT_BB_REQUEST_TIMEOUT_MS,
} from "@bb/sdk";
import {
  createPluginRpcCallerSdk,
  PLUGIN_RPC_CALLER_HEADER,
  registerInProcessLoopbackFetch,
} from "../../../src/services/plugins/plugin-rpc-caller.js";
import { withTestHarness } from "../../helpers/test-app.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the request timeout when a callRpc caller passes its own signal", async () => {
  const elapsed = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(elapsed.signal);
  vi.stubGlobal(
    "fetch",
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const sdk = createPluginRpcCallerSdk({
    baseUrl: "http://127.0.0.1:9",
    token: "caller-token",
  });

  const call = sdk.plugins.callRpc({
    pluginId: "slow",
    method: "wait",
    input: null,
    outputSchema: z.null(),
    signal: new AbortController().signal,
  });
  await vi.waitFor(() =>
    expect(timeout).toHaveBeenCalledWith(DEFAULT_BB_REQUEST_TIMEOUT_MS),
  );
  elapsed.abort(new DOMException("The operation timed out.", "TimeoutError"));

  await expect(call).rejects.toBeInstanceOf(BbRequestTimeoutError);
});

describe("in-process loopback bb.sdk transport", () => {
  it("dispatches loopback SDK calls directly to the registered Hono app without opening TCP sockets or compressing JSON", async () => {
    await withTestHarness(async (harness) => {
      setExperiments(harness.db, { serverRoutes: true });
      setRequireSignIn(harness.db, true);
      const baseUrl = "http://127.0.0.1:9";
      const observedRequests: Array<{
        acceptEncoding: string | null;
        callerToken: string | null;
        contentEncoding: string | null;
        path: string;
        remoteAddress: string | undefined;
      }> = [];
      const wrappedFetch: typeof harness.app.fetch = async (request, env) => {
        const response = await harness.app.fetch(request, env);
        const socketEnv = env as
          | { incoming?: { socket?: { remoteAddress?: string } } }
          | undefined;
        observedRequests.push({
          acceptEncoding: request.headers.get("accept-encoding"),
          callerToken: request.headers.get(PLUGIN_RPC_CALLER_HEADER),
          contentEncoding: response.headers.get("content-encoding"),
          path: new URL(request.url).pathname,
          remoteAddress: socketEnv?.incoming?.socket?.remoteAddress,
        });
        return response;
      };
      const unregister = registerInProcessLoopbackFetch({
        baseUrl,
        fetch: wrappedFetch,
      });
      const globalFetchSpy = vi.spyOn(globalThis, "fetch");
      const workDir = await mkdtemp(join(tmpdir(), "bb-inproc-sdk-"));

      try {
        harness.pluginService.bindSdk({ baseUrl });
        const pluginDir = join(workDir, "bb-plugin-inproc");
        await mkdir(pluginDir, { recursive: true });
        await writeFile(
          join(pluginDir, "package.json"),
          JSON.stringify({
            name: "bb-plugin-inproc",
            version: "0.1.0",
            bb: {
              name: "In-process test",
              description: "Tests in-process bb.sdk dispatch.",
              branding: { icon: "Zap" },
              server: "./server.ts",
            },
          }),
        );
        await writeFile(
          join(pluginDir, "server.ts"),
          "export default function plugin() {}",
        );
        const installed = await harness.pluginService.installPath(pluginDir);
        expect(installed.status).toBe("running");

        const api = harness.pluginService.getApi("inproc");
        if (!api) throw new Error("expected running plugin api");

        const section = await api.sdk.threadSections.create({
          name: "In-process section",
        });
        const sections = await api.sdk.threadSections.list();
        expect(sections.some((item) => item.id === section.id)).toBe(true);

        await api.sdk.threadSections.update({
          id: section.id,
          name: "In-process section renamed",
        });

        const systemConfig = await api.sdk.system.config();
        expect(systemConfig).toBeTruthy();

        const accessSession = await api.sdk.experimental_access.session();
        expect(accessSession).toMatchObject({
          authenticated: true,
          via: "plugin",
        });

        await api.sdk.threadSections.delete({ id: section.id });

        expect(globalFetchSpy).not.toHaveBeenCalled();
        expect(observedRequests.length).toBeGreaterThanOrEqual(6);
        for (const req of observedRequests) {
          expect(req.acceptEncoding).toBe("identity");
          expect(req.contentEncoding).toBeNull();
          expect(req.callerToken).toBeTruthy();
          expect(req.remoteAddress).toBe("127.0.0.1");
        }

        const badSdk = createPluginRpcCallerSdk({
          baseUrl,
          token: "revoked-or-forged-token",
        });
        await expect(badSdk.projects.list()).rejects.toMatchObject({
          name: "BbHttpError",
          status: 401,
        });
        expect(globalFetchSpy).not.toHaveBeenCalled();

        const burst = await Promise.all(
          Array.from({ length: 50 }, (_, index) =>
            index % 2 === 0 ? api.sdk.projects.list() : api.sdk.hosts.list(),
          ),
        );
        expect(burst).toHaveLength(50);
        expect(globalFetchSpy).not.toHaveBeenCalled();
      } finally {
        unregister();
        await rm(workDir, { recursive: true, force: true });
      }
    });
  });

  it("supports HTTP verbs, JSON error propagation, streaming responses, and AbortSignal/timeout semantics", async () => {
    const app = new Hono();
    const seenMethods: string[] = [];
    app.get("/api/v1/projects", (c) => {
      seenMethods.push(c.req.method);
      return c.json([]);
    });
    app.put("/api/v1/projects/:id/machine-environment", async (c) => {
      seenMethods.push(c.req.method);
      const body: { variables: Array<{ name: string; value: string }> } =
        await c.req.json();
      return c.json({ variables: body.variables });
    });
    app.delete("/api/v1/projects/:id", (c) => {
      seenMethods.push(c.req.method);
      return c.json({ ok: true });
    });
    app.post("/api/v1/plugins/:id/rpc/echo", async (c) => {
      seenMethods.push(c.req.method);
      const body: unknown = await c.req.json();
      return c.json({
        ok: true,
        result: {
          body,
          method: c.req.method,
          caller: c.req.header(PLUGIN_RPC_CALLER_HEADER) ?? null,
          acceptEncoding: c.req.header("accept-encoding") ?? null,
        },
      });
    });
    app.post("/api/v1/plugins/:id/rpc/fail", (c) =>
      c.json({ code: "forbidden", message: "Denied by route" }, 403),
    );
    app.post(
      "/api/v1/plugins/:id/rpc/hang",
      () => new Promise(() => undefined),
    );
    app.post("/api/v1/plugins/:id/rpc/stream", () => {
      const encoder = new TextEncoder();
      const chunks = ['{"ok":true,', '"result":', '{"chunks":2}}'];
      let index = 0;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (index >= chunks.length) {
              controller.close();
              return;
            }
            controller.enqueue(encoder.encode(chunks[index]!));
            index += 1;
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    app.post("/api/v1/plugins/:id/rpc/stalled-stream", () => {
      return new Response(
        new ReadableStream<Uint8Array>({
          pull() {
            return new Promise(() => undefined);
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const baseUrl = "http://127.0.0.1:41991";
    const globalFetchSpy = vi.spyOn(globalThis, "fetch");
    const sdk = createPluginRpcCallerSdk({
      baseUrl,
      token: "plugin-secret",
      inProcessFetch: app.fetch,
      timeoutMs: 80,
    });

    const echoed = await sdk.plugins.callRpc({
      pluginId: "demo",
      method: "echo",
      input: { hello: "world" },
      outputSchema: z.object({
        body: z.object({ hello: z.string() }),
        method: z.string(),
        caller: z.string(),
        acceptEncoding: z.string(),
      }),
    });
    expect(echoed).toEqual({
      body: { hello: "world" },
      method: "POST",
      caller: "plugin-secret",
      acceptEncoding: "identity",
    });

    const streamed = await sdk.plugins.callRpc({
      pluginId: "demo",
      method: "stream",
      input: null,
      outputSchema: z.object({ chunks: z.number() }),
    });
    expect(streamed).toEqual({ chunks: 2 });

    expect(await sdk.projects.list()).toEqual([]);
    const putEnv = await sdk.projects.replaceMachineEnvironment({
      projectId: "proj_1",
      variables: [{ name: "FOO", value: "bar", note: null }],
    });
    expect(putEnv).toEqual({
      variables: [{ name: "FOO", value: "bar", note: null }],
    });
    await sdk.projects.delete({ projectId: "proj_1" });
    expect(seenMethods).toEqual(["POST", "GET", "PUT", "DELETE"]);

    await expect(
      sdk.plugins.callRpc({
        pluginId: "demo",
        method: "fail",
        input: null,
        outputSchema: z.null(),
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof BbHttpError &&
        err.status === 403 &&
        err.code === "forbidden" &&
        err.message === "HTTP 403: Denied by route",
    );

    const abortController = new AbortController();
    const abortedCall = sdk.plugins.callRpc({
      pluginId: "demo",
      method: "hang",
      input: null,
      outputSchema: z.null(),
      signal: abortController.signal,
    });
    const abortReason = new Error("caller aborted");
    abortController.abort(abortReason);
    await expect(abortedCall).rejects.toBe(abortReason);

    await expect(
      sdk.plugins.callRpc({
        pluginId: "demo",
        method: "hang",
        input: null,
        outputSchema: z.null(),
      }),
    ).rejects.toBeInstanceOf(BbRequestTimeoutError);

    await expect(
      sdk.plugins.callRpc({
        pluginId: "demo",
        method: "stalled-stream",
        input: null,
        outputSchema: z.null(),
      }),
    ).rejects.toBeInstanceOf(BbRequestTimeoutError);

    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("rejects non-loopback registration and falls back to global fetch for other origins or after unregister", async () => {
    expect(() =>
      registerInProcessLoopbackFetch({
        baseUrl: "https://bb.example.test",
        fetch: () => new Response("nope"),
      }),
    ).toThrow(/loopback/i);

    const inProcessSpy = vi.fn(
      () =>
        new Response(JSON.stringify({ ok: true, result: "in-process" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const unregister = registerInProcessLoopbackFetch({
      baseUrl: "http://127.0.0.1:41992",
      fetch: inProcessSpy,
    });

    const fallbackSpy = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true, result: "fallback" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fallbackSpy);

    try {
      const externalSdk = createPluginRpcCallerSdk({
        baseUrl: "http://127.0.0.1:41993",
        token: "tok",
      });
      await expect(
        externalSdk.plugins.callRpc({
          pluginId: "demo",
          method: "ping",
          input: null,
          outputSchema: z.string(),
        }),
      ).resolves.toBe("fallback");
      expect(inProcessSpy).not.toHaveBeenCalled();
      expect(fallbackSpy).toHaveBeenCalledOnce();

      const localSdk = createPluginRpcCallerSdk({
        baseUrl: "http://127.0.0.1:41992",
        token: "tok",
      });
      await expect(
        localSdk.plugins.callRpc({
          pluginId: "demo",
          method: "ping",
          input: null,
          outputSchema: z.string(),
        }),
      ).resolves.toBe("in-process");
      expect(inProcessSpy).toHaveBeenCalledOnce();

      unregister();
      await expect(
        localSdk.plugins.callRpc({
          pluginId: "demo",
          method: "ping",
          input: null,
          outputSchema: z.string(),
        }),
      ).resolves.toBe("fallback");
      expect(fallbackSpy).toHaveBeenCalledTimes(2);
    } finally {
      unregister();
    }
  });
});
