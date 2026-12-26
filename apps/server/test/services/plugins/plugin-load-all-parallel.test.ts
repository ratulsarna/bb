import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type DbConnection,
  deleteInstalledPlugin,
  getInstalledPlugin,
  setInstalledPluginEnabled,
  upsertInstalledPlugin,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import type { Logger } from "@bb/logger";
import { createAiServiceRegistry } from "../../../src/services/ai/ai-service-registry.js";
import { createPluginRuntime } from "../../../src/services/plugins/plugin-runtime.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { testLogger } from "../../helpers/test-app.js";

const logger = testLogger as unknown as Logger;

async function writePlugin(args: {
  rootDir: string;
  id: string;
  serverSource: string;
  appSource?: string;
  hostSource?: string;
}): Promise<void> {
  await mkdir(args.rootDir, { recursive: true });
  await writeFile(
    join(args.rootDir, "package.json"),
    JSON.stringify({
      name: `bb-plugin-${args.id}`,
      version: "0.1.0",
      type: "module",
      bb: {
        name: args.id,
        description: `Fixture ${args.id}`,
        branding: { icon: "Zap" },
        server: "./server.js",
        ...(args.appSource === undefined ? {} : { app: "./app.tsx" }),
        ...(args.hostSource === undefined ? {} : { host: "./host.ts" }),
      },
    }),
  );
  await writeFile(join(args.rootDir, "server.js"), args.serverSource);
  if (args.appSource !== undefined) {
    await writeFile(join(args.rootDir, "app.tsx"), args.appSource);
  }
  if (args.hostSource !== undefined) {
    await writeFile(join(args.rootDir, "host.ts"), args.hostSource);
  }
}

function registerPathPlugin(
  db: DbConnection,
  args: { id: string; rootDir: string; enabled?: boolean },
): void {
  upsertInstalledPlugin(db, {
    id: args.id,
    source: `path:${args.rootDir}`,
    provenance: { kind: "direct" },
    sourceIntent: { kind: "path", canonicalPath: args.rootDir },
    exactResolution: { kind: "path" },
    updateState: {
      lastCheckAt: null,
      availableCompatibleVersion: null,
      newestIncompatibleVersion: null,
      statusDetail: null,
    },
    activeArtifactId: null,
    rootDir: args.rootDir,
    version: "0.1.0",
    enabled: args.enabled ?? true,
  });
}

function makeRuntime(db: DbConnection, dataDir: string) {
  return createPluginRuntime({
    machineEnrollments: null,
    includedBuiltinNames: new Set(),
    deps: {
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir,
      appVersion: "0.9.0",
      bundledPlugins: [],
    },
  });
}

describe("parallel loadAll preparation phase", () => {
  let db: DbConnection;
  let workDir: string;
  let runtime: ReturnType<typeof makeRuntime>;

  beforeEach(async () => {
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-load-all-parallel-"));
    runtime = makeRuntime(db, join(workDir, "data"));
  });

  afterEach(async () => {
    await runtime.disposeAll();
    db.$client.close();
    await rm(workDir, { recursive: true, force: true });
  });

  it("preserves deterministic activation, hook, and tool ownership order even when earlier plugins prepare slower", async () => {
    const orderFile = join(workDir, "activation-order.log");
    const makeServer = (id: string, registerSharedTool: boolean) => `
      import { appendFileSync } from "node:fs";
      export default function plugin(bb) {
        appendFileSync(${JSON.stringify(orderFile)}, ${JSON.stringify(`${id}\n`)});
        bb.experimental_hooks.on("message.dispatch", () => ({ action: "proceed" }));
        ${
          registerSharedTool
            ? `bb.agents.registerTool({ name: "shared_tool", description: "shared", parameters: { type: "object", properties: {} }, execute: () => ${JSON.stringify(id)} });`
            : ""
        }
      }
    `;

    const slowRoot = join(workDir, "aa-slow");
    const midRoot = join(workDir, "bb-mid");
    const fastRoot = join(workDir, "cc-fast");
    const fastestRoot = join(workDir, "dd-fastest");

    await writePlugin({
      rootDir: slowRoot,
      id: "aa-slow",
      serverSource: makeServer("aa-slow", true),
      appSource: "export default function SlowApp() { return null; }\n",
    });
    await writePlugin({
      rootDir: midRoot,
      id: "bb-mid",
      serverSource: makeServer("bb-mid", false),
      appSource: "export default function MidApp() { return null; }\n",
    });
    await writePlugin({
      rootDir: fastRoot,
      id: "cc-fast",
      serverSource: makeServer("cc-fast", true),
    });
    await writePlugin({
      rootDir: fastestRoot,
      id: "dd-fastest",
      serverSource: makeServer("dd-fastest", false),
    });

    registerPathPlugin(db, { id: "dd-fastest", rootDir: fastestRoot });
    registerPathPlugin(db, { id: "cc-fast", rootDir: fastRoot });
    registerPathPlugin(db, { id: "aa-slow", rootDir: slowRoot });
    registerPathPlugin(db, { id: "bb-mid", rootDir: midRoot });

    await runtime.loadAll();

    const expectedOrder = ["aa-slow", "bb-mid", "cc-fast", "dd-fastest"];
    expect([...runtime.loaded.keys()]).toEqual(expectedOrder);
    expect(
      runtime
        .listPluginHooks("message.dispatch")
        .map((registration) => registration.pluginId),
    ).toEqual(expectedOrder);

    const recorded = (await readFile(orderFile, "utf8")).trim().split("\n");
    expect(recorded).toEqual(expectedOrder);

    expect(
      runtime.loaded
        .get("aa-slow")
        ?.handle.agentTools.some((tool) => tool.name === "shared_tool"),
    ).toBe(true);
    expect(
      runtime.loaded
        .get("cc-fast")
        ?.handle.agentTools.some((tool) => tool.name === "shared_tool"),
    ).toBe(false);
  }, 20_000);

  it("isolates single-plugin preparation and factory failures without affecting remaining plugins", async () => {
    const missingRoot = join(workDir, "aa-missing");
    const badManifestRoot = join(workDir, "bb-bad-manifest");
    const okOneRoot = join(workDir, "cc-ok");
    const throwsRoot = join(workDir, "dd-throws");
    const okTwoRoot = join(workDir, "ee-ok");

    await mkdir(badManifestRoot, { recursive: true });
    await writeFile(join(badManifestRoot, "package.json"), "{ invalid json");

    await writePlugin({
      rootDir: okOneRoot,
      id: "cc-ok",
      serverSource: "export default function plugin() {}\n",
    });
    await writePlugin({
      rootDir: throwsRoot,
      id: "dd-throws",
      serverSource:
        'export default function plugin() { throw new Error("boom in factory"); }\n',
    });
    await writePlugin({
      rootDir: okTwoRoot,
      id: "ee-ok",
      serverSource: "export default function plugin() {}\n",
    });

    registerPathPlugin(db, { id: "aa-missing", rootDir: missingRoot });
    registerPathPlugin(db, { id: "bb-bad-manifest", rootDir: badManifestRoot });
    registerPathPlugin(db, { id: "cc-ok", rootDir: okOneRoot });
    registerPathPlugin(db, { id: "dd-throws", rootDir: throwsRoot });
    registerPathPlugin(db, { id: "ee-ok", rootDir: okTwoRoot });

    await runtime.loadAll();

    expect(runtime.statuses.get("aa-missing")?.status).toBe("missing");
    expect(runtime.statuses.get("bb-bad-manifest")?.status).toBe("error");
    expect(runtime.statuses.get("cc-ok")?.status).toBe("running");
    expect(runtime.statuses.get("dd-throws")).toEqual({
      status: "error",
      detail: "boom in factory",
    });
    expect(runtime.statuses.get("ee-ok")?.status).toBe("running");
    expect([...runtime.loaded.keys()]).toEqual(["cc-ok", "ee-ok"]);
    expect(runtime.identities.has("aa-missing")).toBe(false);
    expect(runtime.identities.has("bb-bad-manifest")).toBe(false);
    expect(runtime.identities.has("cc-ok")).toBe(true);
    expect(runtime.identities.has("dd-throws")).toBe(true);
    expect(runtime.identities.has("ee-ok")).toBe(true);
  }, 15_000);

  it("re-checks DB and lifecycle state under withLifecycleLock when a plugin is disabled mid-loadAll", async () => {
    const slowRoot = join(workDir, "aa-slow");
    const toggledRoot = join(workDir, "bb-toggled");
    const countFile = join(workDir, "toggled-count.log");

    await writePlugin({
      rootDir: slowRoot,
      id: "aa-slow",
      serverSource: "export default function plugin() {}\n",
      appSource: "export default function SlowApp() { return null; }\n",
    });
    await writePlugin({
      rootDir: toggledRoot,
      id: "bb-toggled",
      serverSource: `
        import { appendFileSync } from "node:fs";
        export default function plugin() {
          appendFileSync(${JSON.stringify(countFile)}, "run\\n");
        }
      `,
    });

    registerPathPlugin(db, { id: "aa-slow", rootDir: slowRoot });
    registerPathPlugin(db, { id: "bb-toggled", rootDir: toggledRoot });

    let releaseLock!: () => void;
    const lockEntered = new Promise<void>((resolve) => {
      void runtime.withLifecycleLock("bb-toggled", async () => {
        resolve();
        await new Promise<void>((unlock) => {
          releaseLock = unlock;
        });
        setInstalledPluginEnabled(db, "bb-toggled", false);
      });
    });
    await lockEntered;

    const loading = runtime.loadAll();
    releaseLock();
    await loading;

    expect(runtime.statuses.get("aa-slow")?.status).toBe("running");
    expect(runtime.statuses.get("bb-toggled")?.status).toBe("disabled");
    expect(runtime.loaded.has("bb-toggled")).toBe(false);
  }, 20_000);

  it("does not double-activate a plugin loaded concurrently via withLifecycleLock during loadAll", async () => {
    const slowRoot = join(workDir, "aa-slow");
    const concurrentRoot = join(workDir, "bb-concurrent");
    const countFile = join(workDir, "concurrent-count.log");

    await writePlugin({
      rootDir: slowRoot,
      id: "aa-slow",
      serverSource: "export default function plugin() {}\n",
      appSource: "export default function SlowApp() { return null; }\n",
    });
    await writePlugin({
      rootDir: concurrentRoot,
      id: "bb-concurrent",
      serverSource: `
        import { appendFileSync } from "node:fs";
        export default function plugin() {
          appendFileSync(${JSON.stringify(countFile)}, "activated\\n");
        }
      `,
    });

    registerPathPlugin(db, { id: "aa-slow", rootDir: slowRoot });
    registerPathPlugin(db, { id: "bb-concurrent", rootDir: concurrentRoot });

    const concurrentRow = getInstalledPlugin(db, "bb-concurrent");
    expect(concurrentRow).toBeDefined();

    await Promise.all([
      runtime.loadAll(),
      runtime.withLifecycleLock("bb-concurrent", () =>
        runtime.loadOne(concurrentRow!),
      ),
    ]);

    expect(runtime.statuses.get("aa-slow")?.status).toBe("running");
    expect(runtime.statuses.get("bb-concurrent")?.status).toBe("running");
    const activations = (await readFile(countFile, "utf8")).trim().split("\n");
    expect(activations).toEqual(["activated"]);
  }, 20_000);

  it.skipIf(process.platform === "win32")(
    "serializes mutable app and host rebuilds plus reads across two plugins sharing one canonical root",
    async () => {
      const sharedRoot = join(workDir, "shared-root");
      const symlinkRoot = join(workDir, "shared-root-link");

      await writePlugin({
        rootDir: sharedRoot,
        id: "shared-root",
        serverSource: "export default function plugin() {}\n",
        appSource: "export default function SharedApp() { return null; }\n",
        hostSource:
          'export default { experimental_apiVersion: 1, marker: "shared" };\n',
      });
      await symlink(sharedRoot, symlinkRoot);

      registerPathPlugin(db, { id: "shared-a", rootDir: sharedRoot });
      registerPathPlugin(db, { id: "shared-b", rootDir: symlinkRoot });

      await runtime.loadAll();

      expect(runtime.statuses.get("shared-a")?.status).toBe("running");
      expect(runtime.statuses.get("shared-b")?.status).toBe("running");
      expect(runtime.appBundles.get("shared-a")?.state.bundle).not.toBeNull();
      expect(runtime.appBundles.get("shared-b")?.state.bundle).not.toBeNull();
      expect(runtime.hostArtifacts.get("shared-a")?.digest).toBeTruthy();
      expect(runtime.hostArtifacts.get("shared-b")?.digest).toBe(
        runtime.hostArtifacts.get("shared-a")?.digest,
      );
    },
    30_000,
  );

  it("does not clobber a mid-loadAll reload failure or resurrect an unloaded/uninstalled plugin", async () => {
    const slowRoot = join(workDir, "aa-slow");
    const reloadedRoot = join(workDir, "bb-reloaded");
    const unloadedRoot = join(workDir, "cc-unloaded");
    const removedRoot = join(workDir, "dd-removed");

    await writePlugin({
      rootDir: slowRoot,
      id: "aa-slow",
      serverSource: "export default function plugin() {}\n",
      appSource: "export default function SlowApp() { return null; }\n",
      hostSource: 'export default { experimental_apiVersion: 1, v: "slow" };\n',
    });
    await writePlugin({
      rootDir: reloadedRoot,
      id: "bb-reloaded",
      serverSource: "export default function plugin() {}\n",
    });
    await writePlugin({
      rootDir: unloadedRoot,
      id: "cc-unloaded",
      serverSource: "export default function plugin() {}\n",
    });
    await writePlugin({
      rootDir: removedRoot,
      id: "dd-removed",
      serverSource: "export default function plugin() {}\n",
    });

    registerPathPlugin(db, { id: "aa-slow", rootDir: slowRoot });
    registerPathPlugin(db, { id: "bb-reloaded", rootDir: reloadedRoot });
    registerPathPlugin(db, { id: "cc-unloaded", rootDir: unloadedRoot });
    registerPathPlugin(db, { id: "dd-removed", rootDir: removedRoot });

    let releaseReloadGate!: () => void;
    const reloadGateEntered = new Promise<void>((resolve) => {
      void runtime.withLifecycleLock("aa-slow", async () => {
        resolve();
        await new Promise<void>((unlock) => {
          releaseReloadGate = unlock;
        });
      });
    });
    await reloadGateEntered;

    const loadAllPromise = runtime.loadAll();

    await runtime.withLifecycleLock("bb-reloaded", async () => {
      await writeFile(
        join(reloadedRoot, "server.js"),
        'export default function plugin() { throw new Error("reloaded failure"); }\n',
      );
      const current = getInstalledPlugin(db, "bb-reloaded");
      if (current !== undefined) {
        await runtime.loadOne(current);
      }
    });

    await runtime.withLifecycleLock("cc-unloaded", async () => {
      await runtime.disposeOne("cc-unloaded");
    });

    await runtime.withLifecycleLock("dd-removed", async () => {
      deleteInstalledPlugin(db, "dd-removed");
      await runtime.disposeOne("dd-removed");
    });

    releaseReloadGate();
    await loadAllPromise;

    expect(runtime.statuses.get("aa-slow")?.status).toBe("running");
    expect(runtime.statuses.get("bb-reloaded")).toEqual({
      status: "error",
      detail: "reloaded failure",
    });
    expect(runtime.loaded.has("bb-reloaded")).toBe(false);
    expect(runtime.loaded.has("cc-unloaded")).toBe(false);
    expect(runtime.loaded.has("dd-removed")).toBe(false);
  }, 30_000);

  it("handles 12 concurrent stale server, app, and host rebuilds sharing one esbuild cache dir cleanly", async () => {
    const count = 12;
    const expectedIds: string[] = [];

    for (let i = 0; i < count; i += 1) {
      const id = `stress-${String(i).padStart(2, "0")}`;
      expectedIds.push(id);
      const rootDir = join(workDir, id);
      await writePlugin({
        rootDir,
        id,
        serverSource: `export default function plugin() { return ${i}; }\n`,
        appSource: `export default function StressApp${i}() { return null; }\n`,
        hostSource: `export default { experimental_apiVersion: 1, index: ${i} };\n`,
      });
      registerPathPlugin(db, { id, rootDir });
    }

    await runtime.loadAll();

    expect([...runtime.loaded.keys()]).toEqual(expectedIds);
    for (const id of expectedIds) {
      expect(runtime.statuses.get(id)?.status).toBe("running");
      expect(runtime.appBundles.get(id)?.state.bundle).not.toBeNull();
      expect(runtime.hostArtifacts.get(id)?.digest).toBeTruthy();
    }
  }, 60_000);
});
