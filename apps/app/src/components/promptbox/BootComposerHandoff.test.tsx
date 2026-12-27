// @vitest-environment jsdom
import { resolve } from "node:path";
import { createDeferredPromise } from "@bb/test-helpers";
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectPluginAppRegistrations,
  isPluginAppDefinition,
} from "@/lib/plugin-app-definition";
import { installPluginRuntime } from "@/lib/plugin-frontend";
import {
  resetPluginSlotStoreForTest,
  setBuiltinPluginIds,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  PluginComposerHostProvider,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { ComposerBox } from "@/components/promptbox/ComposerBox";
import {
  composerDraft,
  composerDraftStore,
} from "@/test/fixtures/composer-draft";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { ComposerTestProviders } from "@/test/fixtures/composer-test-providers";
import { ControlledComposerBox } from "@/test/fixtures/controlled-composer-box";
import {
  setComposerSearchResults,
  testTypeaheadConfig,
} from "@/test/fixtures/composer-search";
import { COMPOSER_PLUGIN_ID } from "@/test/fixtures/composer-plugin";
import { settleLazyModules } from "@/test/lazy-modules";

const COMPOSER_APP_MODULE = resolve(
  __dirname,
  "../../../../../plugins/composer/app.tsx",
);
const LAZY_ENTRY_MODULE = resolve(
  __dirname,
  "../../../../../plugins/composer/src/LazyPromptBoxEntry.tsx",
);

async function registerLazyComposerWithoutPreload(
  loader: (() => Promise<unknown>) | null = null,
): Promise<void> {
  installPluginRuntime();
  const mod: {
    default?: unknown;
    resetComposerEditorForTest?: (
      customLoader?: (() => Promise<unknown>) | null,
    ) => void;
  } = await import(/* @vite-ignore */ COMPOSER_APP_MODULE);
  if (!isPluginAppDefinition(mod.default)) {
    throw new Error("composer's app.tsx exports no plugin app definition");
  }
  mod.resetComposerEditorForTest?.(loader);
  setBuiltinPluginIds([COMPOSER_PLUGIN_ID]);
  setPluginSlotRegistrations(
    COMPOSER_PLUGIN_ID,
    makePluginRegistrationSet({
      composers: collectPluginAppRegistrations(mod.default).composers,
    }),
  );
}

function createHeldEntryLoader() {
  const gate = createDeferredPromise<void>();
  const loader = async () => {
    await gate.promise;
    return await import(/* @vite-ignore */ LAZY_ENTRY_MODULE);
  };
  return { gate, loader };
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("BootComposer progressive code-split handoff", () => {
  it("renders lightweight BootComposer first, accepts immediate typing, Shift+Enter, Escape, and Enter submit without mounting ProseMirror", async () => {
    await registerLazyComposerWithoutPreload();
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const onEscape = vi.fn();

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={onChange}
          onSubmit={onSubmit}
          onEscape={onEscape}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    expect(textarea).not.toBeNull();
    expect(document.querySelector(".ProseMirror")).toBeNull();

    fireEvent.change(textarea, {
      target: {
        value: "Hello immediately",
        selectionStart: 17,
        selectionEnd: 17,
      },
    });
    expect(onChange).toHaveBeenCalledWith("Hello immediately", []);

    const shiftEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(shiftEnter);
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ProseMirror")).toBeNull();
  });

  it("defers upgrade during active IME composition and preserves committed CJK text on compositionend", async () => {
    const { gate, loader } = createHeldEntryLoader();
    await registerLazyComposerWithoutPreload(loader);

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    textarea.focus();

    fireEvent.change(textarea, {
      target: { value: "@", selectionStart: 1, selectionEnd: 1 },
    });

    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, {
      target: { value: "@にほん", selectionStart: 4, selectionEnd: 4 },
    });

    expect(document.querySelector(".ProseMirror")).toBeNull();

    await act(async () => {
      gate.resolve();
      await settleLazyModules();
    });
    expect(
      document.querySelector("[data-promptbox-boot] textarea"),
    ).not.toBeNull();
    expect(document.querySelector(".ProseMirror")).toBeNull();

    fireEvent.change(textarea, {
      target: { value: "@日本語", selectionStart: 4, selectionEnd: 4 },
    });
    textarea.setSelectionRange(4, 4);
    await act(async () => {
      fireEvent.compositionEnd(textarea);
    });

    await waitFor(() => {
      expect(document.querySelector(".ProseMirror")).not.toBeNull();
    });
    expect(document.querySelector(".ProseMirror")?.textContent).toBe("@日本語");
  });

  it("preserves 20+ rapidly typed characters and exact selection range entered while the lazy chunk is in flight", async () => {
    const { gate, loader } = createHeldEntryLoader();
    await registerLazyComposerWithoutPreload(loader);

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    textarea.focus();

    const fullText = "@file alpha beta gamma delta 1234567890";
    let typed = "";
    for (const ch of fullText) {
      typed += ch;
      fireEvent.change(textarea, {
        target: {
          value: typed,
          selectionStart: typed.length,
          selectionEnd: typed.length,
        },
      });
    }

    expect(document.querySelector(".ProseMirror")).toBeNull();

    textarea.setSelectionRange(6, 11);
    fireEvent.select(textarea);

    expect(document.querySelector(".ProseMirror")).toBeNull();

    await act(async () => {
      gate.resolve();
      await settleLazyModules();
    });

    await waitFor(() => {
      expect(document.querySelector(".ProseMirror")).not.toBeNull();
    });

    await act(async () => {
      await new Promise((r) => window.requestAnimationFrame(r));
      await new Promise((r) => window.requestAnimationFrame(r));
    });

    const pmEl =
      document.querySelector<TiptapEditorHTMLElement>(".ProseMirror")!;
    expect(pmEl.textContent).toBe(fullText);
    const editor = pmEl.editor!;
    expect(
      editor.state.doc.textBetween(
        editor.state.selection.from,
        editor.state.selection.to,
      ),
    ).toBe("alpha");
  });

  it("upgrades seamlessly to full ProseMirror editor and opens MentionMenu on @ trigger without losing text", async () => {
    await registerLazyComposerWithoutPreload();
    setComposerSearchResults({
      mentionSuggestions: [
        {
          kind: "path",
          source: "workspace",
          path: "src/app.ts",
          name: "app.ts",
          replacement: "@src/app.ts",
          entryKind: "file",
        },
      ],
    });

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    textarea.focus();

    await act(async () => {
      fireEvent.change(textarea, {
        target: { value: "Check @ap", selectionStart: 9, selectionEnd: 9 },
      });
    });

    await waitFor(() => {
      expect(document.querySelector(".ProseMirror")).not.toBeNull();
    });

    expect(document.querySelector(".ProseMirror")?.textContent).toBe(
      "Check @ap",
    );
    await waitFor(() => {
      expect(
        document.querySelector("[data-promptbox-typeahead-menu]"),
      ).not.toBeNull();
    });
  });

  it("recalls prompt history on ArrowUp from empty boot composer", async () => {
    await registerLazyComposerWithoutPreload();
    const onSelectEntry = vi.fn();
    const recalledDraft = composerDraft("Previous prompt from history");

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
          history={{
            entries: [recalledDraft],
            onSelectEntry,
          }}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    textarea.focus();
    textarea.setSelectionRange(0, 0);

    fireEvent.keyDown(textarea, { key: "ArrowUp" });

    await waitFor(() => {
      expect(onSelectEntry).toHaveBeenCalledWith(recalledDraft);
    });
  });

  it("keeps plain text paste on BootComposer, upgrades Markdown blockquote paste, and replays image paste and file drop", async () => {
    await registerLazyComposerWithoutPreload();
    const onAttachFiles = vi.fn(async (files: File[]) =>
      files.map((file) => ({
        type: "localImage" as const,
        hostId: "local",
        name: file.name,
        path: `/tmp/${file.name}`,
        mimeType: file.type,
      })),
    );

    const first = render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
          attachments={{ onAttachFiles }}
        />
      </ComposerTestProviders>,
    );

    const plainTextarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    plainTextarea.focus();
    fireEvent.paste(plainTextarea, {
      clipboardData: {
        getData: (type: string) =>
          type === "text/plain" ? "plain pasted text" : "",
        items: [],
      },
    });
    expect(document.querySelector(".ProseMirror")).toBeNull();

    const imageFile = new File(["png"], "clip.png", { type: "image/png" });
    fireEvent.paste(plainTextarea, {
      clipboardData: {
        getData: () => "",
        items: [
          { kind: "file", type: "image/png", getAsFile: () => imageFile },
        ],
      },
    });

    await waitFor(() => {
      expect(onAttachFiles).toHaveBeenCalledWith([imageFile]);
    });
    first.unmount();

    await registerLazyComposerWithoutPreload();
    const onDropAttach = vi.fn(async (files: File[]) =>
      files.map((file) => ({
        type: "localFile" as const,
        hostId: "local",
        name: file.name,
        path: `/tmp/${file.name}`,
        mimeType: file.type,
      })),
    );

    const second = render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
          attachments={{ onAttachFiles: onDropAttach }}
        />
      </ComposerTestProviders>,
    );

    const droppedFile = new File(["hello"], "notes.txt", {
      type: "text/plain",
    });
    const form = document.querySelector<HTMLFormElement>(
      "[data-promptbox-boot]",
    )!;
    fireEvent.drop(form, {
      dataTransfer: { files: [droppedFile] },
    });

    await waitFor(() => {
      expect(onDropAttach).toHaveBeenCalledWith([droppedFile]);
    });
    second.unmount();

    await registerLazyComposerWithoutPreload();
    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const mdTextarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    mdTextarea.focus();
    await act(async () => {
      fireEvent.change(mdTextarea, {
        target: {
          value: "# Title\n\n> quoted markdown",
          selectionStart: 26,
          selectionEnd: 26,
        },
      });
    });

    await waitFor(() => {
      expect(document.querySelector(".ProseMirror blockquote")).not.toBeNull();
    });
    expect(document.querySelector(".ProseMirror blockquote")?.textContent).toBe(
      "quoted markdown",
    );
  });

  it("does not leak Thread A draft or pending paste/drop actions into Thread B when switching threads mid-upgrade", async () => {
    const { gate, loader } = createHeldEntryLoader();
    await registerLazyComposerWithoutPreload(loader);
    const storeA = composerDraftStore("");
    const storeB = composerDraftStore("Thread B existing draft");
    const attachA = vi.fn(async () => []);
    const attachB = vi.fn(async () => []);

    const makeThreadHost = (
      threadId: string,
      store: ReturnType<typeof composerDraftStore>,
    ): PluginComposerHost => ({
      scope: {
        kind: "thread",
        threadId,
        projectId: "proj_1",
        environmentId: null,
      },
      textEffectKey: `thread:${threadId}`,
      focus: () => {},
      getCurrent: store.getCurrent,
      subscribeDraft: store.subscribeDraft,
      setDraft: store.setDraft,
    });

    const hostA = makeThreadHost("thr_A", storeA);
    const hostB = makeThreadHost("thr_B", storeB);

    const { rerender } = render(
      <ComposerTestProviders>
        <PluginComposerHostProvider value={hostA}>
          <ComposerBox
            surface="thread"
            draft={storeA}
            onSubmit={vi.fn()}
            mentionMenuPlacement="bottom"
            typeahead={testTypeaheadConfig()}
            attachments={{ onAttachFiles: attachA }}
          />
        </PluginComposerHostProvider>
      </ComposerTestProviders>,
    );

    const textareaA = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    textareaA.focus();
    fireEvent.change(textareaA, {
      target: {
        value: "Thread A secret @",
        selectionStart: 17,
        selectionEnd: 17,
      },
    });
    const imageA = new File(["img"], "secret-a.png", { type: "image/png" });
    fireEvent.paste(textareaA, {
      clipboardData: {
        getData: () => "",
        items: [{ kind: "file", type: "image/png", getAsFile: () => imageA }],
      },
    });

    rerender(
      <ComposerTestProviders>
        <PluginComposerHostProvider value={hostB}>
          <ComposerBox
            surface="thread"
            draft={storeB}
            onSubmit={vi.fn()}
            mentionMenuPlacement="bottom"
            typeahead={testTypeaheadConfig()}
            attachments={{ onAttachFiles: attachB }}
          />
        </PluginComposerHostProvider>
      </ComposerTestProviders>,
    );

    expect(document.querySelector(".ProseMirror")).toBeNull();

    await act(async () => {
      gate.resolve();
      await settleLazyModules();
    });

    const textareaB = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    );
    expect(textareaB?.value).toBe("Thread B existing draft");
    expect(document.querySelector(".ProseMirror")).toBeNull();
    expect(storeB.getCurrent().text).toBe("Thread B existing draft");
    expect(attachB).not.toHaveBeenCalled();
    expect(attachA).not.toHaveBeenCalled();
  });
});
