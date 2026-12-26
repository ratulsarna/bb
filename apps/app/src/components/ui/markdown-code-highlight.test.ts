import { highlight, type LanguageName } from "sugar-high";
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

  it("maintains exact full-block HTML parity when streaming chunk-by-chunk across TS, JS, Python, Rust, Bash, JSON, CSS, HTML, Go, and SQL", () => {
    const actualHighlight = vi.mocked(highlight).getMockImplementation()!;
    const cases: Array<{
      language: string;
      resolved: LanguageName;
      code: string;
    }> = [
      {
        language: "ts",
        resolved: "typescript",
        code: [
          "/* header",
          "   multi-line comment */",
          "// single line comment before code",
          "export interface Item<T> {",
          "  id: string;",
          "  value: T;",
          "}",
          'const pattern = /foo"bar\\/baz\\n[a-z]/gi;',
          "const nested = `outer ${`inner ${String(1)}`}",
          "  second line`;",
          'const escaped = "line1\\\\";',
          "export function render(name: string) {",
          "  return (",
          '    <section className="card">',
          "      <span>{name}</span>",
          "    </section>",
          "  );",
          "}",
        ].join("\n"),
      },
      {
        language: "js",
        resolved: "javascript",
        code: [
          "// JS module with regex, template literals, and chained calls",
          "const matcher = /^https?:\\/\\/[^\"']+$/i;",
          "export function formatList(items) {",
          "  const header = `Total: ${items.length}",
          "---`;",
          "  return items",
          "    .filter((x) => matcher.test(x))",
          "    .map((x) => `${header}\\n${x}`);",
          "}",
        ].join("\n"),
      },
      {
        language: "py",
        resolved: "python",
        code: [
          '"""',
          "Module docstring spanning",
          'multiple lines with "quotes"',
          '"""',
          "# helper function",
          "def normalize(items):",
          '    escaped = "a\\\\" + \\',
          '        "b"',
          "    return [item.strip() for item in items]",
        ].join("\n"),
      },
      {
        language: "rust",
        resolved: "rust",
        code: [
          "/* Rust module comment",
          "   continued */",
          "// lifetime + char literal + raw string",
          "pub fn first_token<'a>(input: &'a str) -> &'a str {",
          "    let sep: char = '\\n';",
          '    let raw = r#"hello',
          '    "quoted" raw line',
          '    "#;',
          "    let _ = (sep, raw);",
          "    input.trim()",
          "}",
        ].join("\n"),
      },
      {
        language: "bash",
        resolved: "shell",
        code: [
          "# deploy script",
          "set -euo pipefail",
          'MSG="hello \\',
          'world"',
          "cat <<EOF",
          "line inside heredoc",
          "EOF",
          'echo "$MSG"',
        ].join("\n"),
      },
      {
        language: "json",
        resolved: "json",
        code: [
          "{",
          '  "name": "bb-stream",',
          '  "enabled": true,',
          '  "count": 42,',
          '  "nested": {',
          '    "escaped": "a\\\\b\\"c"',
          "  }",
          "}",
        ].join("\n"),
      },
      {
        language: "css",
        resolved: "css",
        code: [
          "/* theme block",
          "   comment */",
          ".card {",
          "  color: #112233;",
          "  padding: 8px 12px;",
          "}",
          "@media (min-width: 768px) {",
          "  .card:hover {",
          "    opacity: 0.9;",
          "  }",
          "}",
        ].join("\n"),
      },
      {
        language: "html",
        resolved: "html",
        code: [
          "<!-- multi-line",
          "     HTML comment -->",
          '<div class="panel"',
          '     data-role="preview">',
          "  <style>",
          "    .panel { color: #ff00aa; }",
          "  </style>",
          "  <script>",
          "    const ready = true;",
          "  </script>",
          "</div>",
        ].join("\n"),
      },
      {
        language: "go",
        resolved: "go",
        code: [
          "/* Go package",
          "   comment */",
          "package main",
          "// raw backtick string and normal function",
          'import "fmt"',
          "func main() {",
          '  query := `SELECT "id"',
          "  FROM events`",
          "  fmt.Println(query)",
          "}",
        ].join("\n"),
      },
      {
        language: "sql",
        resolved: "sql",
        code: [
          "/* multi-line",
          "   SQL header */",
          "-- filter active rows",
          "SELECT id, title",
          "FROM threads",
          "WHERE title <> 'it''s fine'",
          "ORDER BY id DESC;",
        ].join("\n"),
      },
    ];

    for (const testCase of cases) {
      const chunkSize = 11;
      let streamedHtml = "";
      for (let end = chunkSize; end < testCase.code.length; end += chunkSize) {
        streamedHtml = highlightMarkdownCode({
          code: testCase.code.slice(0, end),
          language: testCase.language,
          streaming: true,
        });
      }
      streamedHtml = highlightMarkdownCode({
        code: testCase.code,
        language: testCase.language,
        streaming: true,
      });
      const expected = actualHighlight(testCase.code, {
        lang: testCase.resolved,
      });
      expect(streamedHtml, `streaming parity for ${testCase.language}`).toBe(
        expected,
      );
      expect(
        highlightMarkdownCode({
          code: testCase.code,
          language: testCase.language,
          streaming: false,
        }),
        `settled parity for ${testCase.language}`,
      ).toBe(expected);
    }
  });

  it("highlights completed non-streaming blocks directly in full without prefix splitting", () => {
    const prefix = "const settledPrefixA = 1;\nconst settledPrefixB = 2;\n";
    const full = `${prefix}const settledTail = 3;`;
    highlightMarkdownCode({ code: prefix, language: "ts", streaming: true });
    vi.mocked(highlight).mockClear();

    const html = highlightMarkdownCode({
      code: full,
      language: "ts",
      streaming: false,
    });
    expect(highlight).toHaveBeenCalledTimes(1);
    expect(highlight).toHaveBeenCalledWith(full, { lang: "typescript" });
    expect(html).toContain("settledTail");
  });
});
