import { describe, expect, it } from "vitest";
import {
  absoluteTreePath,
  buildTree,
  filterTree,
  flattenVisibleTree,
  treeRelativePath,
} from "./file-tree.js";

describe("buildTree", () => {
  it("nests flat paths and sorts directories before files", () => {
    const tree = buildTree([
      { path: "readme.md", kind: "file" },
      { path: "src", kind: "directory" },
      { path: "src/index.ts", kind: "file" },
      { path: "src/lib", kind: "directory" },
      { path: "src/lib/util.ts", kind: "file" },
    ]);

    expect(tree.map((node) => node.name)).toEqual(["src", "readme.md"]);
    const src = tree[0]!;
    expect(src.children.map((node) => node.name)).toEqual(["lib", "index.ts"]);
    expect(src.children[0]!.children[0]!.path).toBe("src/lib/util.ts");
  });

  it("synthesises directories that the listing omitted", () => {
    const tree = buildTree([{ path: "a/b/c.ts", kind: "file" }]);

    expect(tree).toHaveLength(1);
    expect(tree[0]!.kind).toBe("directory");
    expect(tree[0]!.children[0]!.path).toBe("a/b");
    expect(tree[0]!.children[0]!.children[0]!.path).toBe("a/b/c.ts");
  });

  it("matches localeCompare base sensitivity across case, punctuation, digits, and Unicode", () => {
    const names = [
      "zeta.ts",
      "Alpha.ts",
      "beta.ts",
      "alpha-2.ts",
      "alpha_1.ts",
      "alpha.ts",
      ".env",
      "_internal.ts",
      "-dash.ts",
      "10-num.ts",
      "2-num.ts",
      "café.ts",
      "cafe.ts",
      "cafe\u0301-next.ts",
      "Über.ts",
      "under.ts",
      "α.ts",
      "Ω.ts",
    ];
    const entries = [
      { path: "Z-dir/a.ts", kind: "file" as const },
      { path: "a-dir/a.ts", kind: "file" as const },
      { path: "_dir/a.ts", kind: "file" as const },
      { path: "é-dir/a.ts", kind: "file" as const },
      ...names.map((name) => ({ path: name, kind: "file" as const })),
    ];

    const tree = buildTree(entries);
    const dirNames = tree
      .filter((node) => node.kind === "directory")
      .map((node) => node.name);
    const fileNames = tree
      .filter((node) => node.kind === "file")
      .map((node) => node.name);

    const expectedDirs = ["Z-dir", "a-dir", "_dir", "é-dir"].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
    const expectedFiles = [...names].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );

    expect(tree.slice(0, expectedDirs.length).map((n) => n.name)).toEqual(
      expectedDirs,
    );
    expect(dirNames).toEqual(expectedDirs);
    expect(fileNames).toEqual(expectedFiles);
  });
});

describe("flattenVisibleTree", () => {
  it("flattens only expanded directories with accurate depth and open flags", () => {
    const tree = buildTree([
      { path: "src/a/one.ts", kind: "file" },
      { path: "src/b/two.ts", kind: "file" },
      { path: "README.md", kind: "file" },
    ]);

    expect(
      flattenVisibleTree(tree, new Set()).map((row) => ({
        path: row.node.path,
        level: row.level,
        isOpen: row.isOpen,
      })),
    ).toEqual([
      { path: "src", level: 0, isOpen: false },
      { path: "README.md", level: 0, isOpen: false },
    ]);

    expect(
      flattenVisibleTree(tree, new Set(["src", "src/a"])).map((row) => ({
        path: row.node.path,
        level: row.level,
        isOpen: row.isOpen,
      })),
    ).toEqual([
      { path: "src", level: 0, isOpen: true },
      { path: "src/a", level: 1, isOpen: true },
      { path: "src/a/one.ts", level: 2, isOpen: false },
      { path: "src/b", level: 1, isOpen: false },
      { path: "README.md", level: 0, isOpen: false },
    ]);
  });
});

describe("filterTree", () => {
  const tree = buildTree([
    { path: "src/index.ts", kind: "file" },
    { path: "src/ui/button.tsx", kind: "file" },
    { path: "docs/guide.md", kind: "file" },
  ]);

  it("keeps matches with the directories leading to them, and says which to open", () => {
    const filtered = filterTree(tree, "button");

    expect(filtered.nodes.map((node) => node.name)).toEqual(["src"]);
    expect([...filtered.expand].sort()).toEqual(["src", "src/ui"]);
  });

  it("matches on the whole relative path, not just the file name", () => {
    const filtered = filterTree(tree, "src/ui");

    expect(filtered.nodes.map((node) => node.name)).toEqual(["src"]);
    expect(filtered.nodes[0]!.children.map((node) => node.path)).toEqual([
      "src/ui",
    ]);
  });
});

describe("tree paths", () => {
  it.each([
    { root: "/repo/src", absolute: "/repo/src/lib/util.ts" },
    { root: "/", absolute: "/util.ts" },
    { root: "C:\\repo", absolute: "C:\\repo\\lib\\util.ts" },
    { root: "C:\\", absolute: "C:\\util.ts" },
  ])("round-trips entries under $root", ({ root, absolute }) => {
    const entry = treeRelativePath(root, absolute);
    expect(entry).not.toBeNull();
    expect(entry).not.toContain("\\");
    expect(absoluteTreePath(root, entry!)).toBe(absolute);
  });

  it("does not map a sibling folder that shares the root's prefix", () => {
    expect(treeRelativePath("/repo/src", "/repo/src-old/util.ts")).toBeNull();
  });
});
