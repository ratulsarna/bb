import { fork, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const workerEntryPath = fileURLToPath(
  new URL("./plugin-host-worker.ts", import.meta.url),
);

describe("plugin host worker lifecycle", () => {
  const children = new Set<ChildProcess>();
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const child of children) child.kill("SIGKILL");
    children.clear();
    await Promise.all(
      tempDirs
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  async function startWorker(
    artifactSource: string,
    disposeTimeoutMs = 50,
  ): Promise<ChildProcess> {
    const root = await mkdtemp(join(tmpdir(), "bb-plugin-worker-test-"));
    tempDirs.push(root);
    const artifactPath = join(root, "host.mjs");
    const dataDir = join(root, "data");
    const workerTempDir = join(root, "temp");
    await Promise.all([
      writeFile(artifactPath, artifactSource),
      mkdir(dataDir),
      mkdir(workerTempDir),
    ]);
    const child = fork(
      workerEntryPath,
      [
        artifactPath,
        "fixture",
        "generation-1",
        dataDir,
        workerTempDir,
        String(disposeTimeoutMs),
      ],
      { stdio: ["ignore", "ignore", "pipe", "ipc"] },
    );
    children.add(child);
    child.once("close", () => children.delete(child));
    return child;
  }

  function waitForClose(
    child: ChildProcess,
    timeoutMs = 2_000,
  ): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("host worker did not exit")),
        timeoutMs,
      );
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
  }

  function waitForReady(child: ChildProcess): Promise<void> {
    return waitForMessageType(child, "ready");
  }

  function waitForMessageType(
    child: ChildProcess,
    type: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`host worker did not send ${type}`)),
        2_000,
      );
      child.on("message", (message: unknown) => {
        if (
          typeof message === "object" &&
          message !== null &&
          Reflect.get(message, "type") === type
        ) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  it("exits when daemon IPC disconnects during artifact import", async () => {
    const child = await startWorker(`
      process.send?.({ type: "import-started" });
      process.disconnect?.();
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      export default {};
    `);
    const closed = waitForClose(child);
    await waitForMessageType(child, "import-started");

    await expect(closed).resolves.toEqual({
      code: 0,
      signal: null,
    });
  });

  it("forces its own exit when plugin disposal hangs", async () => {
    const child = await startWorker(`
      const schema = { "~standard": { validate(value) { return { value }; } } };
      export default {
        experimental_apiVersion: 1,
        contract: { ping: { input: schema, output: schema } },
        handlers: { ping(input) { return input; } },
        dispose() { return new Promise(() => {}); },
      };
    `);
    await waitForReady(child);

    const closed = waitForClose(child);
    child.send({ type: "dispose" });

    await expect(closed).resolves.toEqual({
      code: 1,
      signal: null,
    });
  });

  it("preserves JSON normalization parity and limit enforcement over IPC", async () => {
    const child = await startWorker(`
      const schema = { "~standard": { validate(value) { return { value }; } } };
      const shared = { nested: "shared-node" };
      export default {
        experimental_apiVersion: 1,
        contract: {
          normalize: { input: schema, output: schema },
          exactLimit: { input: schema, output: schema },
          overByOne: { input: schema, output: schema },
          circular: { input: schema, output: schema },
          bigint: { input: schema, output: schema },
          topUndefined: { input: schema, output: schema },
          throwingGetter: { input: schema, output: schema },
        },
        handlers: {
          normalize() {
            const sparse = [];
            sparse[2] = "tail";
            const nullProto = Object.create(null);
            nullProto.a = 1;
            nullProto.skipped = undefined;
            return {
              kept: 'quote " slash \\\\ controls \\b\\t\\n\\f\\r \\u0000\\u001f utf8 café 日本語 🚀',
              loneSurrogate: "a\\uD800b\\uDC00c",
              dropped: undefined,
              fn: () => 1,
              sym: Symbol("x"),
              [Symbol("ignoredKey")]: "ignored",
              negZero: -0,
              arr: [1, undefined, () => 2, Symbol("s"), Number.NaN, Number.POSITIVE_INFINITY, new Date("2026-01-01T00:00:00.000Z"), new Date(Number.NaN)],
              boxed: [new Number(7), new String("boxed"), new Boolean(false)],
              dag: { left: shared, right: shared },
              sparse,
              nullProto,
              customToJson: { toJSON() { return { ok: true, omitted: undefined }; } },
              undefinedToJson: { toJSON() { return undefined; } },
            };
          },
          exactLimit() {
            return "a".repeat(8 * 1024 * 1024 - 2);
          },
          overByOne() {
            return "a".repeat(8 * 1024 * 1024 - 1);
          },
          circular() {
            const obj = {};
            obj.self = obj;
            return obj;
          },
          bigint() {
            return { n: 123n };
          },
          topUndefined() {
            return undefined;
          },
          throwingGetter() {
            return {
              get boom() {
                throw new Error("getter exploded");
              },
            };
          },
        },
      };
    `);
    await waitForReady(child);

    function call(
      callId: string,
      method: string,
    ): Promise<Record<string, unknown>> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`timed out waiting for ${callId}`)),
          5_000,
        );
        const onMessage = (message: unknown) => {
          if (
            typeof message === "object" &&
            message !== null &&
            Reflect.get(message, "type") === "result" &&
            Reflect.get(message, "callId") === callId
          ) {
            clearTimeout(timer);
            child.off("message", onMessage);
            resolve(message as Record<string, unknown>);
          }
        };
        child.on("message", onMessage);
        child.send({ type: "call", callId, method, input: {}, envVars: {} });
      });
    }

    await expect(call("c1", "normalize")).resolves.toEqual({
      type: "result",
      callId: "c1",
      ok: true,
      output: {
        kept: 'quote " slash \\ controls \b\t\n\f\r \u0000\u001f utf8 café 日本語 🚀',
        loneSurrogate: "a\uD800b\uDC00c",
        negZero: 0,
        arr: [
          1,
          null,
          null,
          null,
          null,
          null,
          "2026-01-01T00:00:00.000Z",
          null,
        ],
        boxed: [7, "boxed", false],
        dag: {
          left: { nested: "shared-node" },
          right: { nested: "shared-node" },
        },
        sparse: [null, null, "tail"],
        nullProto: { a: 1 },
        customToJson: { ok: true },
      },
    });
    const exact = await call("c-exact", "exactLimit");
    expect(exact.ok).toBe(true);
    expect((exact.output as string).length).toBe(8 * 1024 * 1024 - 2);
    await expect(call("c-over", "overByOne")).resolves.toEqual({
      type: "result",
      callId: "c-over",
      ok: false,
      error: "host output for overByOne exceeds 8388608 bytes",
    });
    await expect(call("c2", "circular")).resolves.toEqual({
      type: "result",
      callId: "c2",
      ok: false,
      error: "host output for circular is not JSON-serializable",
    });
    await expect(call("c3", "bigint")).resolves.toEqual({
      type: "result",
      callId: "c3",
      ok: false,
      error: "host output for bigint is not JSON-serializable",
    });
    await expect(call("c4", "topUndefined")).resolves.toEqual({
      type: "result",
      callId: "c4",
      ok: false,
      error: "host output for topUndefined is not JSON-serializable",
    });
    await expect(call("c5", "throwingGetter")).resolves.toEqual({
      type: "result",
      callId: "c5",
      ok: false,
      error: "host output for throwingGetter is not JSON-serializable",
    });
  });
});
