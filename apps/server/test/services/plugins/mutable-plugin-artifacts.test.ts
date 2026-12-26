import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isMutableArtifactStale } from "../../../src/services/plugins/mutable-plugin-artifacts.js";

describe("isMutableArtifactStale", () => {
  let workDir: string;
  let rootDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "bb-mutable-stale-"));
    rootDir = join(workDir, "plugin");
    await mkdir(join(rootDir, "src", "nested", "deep"), { recursive: true });
    await mkdir(join(rootDir, "dist"), { recursive: true });
    await writeFile(
      join(rootDir, "package.json"),
      JSON.stringify({ name: "bb-plugin-stale-test", version: "0.1.0" }),
    );
    for (let i = 0; i < 40; i += 1) {
      await writeFile(
        join(rootDir, "src", "nested", "deep", `file-${i}.ts`),
        `export const v = ${i};\n`,
      );
    }
    await writeFile(join(rootDir, "dist", "app.js"), "export default {};\n");
    const past = new Date(Date.now() - 120_000);
    const future = new Date(Date.now() + 120_000);
    await utimes(rootDir, past, past);
    await utimes(join(rootDir, "src"), past, past);
    await utimes(join(rootDir, "src", "nested"), past, past);
    await utimes(join(rootDir, "src", "nested", "deep"), past, past);
    await utimes(join(rootDir, "package.json"), past, past);
    for (let i = 0; i < 40; i += 1) {
      await utimes(
        join(rootDir, "src", "nested", "deep", `file-${i}.ts`),
        past,
        past,
      );
    }
    await utimes(join(rootDir, "dist", "app.js"), future, future);
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("returns false when dist artifact is newer than all tracked files and directories", async () => {
    await expect(isMutableArtifactStale(rootDir, "app")).resolves.toBe(false);
  });

  it("returns true when a deeply nested file is newer than the artifact", async () => {
    const newer = new Date(Date.now() + 240_000);
    await utimes(
      join(rootDir, "src", "nested", "deep", "file-37.ts"),
      newer,
      newer,
    );
    await expect(isMutableArtifactStale(rootDir, "app")).resolves.toBe(true);
  });

  it("returns true when the root directory mtime is newer than the artifact", async () => {
    const newer = new Date(Date.now() + 240_000);
    await utimes(rootDir, newer, newer);
    await expect(isMutableArtifactStale(rootDir, "app")).resolves.toBe(true);
  });

  it("returns true when dist artifact or root directory is missing", async () => {
    await expect(isMutableArtifactStale(rootDir, "host")).resolves.toBe(true);
    await expect(
      isMutableArtifactStale(join(workDir, "does-not-exist"), "app"),
    ).resolves.toBe(true);
  });

  it("ignores dist, node_modules, and .git even when files inside them are newer", async () => {
    const newer = new Date(Date.now() + 240_000);
    for (const ignored of ["dist", "node_modules", ".git"]) {
      const dir = join(rootDir, ignored, "sub");
      await mkdir(dir, { recursive: true });
      const file = join(dir, "changed.js");
      await writeFile(file, "export const x = 1;\n");
      await utimes(file, newer, newer);
      await utimes(dir, newer, newer);
      await utimes(join(rootDir, ignored), newer, newer);
    }
    const past = new Date(Date.now() - 120_000);
    await utimes(rootDir, past, past);
    await expect(isMutableArtifactStale(rootDir, "app")).resolves.toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "handles directory symlinks without looping and marks broken symlinks stale",
    async () => {
      const past = new Date(Date.now() - 120_000);
      await symlink(rootDir, join(rootDir, "src", "self-link"));
      await utimes(join(rootDir, "src"), past, past);
      await expect(isMutableArtifactStale(rootDir, "app")).resolves.toBe(false);

      await symlink(
        join(workDir, "missing-target"),
        join(rootDir, "src", "broken-link"),
      );
      await utimes(join(rootDir, "src"), past, past);
      await expect(isMutableArtifactStale(rootDir, "app")).resolves.toBe(true);
    },
  );
});
