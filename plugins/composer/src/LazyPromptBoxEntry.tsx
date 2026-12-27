import type {
  ExperimentalComposerEditor,
  ExperimentalComposerInput,
} from "@get-bb/plugin-sdk/app";
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
  if (textOffset > last.textTo) {
    return maxPos;
  }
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

function buildFallbackDataTransfer(
  plainText: string,
  html: string,
  files: readonly File[],
): {
  getData: (type: string) => string;
  items: ReadonlyArray<{ kind: string; type: string; getAsFile: () => File }>;
  files: readonly File[];
  types: string[];
} {
  const types: string[] = [];
  if (plainText.length > 0) types.push("text/plain");
  if (html.length > 0) types.push("text/html");
  if (files.length > 0) types.push("Files");
  return {
    getData: (type: string) => {
      if (type === "text/plain") return plainText;
      if (type === "text/html") return html;
      return "";
    },
    items: files.map((file) => ({
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    })),
    files,
    types,
  };
}

function dispatchPendingPaste(
  target: HTMLElement,
  paste: NonNullable<BootHandoffState["pendingPaste"]>,
): void {
  if (
    typeof DataTransfer !== "undefined" &&
    typeof ClipboardEvent !== "undefined"
  ) {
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
    return;
  }
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: buildFallbackDataTransfer(paste.plainText, paste.html, paste.files),
  });
  target.dispatchEvent(event);
}

function dispatchPendingFileDrop(
  formElement: HTMLElement,
  files: readonly File[],
): void {
  if (typeof DataTransfer !== "undefined" && typeof DragEvent !== "undefined") {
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
    return;
  }
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: buildFallbackDataTransfer("", "", files),
  });
  formElement.dispatchEvent(event);
}

export default function LazyPromptBoxEntry({
  input,
  consumeHandoff,
}: LazyPromptBoxEntryProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorHandleRef = useRef<ExperimentalComposerEditor | null>(null);
  const pendingHandoffRef = useRef<BootHandoffState | null>(null);
  const consumedRef = useRef(false);
  const appliedRef = useRef(false);
  const [selectionGuard, setSelectionGuard] = useState<{
    editor: Editor;
    snapshotDoc: ProseMirrorNode;
    from: number;
    to: number;
  } | null>(null);

  const tryApplyHandoff = useCallback(() => {
    if (appliedRef.current) return true;
    const handoff = pendingHandoffRef.current;
    if (handoff === null) return true;

    const container = containerRef.current;
    if (!container) return false;

    const pmEl =
      container.querySelector<TiptapEditorHTMLElement>(".ProseMirror");
    const editor = pmEl?.editor ?? null;
    if (!pmEl || !editor || editor.isDestroyed) return false;

    appliedRef.current = true;
    pendingHandoffRef.current = null;

    const scrollEl = container.querySelector<HTMLElement>(
      "[data-promptbox-editor-scroll]",
    );
    const formEl = container.querySelector<HTMLElement>("[data-promptbox]");

    if (scrollEl && handoff.caret.scrollTop > 0) {
      scrollEl.scrollTop = handoff.caret.scrollTop;
    }

    const restoreSelection = () => {
      if (editor.isDestroyed) return;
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

    const hasDocReplay =
      handoff.pendingInsert !== null ||
      handoff.pendingDroppedThreads !== null ||
      handoff.pendingPaste !== null ||
      handoff.pendingFiles.length > 0 ||
      handoff.pendingHistoryKey !== null;

    if (handoff.caret.wasFocused) {
      restoreSelection();
      if (!hasDocReplay) {
        const snapshotDoc = editor.state.doc;
        setSelectionGuard({
          editor,
          snapshotDoc,
          from: docPosFromTextOffset(snapshotDoc, handoff.caret.selectionStart),
          to: docPosFromTextOffset(snapshotDoc, handoff.caret.selectionEnd),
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
    if (handoff.pendingPaste !== null) {
      dispatchPendingPaste(pmEl, handoff.pendingPaste);
    }
    if (handoff.pendingFiles.length > 0 && formEl !== null) {
      dispatchPendingFileDrop(formEl, handoff.pendingFiles);
    }
    if (handoff.pendingHistoryKey !== null) {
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
    return true;
  }, []);

  const handleEditorReady = useCallback(
    (editorHandle: ExperimentalComposerEditor) => {
      editorHandleRef.current = editorHandle;
      tryApplyHandoff();
    },
    [tryApplyHandoff],
  );

  useLayoutEffect(() => {
    if (!consumedRef.current) {
      consumedRef.current = true;
      pendingHandoffRef.current = consumeHandoff();
    }
    if (tryApplyHandoff()) return;

    const container = containerRef.current;
    if (!container || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      if (tryApplyHandoff()) {
        observer.disconnect();
      }
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [consumeHandoff, tryApplyHandoff]);

  useEffect(() => {
    if (selectionGuard === null) return;
    const { editor, snapshotDoc, from, to } = selectionGuard;
    const reassert = () => {
      if (editor.isDestroyed || !editor.state.doc.eq(snapshotDoc)) return;
      if (
        editor.state.selection.from !== from ||
        editor.state.selection.to !== to
      ) {
        editor.commands.setTextSelection({ from, to });
      }
    };
    if (typeof window.requestAnimationFrame !== "function") {
      reassert();
      return;
    }
    const frame = window.requestAnimationFrame(reassert);
    return () => window.cancelAnimationFrame(frame);
  }, [selectionGuard]);

  return (
    <BootComposerReadyContext.Provider value={handleEditorReady}>
      <div ref={containerRef} className="contents">
        <PromptBoxInternal {...input} />
      </div>
    </BootComposerReadyContext.Provider>
  );
}
