import type {
  ExperimentalComposerEditor,
  ExperimentalComposerInput,
} from "@get-bb/plugin-sdk/app";
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { useCallback, useLayoutEffect, useRef } from "react";
import { PromptBoxInternal } from "./PromptBoxInternal";
import { promptEditorSerializationFromDoc } from "./editor/prompt-editor-serialization";
import {
  BootComposerReadyContext,
  type BootHandoffState,
} from "./boot-handoff";

export interface LazyPromptBoxEntryProps {
  input: ExperimentalComposerInput;
  consumeHandoff: () => BootHandoffState | null;
}

function docPosFromTextOffset(
  doc: ProseMirrorNode,
  textOffset: number,
): number {
  const { offsetMapping } = promptEditorSerializationFromDoc(doc);
  const maxPos = Math.max(1, doc.content.size - 1);
  if (offsetMapping.length === 0) return Math.min(1, doc.content.size);

  for (const segment of offsetMapping) {
    if (textOffset <= segment.textFrom) {
      return Math.min(maxPos, Math.max(1, segment.docFrom));
    }
    if (textOffset <= segment.textTo) {
      if (segment.kind === "text") {
        const delta = textOffset - segment.textFrom;
        return Math.min(maxPos, Math.max(1, segment.docFrom + delta));
      }
      return Math.min(maxPos, Math.max(1, segment.docTo));
    }
  }
  const last = offsetMapping[offsetMapping.length - 1]!;
  return Math.min(maxPos, Math.max(1, last.docTo));
}

function openRadixMenuTrigger(button: HTMLButtonElement): void {
  if (typeof PointerEvent === "function") {
    button.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        ctrlKey: false,
        pointerType: "mouse",
      }),
    );
  } else {
    button.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
      }),
    );
  }
  button.click();
}

function dispatchPendingPaste(
  target: HTMLElement,
  paste: NonNullable<BootHandoffState["pendingPaste"]>,
): void {
  if (
    typeof DataTransfer === "undefined" ||
    typeof ClipboardEvent === "undefined"
  ) {
    return;
  }
  const dt = new DataTransfer();
  if (paste.plainText.length > 0) dt.setData("text/plain", paste.plainText);
  if (paste.html.length > 0) dt.setData("text/html", paste.html);
  for (const file of paste.files) {
    dt.items.add(file);
  }
  target.dispatchEvent(
    new ClipboardEvent("paste", {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function dispatchPendingFileDrop(
  formElement: HTMLElement,
  files: readonly File[],
): void {
  if (typeof DataTransfer === "undefined" || typeof DragEvent === "undefined") {
    return;
  }
  const dt = new DataTransfer();
  for (const file of files) {
    dt.items.add(file);
  }
  formElement.dispatchEvent(
    new DragEvent("drop", {
      dataTransfer: dt,
      bubbles: true,
      cancelable: true,
    }),
  );
}

export default function LazyPromptBoxEntry({
  input,
  consumeHandoff,
}: LazyPromptBoxEntryProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorHandleRef = useRef<ExperimentalComposerEditor | null>(null);
  const appliedRef = useRef(false);

  const handleEditorReady = useCallback(
    (editorHandle: ExperimentalComposerEditor) => {
      editorHandleRef.current = editorHandle;
    },
    [],
  );

  useLayoutEffect(() => {
    if (appliedRef.current) return;
    const handoff = consumeHandoff();
    if (handoff === null) return;
    appliedRef.current = true;

    const container = containerRef.current;
    if (!container) return;

    const pmEl =
      container.querySelector<TiptapEditorHTMLElement>(".ProseMirror");
    const editor = pmEl?.editor ?? null;
    const scrollEl = container.querySelector<HTMLElement>(
      "[data-promptbox-editor-scroll]",
    );
    const formEl = container.querySelector<HTMLElement>("[data-promptbox]");

    if (scrollEl && handoff.caret.scrollTop > 0) {
      scrollEl.scrollTop = handoff.caret.scrollTop;
    }

    const restoreSelection = () => {
      if (!editor || editor.isDestroyed) return;
      const from = docPosFromTextOffset(
        editor.state.doc,
        handoff.caret.selectionStart,
      );
      const to = docPosFromTextOffset(
        editor.state.doc,
        handoff.caret.selectionEnd,
      );
      if (handoff.caret.wasFocused) {
        editor.commands.focus();
      }
      editor.commands.setTextSelection({ from, to });
    };

    if (handoff.caret.wasFocused && editor && !editor.isDestroyed) {
      const hasDocReplay =
        handoff.pendingInsert !== null ||
        handoff.pendingDroppedThreads !== null ||
        handoff.pendingPaste !== null ||
        handoff.pendingFiles.length > 0 ||
        handoff.pendingHistoryKey !== null;
      restoreSelection();
      if (!hasDocReplay && typeof window.requestAnimationFrame === "function") {
        const snapshotDoc = editor.state.doc;
        const expectedSelection = {
          from: docPosFromTextOffset(snapshotDoc, handoff.caret.selectionStart),
          to: docPosFromTextOffset(snapshotDoc, handoff.caret.selectionEnd),
        };
        window.requestAnimationFrame(() => {
          if (editor.isDestroyed || !editor.state.doc.eq(snapshotDoc)) return;
          if (
            editor.state.selection.from !== expectedSelection.from ||
            editor.state.selection.to !== expectedSelection.to
          ) {
            editor.commands.setTextSelection(expectedSelection);
          }
        });
      }
    }

    const handle = editorHandleRef.current;
    if (handoff.pendingInsert !== null && handle !== null) {
      handle.insertAtCursor(
        handoff.pendingInsert.draft,
        handoff.pendingInsert.block,
      );
    }
    if (handoff.pendingDroppedThreads !== null && handle !== null) {
      handle.insertDroppedThreads(
        handoff.pendingDroppedThreads.threads,
        handoff.pendingDroppedThreads.x,
        handoff.pendingDroppedThreads.y,
      );
    }
    if (handoff.pendingPaste !== null && pmEl !== null) {
      dispatchPendingPaste(pmEl, handoff.pendingPaste);
    }
    if (handoff.pendingFiles.length > 0 && formEl !== null) {
      dispatchPendingFileDrop(formEl, handoff.pendingFiles);
    }
    if (handoff.pendingHistoryKey !== null && pmEl !== null) {
      pmEl.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: handoff.pendingHistoryKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
    if (handoff.pendingPopup !== null && handle !== null) {
      handle.openPopup(
        handoff.pendingPopup.pluginId,
        handoff.pendingPopup.popupId,
      );
    }
    if (handoff.pendingPlusMenu) {
      const plusButton = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Prompt actions"]',
      );
      if (plusButton) openRadixMenuTrigger(plusButton);
    }
    if (handoff.pendingSendMenu) {
      const sendButton = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Send options"]',
      );
      if (sendButton) openRadixMenuTrigger(sendButton);
    }
  }, [consumeHandoff]);

  return (
    <BootComposerReadyContext.Provider value={handleEditorReady}>
      <div ref={containerRef} className="contents">
        <PromptBoxInternal {...input} />
      </div>
    </BootComposerReadyContext.Provider>
  );
}
