// @vitest-environment jsdom
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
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

  it("submits the exact typed text on immediate Enter even from an empty draft in the same tick", async () => {
    await registerComposerPlugin();
    const store = composerDraftStore("");
    const submittedTexts: string[] = [];
    const onSubmit = vi.fn(() => {
      submittedTexts.push(store.getCurrent().text);
      store.setDraft({ text: "", mentions: [], attachments: [] });
    });
    const view = render(
      <ComposerTestProviders>
        <ComposerBox
          surface="thread"
          draft={store}
          onSubmit={onSubmit}
          mentionMenuPlacement="top"
          typeahead={testTypeaheadConfig()}
          history={{ entries: [], onSelectEntry: vi.fn() }}
        />
      </ComposerTestProviders>,
    );

    const editorEl =
      view.container.querySelector<TiptapEditorHTMLElement>(".ProseMirror");
    if (!editorEl?.editor) throw new Error("Prompt editor did not mount");
    const editor = editorEl.editor;

    act(() => {
      for (const ch of "ship now") {
        editor.view.dispatch(editor.state.tr.insertText(ch));
      }
      editorEl.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(submittedTexts).toEqual(["ship now"]);
    expect(store.getCurrent().text).toBe("");
    expect(editor.getText()).toBe("");
  });

  it("preserves independent drafts across mid-typing thread switches and restores each thread cleanly", async () => {
    await registerComposerPlugin();
    const draftA = composerDraftStore("");
    const draftB = composerDraftStore("");
    const typeahead = testTypeaheadConfig();
    const onSubmit = vi.fn();
    const historyA = {
      entries: [],
      onSelectEntry: vi.fn(),
      resetKey: "thr_a",
    };
    const historyB = {
      entries: [],
      onSelectEntry: vi.fn(),
      resetKey: "thr_b",
    };

    const view = render(
      <ComposerTestProviders>
        <ComposerBox
          surface="thread"
          draft={draftA}
          onSubmit={onSubmit}
          mentionMenuPlacement="top"
          typeahead={typeahead}
          history={historyA}
        />
      </ComposerTestProviders>,
    );

    const getEditor = () => {
      const el =
        view.container.querySelector<TiptapEditorHTMLElement>(".ProseMirror");
      if (!el?.editor) throw new Error("Prompt editor did not mount");
      return el.editor;
    };

    for (const ch of "Draft A") {
      act(() => {
        const ed = getEditor();
        ed.view.dispatch(ed.state.tr.insertText(ch));
      });
    }
    expect(draftA.getCurrent().text).toBe("Draft A");

    view.rerender(
      <ComposerTestProviders>
        <ComposerBox
          surface="thread"
          draft={draftB}
          onSubmit={onSubmit}
          mentionMenuPlacement="top"
          typeahead={typeahead}
          history={historyB}
        />
      </ComposerTestProviders>,
    );
    expect(getEditor().getText()).toBe("");
    expect(draftA.getCurrent().text).toBe("Draft A");

    for (const ch of "Draft B") {
      act(() => {
        const ed = getEditor();
        ed.view.dispatch(ed.state.tr.insertText(ch));
      });
    }
    expect(draftB.getCurrent().text).toBe("Draft B");
    expect(draftA.getCurrent().text).toBe("Draft A");

    view.rerender(
      <ComposerTestProviders>
        <ComposerBox
          surface="thread"
          draft={draftA}
          onSubmit={onSubmit}
          mentionMenuPlacement="top"
          typeahead={typeahead}
          history={historyA}
        />
      </ComposerTestProviders>,
    );
    expect(getEditor().getText()).toBe("Draft A");
    expect(draftB.getCurrent().text).toBe("Draft B");
  });

  it("supports multi-step Up/Down history recall after typing, editing a recalled entry, and undo/redo", async () => {
    await registerComposerPlugin();
    const store = composerDraftStore("");
    const entries = [
      { text: "latest sent", mentions: [], attachments: [] },
      { text: "older sent", mentions: [], attachments: [] },
    ];
    const history = {
      entries,
      onSelectEntry: (next: (typeof entries)[number]) => store.setDraft(next),
      resetKey: "thr_hist",
    };

    const view = render(
      <ComposerTestProviders>
        <ComposerBox
          surface="thread"
          draft={store}
          onSubmit={vi.fn()}
          mentionMenuPlacement="top"
          typeahead={testTypeaheadConfig()}
          history={history}
        />
      </ComposerTestProviders>,
    );

    const editorEl =
      view.container.querySelector<TiptapEditorHTMLElement>(".ProseMirror");
    if (!editorEl?.editor) throw new Error("Prompt editor did not mount");
    const editor = editorEl.editor;

    act(() => {
      editor.view.dispatch(editor.state.tr.insertText("temp"));
    });
    expect(store.getCurrent().text).toBe("temp");

    fireEvent.keyDown(editorEl, { key: "z", ctrlKey: true });
    expect(store.getCurrent().text).toBe("");

    fireEvent.keyDown(editorEl, { key: "z", ctrlKey: true, shiftKey: true });
    expect(store.getCurrent().text).toBe("temp");

    fireEvent.keyDown(editorEl, { key: "z", ctrlKey: true });
    expect(store.getCurrent().text).toBe("");

    const pressKey = (key: string) => {
      act(() => {
        editor.commands.focus("end");
        editorEl.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    };

    pressKey("ArrowUp");
    expect(store.getCurrent().text).toBe("latest sent");
    expect(editor.getText()).toBe("latest sent");

    pressKey("ArrowUp");
    expect(store.getCurrent().text).toBe("older sent");
    expect(editor.getText()).toBe("older sent");

    pressKey("ArrowDown");
    expect(store.getCurrent().text).toBe("latest sent");
    expect(editor.getText()).toBe("latest sent");

    pressKey("ArrowDown");
    expect(store.getCurrent().text).toBe("");
    expect(editor.getText()).toBe("");

    pressKey("ArrowUp");
    expect(store.getCurrent().text).toBe("latest sent");

    act(() => {
      editor.commands.focus("end");
      editor.view.dispatch(editor.state.tr.insertText(" edited"));
    });
    expect(store.getCurrent().text).toBe("latest sent edited");

    pressKey("ArrowUp");
    expect(store.getCurrent().text).toBe("latest sent edited");
  });
});
