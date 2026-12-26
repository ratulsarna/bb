// @vitest-environment jsdom
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ComposerBox } from "@/components/promptbox/ComposerBox";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { composerDraftStore } from "@/test/fixtures/composer-draft";
import { registerComposerPlugin } from "@/test/fixtures/composer-plugin";
import { testTypeaheadConfig } from "@/test/fixtures/composer-search";
import { ComposerTestProviders } from "@/test/fixtures/composer-test-providers";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

const renderRecorder = await vi.hoisted(async () => {
  const { installRenderRecorder } = await import("@/test/render-recorder");
  return installRenderRecorder();
});

vi.mock("@/hooks/usePromptMentions", async () =>
  (await import("@/test/fixtures/composer-search")).fakePromptMentionsModule(),
);
vi.mock("@/hooks/useCommandSuggestions", async () =>
  (
    await import("@/test/fixtures/composer-search")
  ).fakeCommandSuggestionsModule(),
);

afterEach(() => {
  cleanup();
  renderRecorder.reset();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(() => {
  renderRecorder.uninstall();
});

describe("ComposerBox typing isolation", () => {
  it("types 20 characters with zero PromptBoxInternal re-renders and zero refreshPromptDecorations transactions while preserving decorations, draft persistence, and draft observers", async () => {
    await registerComposerPlugin();
    const onDraftChange = vi.fn();
    setPluginSlotRegistrations(
      "typing-probe",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "probe",
            scopes: ["new-thread"],
            richText: {
              effects: [
                {
                  id: "highlight-magic",
                  className: "typing-probe-magic",
                  match: (text) => {
                    const index = text.indexOf("magic");
                    return index === -1
                      ? []
                      : [{ from: index, to: index + "magic".length }];
                  },
                },
              ],
              onDraftChange,
            },
          },
        ],
      }),
    );

    const store = composerDraftStore("x");
    const typeahead = testTypeaheadConfig();
    const history = { entries: [], onSelectEntry: vi.fn() };
    const view = render(
      <ComposerTestProviders>
        <ComposerBox
          surface="new-thread"
          draft={store}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={typeahead}
          history={history}
        />
      </ComposerTestProviders>,
    );

    const editorEl =
      view.container.querySelector<TiptapEditorHTMLElement>(".ProseMirror");
    if (!editorEl?.editor) throw new Error("Prompt editor did not mount");
    const editor = editorEl.editor;

    let totalTransactions = 0;
    let refreshDecorationTransactions = 0;
    const originalDispatch = editor.view.dispatch.bind(editor.view);
    editor.view.dispatch = ((transaction) => {
      totalTransactions += 1;
      if (transaction.getMeta("promptDecorations$") === "refresh") {
        refreshDecorationTransactions += 1;
      }
      originalDispatch(transaction);
    }) as typeof editor.view.dispatch;

    renderRecorder.reset();

    const typed = " ultracode magic 123";
    expect(typed).toHaveLength(20);
    for (const ch of typed) {
      act(() => {
        editor.view.dispatch(editor.state.tr.insertText(ch));
      });
    }

    expect(store.getCurrent().text).toBe(`x${typed}`);
    expect(renderRecorder.propsOf("ComposerRendererHostProvider")).toHaveLength(
      0,
    );
    expect(renderRecorder.propsOf("PromptBoxInternal")).toHaveLength(0);
    expect(renderRecorder.propsOf("PromptBoxInternalEditor")).toHaveLength(0);
    expect(totalTransactions).toBe(20);
    expect(refreshDecorationTransactions).toBe(0);
    expect(
      view.container.querySelector(".prompt-ultracode-highlight")?.textContent,
    ).toBe("ultracode");
    expect(
      view.container.querySelector(".typing-probe-magic")?.textContent,
    ).toBe("magic");

    await waitFor(() => {
      expect(onDraftChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: `x${typed}` }),
        expect.objectContaining({
          draft: expect.objectContaining({ text: `x${typed}`, isEmpty: false }),
        }),
      );
    });
  });
});
