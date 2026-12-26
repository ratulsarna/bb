import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = dirname(fileURLToPath(import.meta.url));
const appCss = readFileSync(join(srcDir, "app.css"), "utf8");
const distAssetsDir = join(srcDir, "..", "dist", "assets");

function findUnanchoredHasSelectors(css: string): string[] {
  const unanchored: string[] = [];
  const scan = (source: string): void => {
    let start = 0;
    let parenDepth = 0;
    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char === "/" && source[index + 1] === "*") {
        const end = source.indexOf("*/", index + 2);
        if (end < 0) break;
        if (
          parenDepth === 0 &&
          source.slice(start, index).trim().length === 0
        ) {
          start = end + 2;
        }
        index = end + 1;
        continue;
      }
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === '"' || char === "'") {
        const quote = char;
        for (index += 1; index < source.length; index += 1) {
          if (source[index] === "\\") {
            index += 1;
            continue;
          }
          if (source[index] === quote) break;
        }
        continue;
      }
      if (char === "(") parenDepth += 1;
      else if (char === ")") parenDepth -= 1;
      else if (parenDepth === 0 && char === ";") start = index + 1;
      else if (parenDepth === 0 && char === "{") {
        let braceDepth = 0;
        let blockEnd = index;
        for (let inner = index; inner < source.length; inner += 1) {
          const c = source[inner];
          if (c === "\\") {
            inner += 1;
            continue;
          }
          if (c === '"' || c === "'") {
            const quote = c;
            for (inner += 1; inner < source.length; inner += 1) {
              if (source[inner] === "\\") {
                inner += 1;
                continue;
              }
              if (source[inner] === quote) break;
            }
            continue;
          }
          if (c === "{") braceDepth += 1;
          else if (c === "}") {
            braceDepth -= 1;
            if (braceDepth === 0) {
              blockEnd = inner;
              break;
            }
          }
        }
        const prelude = source.slice(start, index).trim();
        const body = source.slice(index + 1, blockEnd);
        if (prelude.startsWith("@")) {
          const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
          if (
            [
              "layer",
              "media",
              "supports",
              "container",
              "scope",
              "starting-style",
            ].includes(name)
          ) {
            scan(body);
          }
        } else if (prelude.includes(":has(")) {
          let armStart = 0;
          let depth = 0;
          for (let cursor = 0; cursor <= prelude.length; cursor += 1) {
            const c = prelude[cursor];
            if (c === "\\") {
              cursor += 1;
              continue;
            }
            if (c === "(" || c === "[") depth += 1;
            else if (c === ")" || c === "]") depth -= 1;
            else if (cursor === prelude.length || (c === "," && depth === 0)) {
              const arm = prelude.slice(armStart, cursor).trim();
              if (/^:not\(:has\(/.test(arm) || /^:has\(/.test(arm)) {
                unanchored.push(arm);
              }
              armStart = cursor + 1;
            }
          }
        }
        index = blockEnd;
        start = index + 1;
      }
    }
  };
  scan(css);
  return unanchored;
}

describe("app.css scrollbar and compiled selector hygiene", () => {
  it("computes scrollbar thumb colors on theme roots instead of universal *", () => {
    expect(appCss).toMatch(
      /:root,\s*\.light,\s*\.dark\s*\{[^}]*--bb-scrollbar-thumb:\s*color-mix\([^)]+\)[^}]*scrollbar-color:\s*var\(--bb-scrollbar-thumb\)\s+transparent/s,
    );
    const universalMatch = /\n\s*\*\s*\{([^}]*)\}/s.exec(appCss);
    expect(universalMatch).not.toBeNull();
    expect(universalMatch?.[1]).toContain("scrollbar-width: thin");
    expect(universalMatch?.[1]).not.toContain("scrollbar-color");
    expect(universalMatch?.[1]).not.toContain("color-mix");
  });

  it("restores inherited scrollbar-color on children of transient scroll containers with zero specificity", () => {
    expect(appCss).toMatch(
      /:where\(\s*\.thread-scrollbar,\s*\.transient-scrollbar,\s*\[data-vaul-drawer-direction\]\s+\[data-sidebar="content"\]\s*\)\s*>\s*\*\s*\{\s*scrollbar-color:\s*var\(--bb-scrollbar-thumb\)\s+transparent;\s*\}/s,
    );
  });

  it("emits zero unanchored :has() or :not(:has()) rules in built host CSS when dist exists", () => {
    if (!existsSync(distAssetsDir)) return;
    const indexCss = readdirSync(distAssetsDir).find((file) =>
      /^index-.*\.css$/.test(file),
    );
    if (indexCss === undefined) return;
    const compiled = readFileSync(join(distAssetsDir, indexCss), "utf8");
    expect(findUnanchoredHasSelectors(compiled)).toEqual([]);
    expect(compiled).not.toMatch(/\*\{[^}]*scrollbar-color/);
  });
});
