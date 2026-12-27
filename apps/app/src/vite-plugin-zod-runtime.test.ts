import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import { journeyChunkGroups } from "../vite-journey-chunks";
import {
  PLUGIN_ZOD_RUNTIME_ID,
  pluginZodRuntime,
} from "../vite-plugin-zod-runtime";

async function buildFixture(
  files: Record<string, string>,
  options: {
    advancedChunks?: (
      root: string,
    ) => NonNullable<NonNullable<Rolldown.OutputOptions["advancedChunks"]>>;
    minify?: boolean;
  } = {},
): Promise<Rolldown.OutputChunk[]> {
  const cacheDir = join(import.meta.dirname, "..", "node_modules", ".cache");
  await mkdir(cacheDir, { recursive: true });
  const root = await realpath(await mkdtemp(join(cacheDir, "bb-plugin-zod-")));
  try {
    await Promise.all(
      Object.entries({
        "index.html": '<script type="module" src="/main.js"></script>',
        ...files,
      }).map(([name, source]) => writeFile(join(root, name), source)),
    );
    const output = await build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [pluginZodRuntime()],
      build: {
        minify: options.minify ?? false,
        write: false,
        ...(options.advancedChunks === undefined
          ? {}
          : {
              rolldownOptions: {
                output: {
                  advancedChunks: options.advancedChunks(root),
                },
              },
            }),
      },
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
  it("keeps boot tree-shaken and isolates plugin zod when the entry imports only ZodError", async () => {
    const chunks = await buildFixture({
      "main.js": `import { ZodError } from "zod"; window.ZodError = ZodError; window.pluginZod = () => import("${PLUGIN_ZOD_RUNTIME_ID}");`,
    });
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
    expect(pluginModules.every((id) => id.startsWith("\0bb-plugin-zod:"))).toBe(
      true,
    );
    expect(entry.imports).not.toContain(plugin.fileName);
    expect(
      pluginModules.some((id) => /[\\/]locales[\\/]de\.js$/.test(id)),
    ).toBe(false);
    expect(plugin.code).toContain("ZodDiscriminatedUnion");
    expect(entry.code).not.toContain("ZodDiscriminatedUnion");
    expect(entry.code).not.toContain("fromJSONSchema");
    expect(entry.code).not.toContain("ZodCompileAsyncError");
  });

  it("keeps unused plugin-only zod leaves out of boot-vendor and workspace-route-shared when the entry imports partial zod", async () => {
    const sharedFiles = {
      "split-workspace.js": `import { z } from "zod"; export const routeSchema = z.object({ id: z.string() });`,
      "settings.js": `import { z } from "zod"; export const settingsSchema = z.object({ flag: z.boolean() });`,
      "plugin-zod.js": `import * as zod from "${PLUGIN_ZOD_RUNTIME_ID}"; export const zodRuntimeSlots = { zod };`,
    };
    const initialTags: "$initial"[] = ["$initial"];
    const advancedChunks = (root: string) => ({
      groups: [
        {
          name: "boot-vendor",
          test: /node_modules/,
          tags: initialTags,
          priority: 2,
          minSize: 0,
        },
        {
          name: "boot-app",
          tags: initialTags,
          priority: 1,
          minSize: 0,
        },
        ...journeyChunkGroups(root, [
          {
            name: "workspace-route-shared",
            entries: ["split-workspace.js", "settings.js"],
          },
        ]),
      ],
    });

    const baselineChunks = await buildFixture(
      {
        ...sharedFiles,
        "main.js": `import { z } from "zod"; window.bootSchema = z.object({ a: z.string() }); window.openRoute = () => import("./split-workspace.js"); window.openSettings = () => import("./settings.js");`,
      },
      { advancedChunks },
    );
    const withPluginZodChunks = await buildFixture(
      {
        ...sharedFiles,
        "main.js": `import { z } from "zod"; window.bootSchema = z.object({ a: z.string() }); window.openRoute = () => import("./split-workspace.js"); window.openSettings = () => import("./settings.js"); window.pluginZod = () => import("./plugin-zod.js");`,
      },
      { advancedChunks },
    );

    const bootZodModulesOf = (chunks: readonly Rolldown.OutputChunk[]) => {
      const byName = new Map(chunks.map((c) => [c.fileName, c]));
      const entry = chunks.find((c) => c.isEntry);
      if (entry === undefined) throw new Error("expected an entry chunk");
      const seen = new Set<string>();
      const walk = (fn: string) => {
        if (seen.has(fn)) return;
        seen.add(fn);
        for (const imp of byName.get(fn)?.imports ?? []) walk(imp);
      };
      walk(entry.fileName);
      let zodRenderedBytes = 0;
      let bootCode = "";
      for (const fn of seen) {
        const chunk = byName.get(fn);
        if (chunk === undefined) continue;
        bootCode += chunk.code;
        for (const [id, info] of Object.entries(chunk.modules)) {
          if (id.includes("/zod/")) zodRenderedBytes += info.renderedLength;
        }
      }
      return { zodRenderedBytes, bootCode };
    };

    const baselineBoot = bootZodModulesOf(baselineChunks);
    const afterBoot = bootZodModulesOf(withPluginZodChunks);
    const sharedRouteChunk = withPluginZodChunks.find((chunk) =>
      chunk.fileName.includes("workspace-route-shared"),
    );
    const pluginChunk = withPluginZodChunks.find((chunk) =>
      chunk.fileName.includes("plugin-zod"),
    );
    if (pluginChunk === undefined) {
      throw new Error("expected a lazy plugin-zod chunk");
    }

    expect(afterBoot.zodRenderedBytes).toBe(baselineBoot.zodRenderedBytes);
    expect(afterBoot.bootCode).not.toContain("ZodFile");
    expect(afterBoot.bootCode).not.toContain("ZodPromise");
    expect(afterBoot.bootCode).not.toContain("fromJSONSchema");
    expect(afterBoot.bootCode).not.toContain("ZodCompileAsyncError");

    if (sharedRouteChunk !== undefined) {
      expect(sharedRouteChunk.code).not.toContain("fromJSONSchema");
      expect(sharedRouteChunk.code).not.toContain("ZodCompileAsyncError");
      expect(
        Object.keys(sharedRouteChunk.modules).some((id) =>
          /[\\/]locales[\\/]en\.js$/.test(id),
        ),
      ).toBe(false);
    }

    expect(pluginChunk.code).toContain("fromJSONSchema");
    expect(pluginChunk.code).toContain("ZodCompileAsyncError");
    expect(pluginChunk.code).toContain("ZodFile");
  });

  it("keeps zod completely out of boot and workspace-route-shared when the entry does not import zod", async () => {
    const initialTags: "$initial"[] = ["$initial"];
    const chunks = await buildFixture(
      {
        "split-workspace.js": `export const routeReady = true;`,
        "settings.js": `export const settingsReady = true;`,
        "plugin-zod.js": `import * as zod from "${PLUGIN_ZOD_RUNTIME_ID}"; export const zodRuntimeSlots = { zod };`,
        "main.js": `window.ready = true; window.openRoute = () => import("./split-workspace.js"); window.openSettings = () => import("./settings.js"); window.pluginZod = () => import("./plugin-zod.js");`,
      },
      {
        advancedChunks: (root) => ({
          groups: [
            {
              name: "boot-vendor",
              test: /node_modules/,
              tags: initialTags,
              priority: 2,
              minSize: 0,
            },
            {
              name: "boot-app",
              tags: initialTags,
              priority: 1,
              minSize: 0,
            },
            ...journeyChunkGroups(root, [
              {
                name: "workspace-route-shared",
                entries: ["split-workspace.js", "settings.js"],
              },
            ]),
          ],
        }),
      },
    );
    const entry = chunks.find((chunk) => chunk.isEntry);
    const plugin = chunks.find((chunk) =>
      chunk.fileName.includes("plugin-zod"),
    );
    if (entry === undefined || plugin === undefined) {
      throw new Error("expected an entry and a lazy plugin-zod chunk");
    }

    for (const chunk of chunks) {
      if (chunk.fileName === plugin.fileName) continue;
      expect(
        Object.keys(chunk.modules).some((id) => id.includes("/zod/")),
      ).toBe(false);
    }
    expect(entry.imports).not.toContain(plugin.fileName);
    expect(plugin.code).toContain("ZodDiscriminatedUnion");
    expect(plugin.code).toContain("fromJSONSchema");
  });
});
