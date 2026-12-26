import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Rolldown } from "vite";
import { expect, it } from "vitest";
import { journeyChunkGroups } from "../vite-journey-chunks";

function chunkWith(
  chunks: readonly Rolldown.OutputChunk[],
  file: string,
): Rolldown.OutputChunk {
  const chunk = chunks.find((candidate) =>
    Object.keys(candidate.modules).some((id) => id.endsWith(`/${file}`)),
  );
  if (chunk === undefined) throw new Error(`no chunk contains ${file}`);
  return chunk;
}

function staticClosure(
  chunks: readonly Rolldown.OutputChunk[],
  fileName: string,
): Set<string> {
  const seen = new Set<string>();
  const visit = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    chunks.find((chunk) => chunk.fileName === name)?.imports.forEach(visit);
  };
  visit(fileName);
  return seen;
}

it("merges each journey's used modules into one chunk without making another journey's entry eager", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bb-journey-")));
  try {
    await Promise.all(
      Object.entries({
        "index.html": '<script type="module" src="/main.js"></script>',
        "main.js":
          'window.route = import("./route.js"); window.thread = () => import("./thread.js"); window.compose = () => import("./compose.js"); window.menu = () => import("./menu.js");',
        "route.js":
          'import { shell, starred } from "./barrel.js"; import { pill } from "./pill.js"; window.later = () => import("./later.js"); export default shell + pill + starred;',
        "barrel.js":
          'export { shell } from "./shell.js"; export { heavy } from "./heavy.js"; export * from "./star.js";',
        "shell.js": "export const shell = Math.random();",
        "heavy.js": "export const heavy = Math.random();",
        "star.js": "export const starred = Math.random();",
        "pill.js": "export const pill = Math.random();",
        "menu.js":
          'import { pill } from "./pill.js"; import { heavy } from "./heavy.js"; export default pill + heavy;',
        "thread.js":
          'import { shared } from "./shared.js"; import { timeline } from "./timeline.js"; window.diff = () => import("./diff.js"); export default shared + timeline;',
        "compose.js":
          'import { shared } from "./shared.js"; import { editor } from "./editor.js"; export default shared + editor;',
        "shared.js": "export const shared = Math.random();",
        "timeline.js": "export const timeline = Math.random();",
        "editor.js": "export const editor = Math.random();",
        "diff.js": "export default Math.random();",
        "later.js": "export default Math.random();",
      }).map(([name, source]) => writeFile(join(root, name), source)),
    );
    const output = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: {
        minify: false,
        write: false,
        rolldownOptions: {
          output: {
            advancedChunks: {
              groups: journeyChunkGroups(root, [
                { name: "workspace", entries: ["route.js"] },
                { name: "pages", entries: ["thread.js", "compose.js"] },
                { name: "thread-page", entries: ["thread.js"] },
                { name: "compose-page", entries: ["compose.js"] },
              ]),
            },
          },
        },
      },
    });
    const [result] = Array.isArray(output) ? output : [output];
    if (result === undefined || !("output" in result)) {
      throw new Error("expected a build result");
    }
    const chunks = result.output.filter(
      (item): item is Rolldown.OutputChunk => item.type === "chunk",
    );

    const workspace = chunkWith(chunks, "route.js");
    expect(chunkWith(chunks, "shell.js")).toBe(workspace);
    expect(chunkWith(chunks, "pill.js")).toBe(workspace);
    expect(chunkWith(chunks, "star.js")).toBe(workspace);
    expect(chunkWith(chunks, "menu.js")).not.toBe(workspace);
    expect(chunkWith(chunks, "heavy.js")).not.toBe(workspace);

    const thread = chunkWith(chunks, "thread.js");
    const compose = chunkWith(chunks, "compose.js");
    expect(chunkWith(chunks, "timeline.js")).toBe(thread);
    expect(chunkWith(chunks, "editor.js")).toBe(compose);
    const shared = chunkWith(chunks, "shared.js");
    expect([thread, compose]).not.toContain(shared);
    expect(staticClosure(chunks, thread.fileName)).not.toContain(
      compose.fileName,
    );
    expect(staticClosure(chunks, compose.fileName)).not.toContain(
      thread.fileName,
    );

    const diff = chunkWith(chunks, "diff.js");
    expect(diff).not.toBe(thread);
    expect(staticClosure(chunks, thread.fileName)).not.toContain(diff.fileName);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("splits sharedWith modules into their own chunk so unrelated routes do not import a full journey chunk", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bb-journey-")));
  try {
    await Promise.all(
      Object.entries({
        "index.html": '<script type="module" src="/main.js"></script>',
        "main.js":
          'window.thread = () => import("./thread.js"); window.settings = () => import("./settings.js");',
        "thread.js":
          'import { pref } from "./pref.js"; import { timeline } from "./timeline.js"; export default pref + timeline;',
        "settings.js": 'import { pref } from "./pref.js"; export default pref;',
        "pref.js": "export const pref = Math.random();",
        "timeline.js": "export const timeline = Math.random();",
      }).map(([name, source]) => writeFile(join(root, name), source)),
    );
    const output = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: {
        minify: false,
        write: false,
        rolldownOptions: {
          output: {
            advancedChunks: {
              groups: journeyChunkGroups(root, [
                {
                  name: "thread-shared",
                  entries: ["thread.js"],
                  sharedWith: ["settings.js"],
                },
                { name: "thread-page", entries: ["thread.js"] },
              ]),
            },
          },
        },
      },
    });
    const [result] = Array.isArray(output) ? output : [output];
    if (result === undefined || !("output" in result)) {
      throw new Error("expected a build result");
    }
    const chunks = result.output.filter(
      (item): item is Rolldown.OutputChunk => item.type === "chunk",
    );

    const thread = chunkWith(chunks, "thread.js");
    const settings = chunkWith(chunks, "settings.js");
    const pref = chunkWith(chunks, "pref.js");
    expect(chunkWith(chunks, "timeline.js")).toBe(thread);
    expect(pref).not.toBe(thread);
    expect(staticClosure(chunks, settings.fileName)).toContain(pref.fileName);
    expect(staticClosure(chunks, settings.fileName)).not.toContain(
      thread.fileName,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("unions entries and merges duplicate chunk names when unionEntries is set", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bb-journey-")));
  try {
    await Promise.all(
      Object.entries({
        "index.html": '<script type="module" src="/main.js"></script>',
        "main.js":
          'window.a = () => import("./a.js"); window.b = () => import("./b.js"); window.c = () => import("./c.js");',
        "a.js":
          'import { sharedA } from "./shared-a.js"; import { onlyA } from "./only-a.js"; export default sharedA + onlyA;',
        "b.js":
          'import { sharedB } from "./shared-b.js"; import { onlyB } from "./only-b.js"; export default sharedB + onlyB;',
        "c.js":
          'import { sharedA } from "./shared-a.js"; import { sharedB } from "./shared-b.js"; export default sharedA + sharedB;',
        "shared-a.js": "export const sharedA = Math.random();",
        "shared-b.js": "export const sharedB = Math.random();",
        "only-a.js": "export const onlyA = Math.random();",
        "only-b.js": "export const onlyB = Math.random();",
      }).map(([name, source]) => writeFile(join(root, name), source)),
    );
    const groups = journeyChunkGroups(root, [
      {
        name: "shared-with-c",
        entries: ["a.js", "b.js"],
        unionEntries: true,
        sharedWith: ["c.js"],
      },
      {
        name: "shared-with-c",
        entries: ["b.js"],
        sharedWith: ["c.js"],
      },
      { name: "chunk-a", entries: ["a.js"] },
      { name: "chunk-b", entries: ["b.js"] },
    ]);
    expect(groups).toHaveLength(3);

    const output = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: {
        minify: false,
        write: false,
        rolldownOptions: {
          output: {
            advancedChunks: {
              groups,
            },
          },
        },
      },
    });
    const [result] = Array.isArray(output) ? output : [output];
    if (result === undefined || !("output" in result)) {
      throw new Error("expected a build result");
    }
    const chunks = result.output.filter(
      (item): item is Rolldown.OutputChunk => item.type === "chunk",
    );

    const chunkA = chunkWith(chunks, "a.js");
    const chunkB = chunkWith(chunks, "b.js");
    const chunkC = chunkWith(chunks, "c.js");
    const sharedAChunk = chunkWith(chunks, "shared-a.js");
    const sharedBChunk = chunkWith(chunks, "shared-b.js");
    expect(sharedAChunk).toBe(sharedBChunk);
    expect(chunkWith(chunks, "only-a.js")).toBe(chunkA);
    expect(chunkWith(chunks, "only-b.js")).toBe(chunkB);
    expect(staticClosure(chunks, chunkC.fileName)).toContain(
      sharedAChunk.fileName,
    );
    expect(staticClosure(chunks, chunkC.fileName)).not.toContain(
      chunkA.fileName,
    );
    expect(staticClosure(chunks, chunkC.fileName)).not.toContain(
      chunkB.fileName,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("selectively follows pure import-and-export barrels even when unused barrel entries are pruned", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bb-journey-")));
  try {
    await Promise.all(
      Object.entries({
        "index.html": '<script type="module" src="/main.js"></script>',
        "main.js":
          'window.route = () => import("./route.js"); window.badge = () => import("./badge.js");',
        "route.js":
          'import { usedInRoute } from "./barrel.js"; export default usedInRoute;',
        "badge.js":
          'import { usedInBadge } from "./barrel.js"; export default usedInBadge;',
        "barrel.js":
          'import { usedInRoute } from "./z-route-only.js"; import { usedInBadge } from "./a-badge-only.js"; import { unused } from "./m-unused.js"; export { usedInRoute, usedInBadge, unused };',
        "z-route-only.js": "export const usedInRoute = Math.random();",
        "a-badge-only.js": "export const usedInBadge = Math.random();",
        "m-unused.js": "export const unused = Math.random();",
      }).map(([name, source]) => writeFile(join(root, name), source)),
    );
    const output = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: {
        minify: false,
        write: false,
        rolldownOptions: {
          output: {
            advancedChunks: {
              groups: journeyChunkGroups(root, [
                {
                  name: "route-shared",
                  entries: ["route.js"],
                  sharedWith: ["badge.js"],
                },
                { name: "route-chunk", entries: ["route.js"] },
                { name: "badge-chunk", entries: ["badge.js"] },
              ]),
            },
          },
        },
      },
    });
    const [result] = Array.isArray(output) ? output : [output];
    if (result === undefined || !("output" in result)) {
      throw new Error("expected a build result");
    }
    const chunks = result.output.filter(
      (item): item is Rolldown.OutputChunk => item.type === "chunk",
    );

    const routeChunk = chunkWith(chunks, "route.js");
    const badgeChunk = chunkWith(chunks, "badge.js");
    expect(chunkWith(chunks, "z-route-only.js")).toBe(routeChunk);
    expect(chunkWith(chunks, "a-badge-only.js")).toBe(badgeChunk);
    expect(staticClosure(chunks, routeChunk.fileName)).not.toContain(
      badgeChunk.fileName,
    );
    expect(staticClosure(chunks, badgeChunk.fileName)).not.toContain(
      routeChunk.fileName,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
