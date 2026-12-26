import { highlight } from "sugar-high";
import { describe, expect, it, vi } from "vitest";
import { highlightMarkdownCode } from "./markdown-code-highlight.js";

vi.mock("sugar-high", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sugar-high")>();
  return { ...actual, highlight: vi.fn(actual.highlight) };
});

function tokens(html: string): Array<[string, string]> {
  return [
    ...html.matchAll(/class="sh__token--(\w+)"[^>]*>([^<]*)<\/span>/g),
  ].map((match) => [match[1]!, match[2]!]);
}

function tokenTypes(html: string): string[] {
  return tokens(html).map(([type]) => type);
}

describe("highlightMarkdownCode", () => {
  const shell = "# install the plugin\nbb plugin install ./plugins/monokai";

  it.each(["sh", "bash", "shell", "zsh", "console", "shellscript"])(
    "lexes a `#` comment in a %s fence as a comment, not a JS sign",
    (language) => {
      const html = highlightMarkdownCode({ code: shell, language });
      expect(tokens(html)).toContainEqual(["comment", "# install the plugin"]);
      expect(tokenTypes(html)).not.toContain("string");
    },
  );

  it.each([null, "elixir"])(
    "keeps the JavaScript lexer for a fence with language %j",
    (language) => {
      const html = highlightMarkdownCode({
        code: "const a = 1 // hi",
        language,
      });
      expect(tokens(html)).toContainEqual(["keyword", "const"]);
      expect(tokens(html)).toContainEqual(["comment", "// hi"]);
    },
  );

  it("keeps the previously mapped aliases highlighted", () => {
    expect(
      tokens(highlightMarkdownCode({ code: "# c\nx = 1", language: "py" })),
    ).toContainEqual(["comment", "# c"]);
    expect(
      tokens(highlightMarkdownCode({ code: "int main() {}", language: "hpp" })),
    ).toContainEqual(["class", "int"]);
    expect(
      tokens(
        highlightMarkdownCode({ code: "a { color: red }", language: "less" }),
      ),
    ).toContainEqual(["property", "color"]);
    expect(
      tokens(highlightMarkdownCode({ code: "fun f() {}", language: "kt" })),
    ).toContainEqual(["keyword", "fun"]);
  });

  it("highlights languages agents emit that v1 never mapped", () => {
    expect(
      tokens(
        highlightMarkdownCode({ code: "# top\nkey: v", language: "yaml" }),
      ),
    ).toContainEqual(["comment", "# top"]);
    expect(
      tokens(
        highlightMarkdownCode({ code: "-- c\nSELECT 1", language: "sql" }),
      ),
    ).toContainEqual(["comment", "-- c"]);
  });

  it("highlights a repeated code block once per language", () => {
    const code = "# cached note\nconst cached = 1;";
    vi.mocked(highlight).mockClear();

    const typescript = highlightMarkdownCode({ code, language: "ts" });
    expect(highlightMarkdownCode({ code, language: "ts" })).toBe(typescript);
    expect(highlight).toHaveBeenCalledTimes(1);

    const shell = highlightMarkdownCode({ code, language: "sh" });
    expect(highlight).toHaveBeenCalledTimes(2);
    expect(tokens(shell)).toContainEqual(["comment", "# cached note"]);
    expect(tokens(typescript)).not.toContainEqual(["comment", "# cached note"]);
    expect(highlightMarkdownCode({ code, language: "sh" })).toBe(shell);
    expect(highlightMarkdownCode({ code, language: null })).not.toBe(shell);
    expect(highlight).toHaveBeenCalledTimes(3);
  });

  it("recomputes code over 128_000 characters and markup over the character budget without evicting cached blocks", () => {
    const thousandLines = "const value = compute(input, { flag: true });\n"
      .repeat(1000)
      .trimEnd();
    const longest = " ".repeat(128_000);
    const tooLong = " ".repeat(128_001);
    const withinBudget = "a+".repeat(26_000);
    const overBudget = "a+".repeat(28_000);
    vi.mocked(highlight).mockClear();

    for (const code of [thousandLines, thousandLines, longest, longest]) {
      highlightMarkdownCode({ code, language: null });
    }
    expect(highlight).toHaveBeenCalledTimes(2);

    const tooLongHtml = highlightMarkdownCode({
      code: tooLong,
      language: null,
    });
    expect(tooLong.length + tooLongHtml.length).toBeLessThan(4_000_000);
    highlightMarkdownCode({ code: tooLong, language: null });
    expect(highlight).toHaveBeenCalledTimes(4);

    const withinHtml = highlightMarkdownCode({
      code: withinBudget,
      language: "js",
    });
    expect(withinBudget.length + withinHtml.length).toBeLessThan(3_900_000);
    const overHtml = highlightMarkdownCode({
      code: overBudget,
      language: "js",
    });
    expect(overHtml.length).toBeGreaterThan(4_050_000);
    highlightMarkdownCode({ code: overBudget, language: "js" });
    expect(highlight).toHaveBeenCalledTimes(7);

    highlightMarkdownCode({ code: withinBudget, language: "js" });
    expect(highlight).toHaveBeenCalledTimes(7);
  });

  it("recomputes the least recently used code block past 128 entries and past the character budget", () => {
    const countBlock = (index: number) =>
      `const countEntry${index} = ${index};`;
    for (let index = 0; index < 129; index += 1) {
      highlightMarkdownCode({ code: countBlock(index), language: "js" });
    }
    vi.mocked(highlight).mockClear();

    highlightMarkdownCode({ code: countBlock(1), language: "js" });
    highlightMarkdownCode({ code: countBlock(128), language: "js" });
    expect(highlight).not.toHaveBeenCalled();
    highlightMarkdownCode({ code: countBlock(0), language: "js" });
    expect(highlight).toHaveBeenCalledTimes(1);
    highlightMarkdownCode({ code: countBlock(1), language: "js" });
    expect(highlight).toHaveBeenCalledTimes(1);
    highlightMarkdownCode({ code: countBlock(2), language: "js" });
    expect(highlight).toHaveBeenCalledTimes(2);

    const budgetBlock = (index: number) =>
      `const budget${index} = 0${"+a".repeat(1_500)};`;
    let distinctChars = 0;
    for (let index = 0; index < 20; index += 1) {
      const code = budgetBlock(index);
      distinctChars +=
        code.length + highlightMarkdownCode({ code, language: "ts" }).length;
    }
    expect(distinctChars).toBeGreaterThan(4_000_000);
    vi.mocked(highlight).mockClear();

    highlightMarkdownCode({ code: budgetBlock(19), language: "ts" });
    expect(highlight).not.toHaveBeenCalled();
    highlightMarkdownCode({ code: countBlock(1), language: "js" });
    expect(highlight).toHaveBeenCalledTimes(1);
  });

  it("matches full highlight byte-for-byte while streaming multi-line TypeScript, Python, and SQL blocks in O(L)", () => {
    const tsLines = [
      "export interface StreamSample {",
      "  id: string;",
      "  /* multi-line",
      "     block comment */",
      "  label: string;",
      "}",
      "const template = `hello",
      "  ${String(42)}",
      "  world`;",
      "const chained = value",
      "  .trim()",
      "  .toLowerCase();",
      ...Array.from(
        { length: 40 },
        (_, i) => `export const line_${i}: number = ${i} + 1;`,
      ),
    ];
    let totalHighlightedChars = 0;
    const actualHighlight = vi.mocked(highlight).getMockImplementation()!;
    vi.mocked(highlight).mockImplementation((code, options) => {
      totalHighlightedChars += code.length;
      return actualHighlight(code, options);
    });
    vi.mocked(highlight).mockClear();

    let streamedHtml = "";
    for (let i = 1; i <= tsLines.length; i += 1) {
      const partial = tsLines.slice(0, i).join("\n");
      streamedHtml = highlightMarkdownCode({ code: partial, language: "ts" });
    }
    const fullTs = tsLines.join("\n");
    const expectedTs = actualHighlight(fullTs, { lang: "typescript" });
    expect(streamedHtml).toBe(expectedTs);
    expect(totalHighlightedChars).toBeLessThan(fullTs.length * 3);

    const trailingNlTs = `${fullTs}\n`;
    expect(highlightMarkdownCode({ code: trailingNlTs, language: "ts" })).toBe(
      actualHighlight(trailingNlTs, { lang: "typescript" }),
    );

    const pyLines = [
      '"""',
      "multi-line docstring",
      '"""',
      "# comment",
      "def greet(name):",
      '    return f"hi {name}"',
    ];
    let pyHtml = "";
    for (let i = 1; i <= pyLines.length; i += 1) {
      pyHtml = highlightMarkdownCode({
        code: pyLines.slice(0, i).join("\n"),
        language: "py",
      });
    }
    expect(pyHtml).toBe(
      actualHighlight(pyLines.join("\n"), { lang: "python" }),
    );

    const sqlLines = [
      "/* query header",
      "   continued */",
      "-- line comment",
      "SELECT id, name",
      "FROM items;",
    ];
    let sqlHtml = "";
    for (let i = 1; i <= sqlLines.length; i += 1) {
      sqlHtml = highlightMarkdownCode({
        code: sqlLines.slice(0, i).join("\n"),
        language: "sql",
      });
    }
    expect(sqlHtml).toBe(actualHighlight(sqlLines.join("\n"), { lang: "sql" }));
  });
});
