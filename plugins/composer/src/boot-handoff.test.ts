import { describe, expect, it } from "vitest";
import type {
  ComposerDraft,
  ExperimentalComposerInput,
} from "@get-bb/plugin-sdk/app";
import {
  buildBootTypeaheadTriggers,
  findBootActiveTrigger,
  hasQuoteLine,
  htmlNeedsRichPaste,
  needsFullEditorForState,
  textHasThreadLinkCandidate,
} from "./boot-handoff";

function minimalInput(
  overrides: Partial<ExperimentalComposerInput> = {},
): ExperimentalComposerInput {
  return {
    surface: "new-thread",
    mentionTriggers: ["@"],
    commandTriggers: ["/"],
    resolveMentionLink: () => null,
    submission: {
      enter: {
        kind: "send",
        requiresInput: true,
        run: () => {},
        shortcut: { label: "Enter", ariaKeyshortcuts: "Enter" },
      },
      modifier: null,
      showModifierInMenu: false,
    },
    mentionMenuPlacement: "bottom",
    ...overrides,
  };
}

describe("boot-handoff helpers", () => {
  it("detects mention and command triggers at caret", () => {
    const triggers = buildBootTypeaheadTriggers(["@"], ["/"]);

    expect(findBootActiveTrigger("hello @src", 10, 10, triggers)).toEqual({
      char: "@",
      kind: "mention",
      query: "src",
      from: 6,
      to: 10,
    });

    expect(findBootActiveTrigger("/plan", 5, 5, triggers)).toEqual({
      char: "/",
      kind: "command",
      query: "plan",
      from: 0,
      to: 5,
    });

    expect(findBootActiveTrigger("plain text", 10, 10, triggers)).toBeNull();
    expect(findBootActiveTrigger("hello @src", 6, 10, triggers)).toBeNull();
  });

  it("detects blockquote lines, rich HTML markers, and thread link candidates", () => {
    expect(hasQuoteLine("> quoted line")).toBe(true);
    expect(hasQuoteLine("intro\n> quote")).toBe(true);
    expect(hasQuoteLine("a > b")).toBe(false);

    expect(
      htmlNeedsRichPaste('<span data-bb-prompt-mention="1">@a</span>'),
    ).toBe(true);
    expect(htmlNeedsRichPaste("<blockquote>quoted</blockquote>")).toBe(true);
    expect(htmlNeedsRichPaste("<p>plain</p>")).toBe(false);

    expect(
      textHasThreadLinkCandidate(
        "see https://bb.local/threads/thr_123.",
        (url) =>
          url.includes("/threads/thr_") ? { threadId: "thr_123" } : null,
      ),
    ).toBe(true);
    expect(
      textHasThreadLinkCandidate("see https://example.com", () => null),
    ).toBe(false);
  });

  it("escalates to full editor when initial state needs rich features", () => {
    const emptyDraft: ComposerDraft = { text: "", mentions: [] };
    const ultracodeDecoration = [
      {
        id: "host:ultracode",
        generation: 0,
        effects: [
          {
            id: "ultracode",
            className: "prompt-ultracode-highlight",
            match: (text: string) => {
              const index = text.indexOf("ultracode");
              return index >= 0 ? [{ from: index, to: index + 9 }] : [];
            },
          },
        ],
      },
    ];
    expect(
      needsFullEditorForState({
        draft: emptyDraft,
        input: minimalInput(),
        decorationSources: ultracodeDecoration,
      }),
    ).toBe(false);

    expect(
      needsFullEditorForState({
        draft: { text: "plain text without matches", mentions: [] },
        input: minimalInput(),
        decorationSources: ultracodeDecoration,
      }),
    ).toBe(false);

    expect(
      needsFullEditorForState({
        draft: {
          text: "@a.ts",
          mentions: [
            {
              from: 0,
              to: 5,
              kind: "path",
              source: "workspace",
              entryKind: "file",
              path: "a.ts",
              label: "a.ts",
            },
          ],
        },
        input: minimalInput(),
        decorationSources: [],
      }),
    ).toBe(true);

    expect(
      needsFullEditorForState({
        draft: { text: "> quoted", mentions: [] },
        input: minimalInput(),
        decorationSources: [],
      }),
    ).toBe(true);

    expect(
      needsFullEditorForState({
        draft: emptyDraft,
        input: minimalInput({
          attachments: {
            items: [
              {
                type: "localImage",
                hostId: "local",
                name: "shot.png",
                path: "/tmp/shot.png",
                mimeType: "image/png",
              },
            ],
          },
        }),
        decorationSources: [],
      }),
    ).toBe(true);

    expect(
      needsFullEditorForState({
        draft: { text: "use ultracode here", mentions: [] },
        input: minimalInput(),
        decorationSources: ultracodeDecoration,
      }),
    ).toBe(true);
  });
});
