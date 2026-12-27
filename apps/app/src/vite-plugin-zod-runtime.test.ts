import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import {
  PLUGIN_ZOD_RUNTIME_ID,
  pluginZodRuntime,
} from "../vite-plugin-zod-runtime";

async function buildFixture(
  mainSource: string,
): Promise<Rolldown.OutputChunk[]> {
  const cacheDir = join(import.meta.dirname, "..", "node_modules", ".cache");
  await mkdir(cacheDir, { recursive: true });
  const root = await realpath(await mkdtemp(join(cacheDir, "bb-plugin-zod-")));
  try {
    await Promise.all(
      Object.entries({
        "index.html": '<script type="module" src="/main.js"></script>',
        "main.js": mainSource,
      }).map(([name, source]) => writeFile(join(root, name), source)),
    );
    const output = await build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [pluginZodRuntime()],
      build: { minify: false, write: false },
    });
    const [result] = Array.isArray(output) ? output : [output];
    if (result === undefined || !("output" in result)) {
      throw new Error("expected a build result");
    }
    return result.output.filter(
      (item): item is Rolldown.OutputChunk => item.type === "chunk",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("pluginZodRuntime", () => {
  it("keeps boot tree-shaken while sharing already-bundled zod modules", async () => {
    const chunks = await buildFixture(
      `import { ZodError } from "zod"; window.ZodError = ZodError; window.pluginZod = () => import("${PLUGIN_ZOD_RUNTIME_ID}");`,
    );
    const entry = chunks.find((chunk) => chunk.isEntry);
    const plugin = chunks.find((chunk) => chunk.isDynamicEntry);
    if (entry === undefined || plugin === undefined) {
      throw new Error("expected an entry and a lazy zod chunk");
    }

    const entryModules = Object.keys(entry.modules);
    const pluginModules = Object.keys(plugin.modules).filter(
      (id) => !id.startsWith("\0rolldown/"),
    );
    expect(entryModules.some((id) => id.includes("/zod/"))).toBe(true);
    expect(entryModules.some((id) => id.startsWith("\0bb-plugin-zod:"))).toBe(
      false,
    );
    expect(pluginModules.length).toBeGreaterThan(0);
    expect(entry.imports).not.toContain(plugin.fileName);
    expect(plugin.imports).toContain(entry.fileName);
    expect(
      pluginModules.some((id) => /[\\/]classic[\\/]errors\.js$/.test(id)),
    ).toBe(false);
    expect(
      pluginModules.some((id) => /[\\/]locales[\\/]de\.js$/.test(id)),
    ).toBe(false);
    expect(plugin.code).toContain("ZodDiscriminatedUnion");
    expect(entry.code).not.toContain("ZodDiscriminatedUnion");
    expect(entry.code).not.toContain("fromJSONSchema");
  });

  it("shares classic schemas with boot without leaking fromJSONSchema or compile", async () => {
    const chunks = await buildFixture(
      `import { z } from "zod"; window.schema = z.object({ a: z.string() }); window.pluginZod = () => import("${PLUGIN_ZOD_RUNTIME_ID}");`,
    );
    const entry = chunks.find((chunk) => chunk.isEntry);
    const plugin = chunks.find((chunk) => chunk.isDynamicEntry);
    if (entry === undefined || plugin === undefined) {
      throw new Error("expected an entry and a lazy zod chunk");
    }

    const entryModules = Object.keys(entry.modules);
    const pluginModules = Object.keys(plugin.modules);
    expect(
      entryModules.some((id) => /[\\/]classic[\\/]schemas\.js$/.test(id)),
    ).toBe(true);
    expect(
      pluginModules.some((id) => /[\\/]classic[\\/]schemas\.js$/.test(id)),
    ).toBe(false);
    expect(
      pluginModules.some((id) => /[\\/]core[\\/]schemas\.js$/.test(id)),
    ).toBe(false);
    expect(entry.code).not.toContain("fromJSONSchema");
    expect(entry.code).not.toContain("ZodCompileAsyncError");
    expect(plugin.code).toContain("fromJSONSchema");
  });

  it("keeps zod completely out of boot when the entry does not import zod", async () => {
    const chunks = await buildFixture(
      `window.ready = true; window.pluginZod = () => import("${PLUGIN_ZOD_RUNTIME_ID}");`,
    );
    const entry = chunks.find((chunk) => chunk.isEntry);
    const plugin = chunks.find((chunk) => chunk.isDynamicEntry);
    if (entry === undefined || plugin === undefined) {
      throw new Error("expected an entry and a lazy zod chunk");
    }

    expect(Object.keys(entry.modules).some((id) => id.includes("/zod/"))).toBe(
      false,
    );
    expect(entry.imports).not.toContain(plugin.fileName);
    expect(plugin.code).toContain("ZodDiscriminatedUnion");
  });
});
