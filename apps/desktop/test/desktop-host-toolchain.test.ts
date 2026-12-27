import { describe, expect, it, vi } from "vitest";
import { createDesktopHostToolchainController } from "../src/desktop-host-toolchain.js";

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("createDesktopHostToolchainController", () => {
  it("skips refresh and env mutation in development", async () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    const refresh = vi.fn(async () => {});
    const environment = vi.fn(() => ({ PATH: "/custom/bin" }));

    const controller = createDesktopHostToolchainController({
      env,
      isPackaged: false,
      toolchain: { environment, refresh },
    });

    controller.start();
    await controller.ensureReady();

    expect(refresh).not.toHaveBeenCalled();
    expect(environment).not.toHaveBeenCalled();
    expect(env.PATH).toBe("/usr/bin");
  });

  it("runs refresh in the background without blocking window readiness while gating runtime spawn", async () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    const refreshDeferred = deferred();
    const refresh = vi.fn(() => refreshDeferred.promise);
    const environment = vi.fn(() => ({
      HTTPS_PROXY: "http://proxy.internal:8080",
      PATH: "/opt/homebrew/bin:/usr/bin",
    }));

    const controller = createDesktopHostToolchainController({
      env,
      isPackaged: true,
      toolchain: { environment, refresh },
    });

    const events: string[] = [];
    controller.start();
    expect(refresh).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    events.push("window-ready");

    let spawnedWithPath: string | undefined;
    const spawnTask = (async () => {
      await controller.ensureReady();
      spawnedWithPath = env.PATH;
      events.push("runtime-spawned");
    })();

    await Promise.resolve();
    expect(events).toEqual(["window-ready"]);
    expect(spawnedWithPath).toBeUndefined();

    refreshDeferred.resolve();
    await spawnTask;

    expect(events).toEqual(["window-ready", "runtime-spawned"]);
    expect(spawnedWithPath).toBe("/opt/homebrew/bin:/usr/bin");
    expect(env.HTTPS_PROXY).toBe("http://proxy.internal:8080");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(environment).toHaveBeenCalledTimes(1);
  });

  it("shares a single refresh across duplicate start and concurrent ensureReady calls", async () => {
    const env: NodeJS.ProcessEnv = {};
    const refreshDeferred = deferred();
    const refresh = vi.fn(() => refreshDeferred.promise);
    const environment = vi.fn(() => ({ PATH: "/shell/bin" }));

    const controller = createDesktopHostToolchainController({
      env,
      isPackaged: true,
      toolchain: { environment, refresh },
    });

    controller.start();
    controller.start();
    const first = controller.ensureReady();
    const second = controller.ensureReady();

    refreshDeferred.resolve();
    await Promise.all([first, second]);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(environment).toHaveBeenCalledTimes(1);
    expect(env.PATH).toBe("/shell/bin");
  });

  it("starts refresh lazily if ensureReady is called before start", async () => {
    const env: NodeJS.ProcessEnv = {};
    const refresh = vi.fn(async () => {});
    const environment = vi.fn(() => ({ PATH: "/lazy/bin" }));

    const controller = createDesktopHostToolchainController({
      env,
      isPackaged: true,
      toolchain: { environment, refresh },
    });

    await controller.ensureReady();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(env.PATH).toBe("/lazy/bin");
  });

  it("reports refresh errors via onError and resolves ensureReady", async () => {
    const env: NodeJS.ProcessEnv = { PATH: "/fallback/bin" };
    const onError = vi.fn();
    const failure = new Error("shell probe failed");

    const controller = createDesktopHostToolchainController({
      env,
      isPackaged: true,
      onError,
      toolchain: {
        environment: () => ({ PATH: "/should-not-apply" }),
        refresh: async () => {
          throw failure;
        },
      },
    });

    controller.start();
    await expect(controller.ensureReady()).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledWith(failure);
    expect(env.PATH).toBe("/fallback/bin");
  });
});
