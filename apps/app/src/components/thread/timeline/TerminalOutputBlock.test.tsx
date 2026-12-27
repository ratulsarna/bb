// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import Convert from "ansi-to-html";
import { afterEach, expect, it, vi } from "vitest";
import { sanitizeTerminalOutput } from "@bb/text-utils";
import {
  TerminalOutputBlock,
  addBackgroundContrastColors,
  advanceTerminalOutputStreamState,
  type TerminalOutputStreamState,
} from "./TerminalOutputBlock";

afterEach(cleanup);

function renderOutput(output: string): HTMLElement {
  const { container } = render(
    <TerminalOutputBlock
      commandLine=""
      exitCode={null}
      metadataLines={[]}
      output={output}
      streaming={false}
    />,
  );
  return container;
}

it("renders control sequences from real CLI output without leaking them as text", () => {
  const container = renderOutput(
    "\u001b[?25l\u001b]0;pnpm test\u0007\u001b]8;;file:///repo/a.ts\u001b\\\u001b[35ma.ts\u001b[0m\u001b]8;;\u001b\\\r\n" +
      "\u001b[1G\u001b[0KProgress 50%\rProgress 100%\u001b(B\r\n\u001b[?25h",
  );

  expect(container.textContent).toBe("a.ts\nProgress 100%\n");
  expect(container.innerHTML).toContain(
    '<span style="color:var(--ansi-5)">a.ts</span>',
  );
});

it("keeps combined and colon-form colours and ignores underline colours", () => {
  const container = renderOutput(
    "\u001b[1;38;5;196mhot\u001b[0m \u001b[38:2::0:128:255mcool\u001b[0m \u001b[4;58;2;255;0;31mwavy\u001b[0m\n",
  );

  expect(container.textContent).toBe("hot cool wavy\n");
  const html = container.innerHTML;
  expect(html).toContain('<b><span style="color:#ff0000">hot</span></b>');
  expect(html).toContain('<span style="color:#0080ff">cool</span>');
  expect(html).toContain("<u>wavy</u>");
  expect(html).not.toContain("var(--ansi-1)");
});

it.each(["", "\u001b[32m"])(
  "avoids background replacement passes for output without backgrounds (%j)",
  (prefix) => {
    const text = "build <ok> & ready\n".repeat(1_800);
    const replaceAll = vi.spyOn(String.prototype, "replaceAll");
    try {
      const container = renderOutput(`${prefix}${text}`);

      expect(container.textContent).toBe(text);
      expect(container.innerHTML).toContain("&lt;ok&gt; &amp; ready");
      expect(
        replaceAll.mock.calls.filter(
          ([pattern]) =>
            typeof pattern === "string" &&
            pattern.startsWith("background-color:"),
        ),
      ).toHaveLength(0);
    } finally {
      replaceAll.mockRestore();
    }
  },
);

it.each(Array.from({ length: 16 }, (_, index) => index))(
  "keeps contrast foregrounds for ANSI background %i",
  (colorIndex) => {
    const code = colorIndex < 8 ? 40 + colorIndex : 100 + colorIndex - 8;
    const container = renderOutput(`\u001b[${code}mreadable\u001b[0m`);

    expect(container.textContent).toBe("readable");
    expect(container.innerHTML).toContain(
      `background-color:var(--ansi-${colorIndex});color:var(--ansi-bg-fg-${colorIndex})`,
    );
  },
);

it("does not leak contrast foregrounds after resetting an ANSI background", () => {
  const container = renderOutput("\u001b[41mred\u001b[49mdefault\u001b[0m");

  expect(container.textContent).toBe("reddefault");
  expect(container.innerHTML).toContain(
    '<span style="background-color:var(--ansi-1);color:var(--ansi-bg-fg-1)">red</span>default',
  );
});

it("matches legacy sequential addBackgroundContrastColors byte-for-byte", () => {
  const legacyAddBackgroundContrastColors = (html: string): string => {
    if (!html.includes("background-color:")) return html;
    let out = html;
    for (let colorIndex = 0; colorIndex < 16; colorIndex += 1) {
      const style = `background-color:var(--ansi-${colorIndex})`;
      out = out.replaceAll(
        style,
        `${style};color:var(--ansi-bg-fg-${colorIndex})`,
      );
    }
    return out.replaceAll(
      "background-color:var(--background)",
      "background-color:var(--background);color:var(--foreground)",
    );
  };

  const sample = [
    ...Array.from(
      { length: 16 },
      (_, index) =>
        `<span style="background-color:var(--ansi-${index})">c${index}</span>`,
    ),
    '<span style="background-color:var(--background)">reset</span>',
    '<span style="background-color:var(--ansi-1);background-color:var(--ansi-10);background-color:var(--ansi-15)">multi</span>',
    '<span style="color:var(--ansi-3)">fg-only</span>',
  ].join("\n");

  expect(addBackgroundContrastColors(sample)).toBe(
    legacyAddBackgroundContrastColors(sample),
  );
});

it("streams multiline SGR carry-over incrementally without replacing committed DOM chunks", () => {
  const fullConverter = new Convert({
    escapeXML: true,
    newline: false,
    stream: false,
    fg: "var(--muted-foreground)",
    bg: "var(--background)",
    colors: Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [index, `var(--ansi-${index})`]),
    ),
  });

  const deltas = [
    "\u001b[1;32;44mline 1\n",
    "line 2 continues style\npar",
    "tial line 3\u001b[39m default fg\n",
    "\u001b[0mplain line 4\n",
  ];

  let accumulated = "";
  let streamState: TerminalOutputStreamState | null = null;
  const { container, rerender } = render(
    <TerminalOutputBlock
      commandLine=""
      exitCode={null}
      metadataLines={[]}
      output=""
      streaming
    />,
  );

  let firstCommittedSpan: Element | null = null;

  for (const delta of deltas) {
    accumulated += delta;
    streamState = advanceTerminalOutputStreamState(streamState, accumulated);
    const concatenatedHtml =
      streamState.chunks.map((chunk) => chunk.html).join("") +
      streamState.activeHtml;
    const expectedFullHtml = addBackgroundContrastColors(
      fullConverter.toHtml(sanitizeTerminalOutput(accumulated)),
    );
    expect(concatenatedHtml).toBe(expectedFullHtml);

    rerender(
      <TerminalOutputBlock
        commandLine=""
        exitCode={null}
        metadataLines={[]}
        output={accumulated}
        streaming
      />,
    );

    const outputContainer = container.querySelector(".whitespace-pre > div");
    expect(outputContainer).not.toBeNull();
    if (firstCommittedSpan === null) {
      firstCommittedSpan = outputContainer!.firstElementChild;
    } else {
      expect(outputContainer!.firstElementChild).toBe(firstCommittedSpan);
    }
  }

  expect(container.textContent).toBe(
    "line 1\nline 2 continues style\npartial line 3 default fg\nplain line 4\n",
  );
});

it("matches full emulation across carriage-return progress bars, cursor-up redraws, and screen clears", () => {
  const fullConverter = new Convert({
    escapeXML: true,
    newline: false,
    stream: false,
    fg: "var(--muted-foreground)",
    bg: "var(--background)",
    colors: Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [index, `var(--ansi-${index})`]),
    ),
  });

  const scenarios = [
    [
      "Step 1\n",
      "Progress  10%",
      "\rProgress  55%",
      "\rProgress 100%\n",
      "Step 2\n",
    ],
    [
      "Progress: resolved \u001b[96m1\u001b[39m\r\n",
      "\u001b[1APackages: \u001b[32m+3\u001b[39m\u001b[0K\r\n",
      "Done\r\n",
    ],
    [
      "\u001b[33mLine A\u001b[0m\nLine B\n",
      "\u001b[2A\u001b[0JRewritten A\n",
      "Line C\n",
    ],
    ["before clear\n", "\u001b[2Jafter 2J\n", "still appending\n"],
  ];

  for (const deltas of scenarios) {
    let accumulated = "";
    let state: TerminalOutputStreamState | null = null;
    for (const delta of deltas) {
      accumulated += delta;
      state = advanceTerminalOutputStreamState(state, accumulated);
      const actualHtml =
        state.chunks.map((chunk) => chunk.html).join("") + state.activeHtml;
      const expectedHtml = addBackgroundContrastColors(
        fullConverter.toHtml(sanitizeTerminalOutput(accumulated)),
      );
      expect(actualHtml).toBe(expectedHtml);
    }
  }
});
