import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPackagedSessionCacheOnVersionChange,
  SESSION_CACHE_VERSION_FILE_NAME,
  type DesktopSessionHttpCache,
} from "../src/desktop-session-cache.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createUserDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bb-desktop-session-cache-"));
  tempDirs.push(dir);
  return dir;
}

function createSessionStub(
  clearImpl?: () => Promise<void>,
): DesktopSessionHttpCache & { clearCacheCalls: number } {
  const stub = {
    clearCacheCalls: 0,
    async clearCache(): Promise<void> {
      stub.clearCacheCalls += 1;
      if (clearImpl !== undefined) {
        await clearImpl();
      }
    },
  };
  return stub;
}

describe("clearPackagedSessionCacheOnVersionChange", () => {
  it("leaves the session cache and userData untouched in development", async () => {
    const userDataPath = await createUserDataDir();
    const session = createSessionStub();

    const cleared = await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "0.52.0",
      isPackaged: false,
      session,
      userDataPath,
    });

    expect(cleared).toBe(false);
    expect(session.clearCacheCalls).toBe(0);
    await expect(
      readFile(join(userDataPath, SESSION_CACHE_VERSION_FILE_NAME), "utf8"),
    ).rejects.toThrow();
  });

  it("clears once on first packaged launch and skips repeat same-version launches", async () => {
    const userDataPath = await createUserDataDir();
    const session = createSessionStub();

    const firstLaunch = await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "0.52.0",
      isPackaged: true,
      session,
      userDataPath,
    });
    const secondLaunch = await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "0.52.0",
      isPackaged: true,
      session,
      userDataPath,
    });

    expect(firstLaunch).toBe(true);
    expect(secondLaunch).toBe(false);
    expect(session.clearCacheCalls).toBe(1);
    expect(
      JSON.parse(
        await readFile(
          join(userDataPath, SESSION_CACHE_VERSION_FILE_NAME),
          "utf8",
        ),
      ),
    ).toEqual({ version: "0.52.0" });
  });

  it("clears again when the desktop version changes and skips subsequent launches of the new version", async () => {
    const userDataPath = await createUserDataDir();
    const session = createSessionStub();

    await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "0.52.0",
      isPackaged: true,
      session,
      userDataPath,
    });
    const upgraded = await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "0.53.0",
      isPackaged: true,
      session,
      userDataPath,
    });
    const repeatUpgraded = await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "0.53.0",
      isPackaged: true,
      session,
      userDataPath,
    });

    expect(upgraded).toBe(true);
    expect(repeatUpgraded).toBe(false);
    expect(session.clearCacheCalls).toBe(2);
    expect(
      JSON.parse(
        await readFile(
          join(userDataPath, SESSION_CACHE_VERSION_FILE_NAME),
          "utf8",
        ),
      ),
    ).toEqual({ version: "0.53.0" });
  });

  it("recovers safely from corrupt or invalid marker contents", async () => {
    const userDataPath = await createUserDataDir();
    const markerPath = join(userDataPath, SESSION_CACHE_VERSION_FILE_NAME);
    const session = createSessionStub();

    await writeFile(markerPath, "{corrupt json", "utf8");
    expect(
      await clearPackagedSessionCacheOnVersionChange({
        currentVersion: "0.52.0",
        isPackaged: true,
        session,
        userDataPath,
      }),
    ).toBe(true);

    await writeFile(markerPath, JSON.stringify({ version: "" }), "utf8");
    expect(
      await clearPackagedSessionCacheOnVersionChange({
        currentVersion: "0.52.0",
        isPackaged: true,
        session,
        userDataPath,
      }),
    ).toBe(true);

    expect(
      await clearPackagedSessionCacheOnVersionChange({
        currentVersion: "0.52.0",
        isPackaged: true,
        session,
        userDataPath,
      }),
    ).toBe(false);
    expect(session.clearCacheCalls).toBe(2);
  });

  it("does not persist the marker when clearCache fails", async () => {
    const userDataPath = await createUserDataDir();
    const session = createSessionStub(async () => {
      throw new Error("cache busy");
    });

    await expect(
      clearPackagedSessionCacheOnVersionChange({
        currentVersion: "0.52.0",
        isPackaged: true,
        session,
        userDataPath,
      }),
    ).rejects.toThrow("cache busy");

    await expect(
      readFile(join(userDataPath, SESSION_CACHE_VERSION_FILE_NAME), "utf8"),
    ).rejects.toThrow();
  });

  it("reports marker write errors without failing startup", async () => {
    const userDataPath = await createUserDataDir();
    const session = createSessionStub();
    const onError = vi.fn();

    const cleared = await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "0.52.0",
      fs: {
        mkdir: async () => undefined,
        readFile: async () => {
          throw new Error("ENOENT");
        },
        writeFile: async () => {
          throw new Error("EACCES");
        },
      },
      isPackaged: true,
      onError,
      session,
      userDataPath,
    });

    expect(cleared).toBe(true);
    expect(session.clearCacheCalls).toBe(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("clears defensively when currentVersion is empty", async () => {
    const userDataPath = await createUserDataDir();
    const session = createSessionStub();

    const cleared = await clearPackagedSessionCacheOnVersionChange({
      currentVersion: "   ",
      isPackaged: true,
      session,
      userDataPath,
    });

    expect(cleared).toBe(true);
    expect(session.clearCacheCalls).toBe(1);
    await expect(
      readFile(join(userDataPath, SESSION_CACHE_VERSION_FILE_NAME), "utf8"),
    ).rejects.toThrow();
  });
});
