import {
  experimental_ComposerRoot as ComposerRoot,
  experimental_Icon as SdkIcon,
  experimental_ShortcutHint as AppCommandShortcutHint,
  experimental_useComposerContributions as useComposerContributions,
  experimental_useComposerRenderer as useComposerRenderer,
  useComposer,
  experimental_VoiceInputButton as VoiceInputButton,
  type ComposerDraft,
  type ExperimentalComposerAction,
  type ExperimentalComposerEditor,
  type ExperimentalComposerEditorState,
  type ExperimentalComposerInput,
} from "@get-bb/plugin-sdk/app";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ChangeEvent,
  type ClipboardEvent,
  type CompositionEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS,
  COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
} from "@/components/ui/coarse-pointer-sizing";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@/components/ui/chrome-style-tokens";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import { isImeComposing, isNonImeKey } from "@/lib/ime-keyboard";
import { cn } from "@/lib/utils";
import { isModifierSubmitKeyEvent } from "./modifier-submit-key";
import {
  buildBootTypeaheadTriggers,
  findBootActiveTrigger,
  hasQuoteLine,
  htmlNeedsRichPaste,
  needsFullEditorForState,
  textHasThreadLinkCandidate,
  type BootCaretSnapshot,
  type BootHandoffState,
} from "./boot-handoff";

const PROMPTBOX_MIN_HEIGHT = 68;
const COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY =
  "--composer-editor-available-height";
const COMPOSER_EDITOR_SINGLE_LINE_HEIGHT = 28;
const PASTED_TEXT_ATTACHMENT_MIN_LENGTH = 5_000;
const COLLAPSING_GRID_CLASS =
  "grid transition-[grid-template-rows] duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none";
const COMPACT_PROMPT_ACTION_BUTTON_CLASS =
  "size-8 p-0 transition-all [&_[data-icon-root]]:size-4 max-md:pointer-coarse:size-10";
const PROMPT_STACK_EDGE_CARET_BUTTON_WIDTH_CLASS = "w-6 px-0";

const COMPOSER_EDITOR_MAX_HEIGHT_BY_LAYOUT = {
  thread: "calc(var(--bb-shell-height) * 0.5 - 3rem)",
  "root-compose": "calc(var(--bb-shell-height) * 0.7 - 3rem)",
} as const;

interface BootComposerProps {
  input: ExperimentalComposerInput;
  onSyncCaret: (caret: BootCaretSnapshot) => void;
  onCompositionChange: (composing: boolean) => void;
  onWarmFullEditor: () => void;
  onActivateFullEditor: (
    caret: BootCaretSnapshot,
    mutate?: (handoff: BootHandoffState) => void,
  ) => void;
}

export function BootComposer({
  input,
  onSyncCaret,
  onCompositionChange,
  onWarmFullEditor,
  onActivateFullEditor,
}: BootComposerProps) {
  const {
    onEscape,
    placeholder = "Ask anything. @ to mention files, folders, or sections",
    autoFocus = true,
    destination,
    executionControls,
    compactBeforeSend,
    submission,
    minHeight = PROMPTBOX_MIN_HEIGHT,
    maxHeight,
    mentionTriggers,
    commandTriggers,
    attachments: attachmentConfig = {},
    promptActions,
    surface,
    onCollapse,
    compact,
    history,
    voice,
  } = input;

  const renderer = useComposerRenderer();
  const rendererRef = useRef(renderer);
  const composer = useComposer();
  const contributions = useComposerContributions();
  const isPointerCoarse = usePointerCoarse();
  const formRef = useRef<HTMLFormElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const draft = composer.draft;
  const value = draft.text;
  const valueRef = useRef(value);
  const composerKey = composer.key;
  const composerKeyRef = useRef(composerKey);
  const isComposingRef = useRef(false);
  useLayoutEffect(() => {
    rendererRef.current = renderer;
    valueRef.current = value;
    composerKeyRef.current = composerKey;
  }, [composerKey, renderer, value]);

  const {
    isSubmitting = false,
    disabled: submitDisabled = false,
    disabledReason: submitDisabledReason,
    label: submitLabel,
    icon: submitIcon,
    title: submitTitle = "Submit (Enter)",
    isRunning = false,
    onStop,
    enter: primarySubmitAction,
    modifier: modifierSubmitAction,
    showModifierInMenu,
  } = submission;
  const onSubmit = primarySubmitAction.run;
  const onModifierSubmit = modifierSubmitAction?.run;

  const {
    items: attachments = [],
    pendingUploads,
    isAttaching = false,
    onAttachFiles,
  } = attachmentConfig;

  const showCompactLayout = compact?.when === "always";
  const effectivePlaceholder = showCompactLayout
    ? compact.placeholder
    : placeholder;
  const composerInputLocked = renderer.inputLocked;
  const composerLayout = showCompactLayout ? "compact" : "expanded";
  const editorEnterKeyHint = isPointerCoarse ? "enter" : "send";
  const layoutKind = surface === "new-thread" ? "root-compose" : "thread";
  const compactPlaceholder = compact?.placeholder;

  const triggers = useMemo(
    () => buildBootTypeaheadTriggers(mentionTriggers, commandTriggers),
    [mentionTriggers, commandTriggers],
  );

  const readCaret = useCallback((): BootCaretSnapshot => {
    const textarea = textareaRef.current;
    const scrollEl = scrollContainerRef.current;
    if (!textarea) {
      return {
        wasFocused: false,
        selectionStart: valueRef.current.length,
        selectionEnd: valueRef.current.length,
        scrollTop: scrollEl?.scrollTop ?? 0,
      };
    }
    return {
      wasFocused: document.activeElement === textarea,
      selectionStart: textarea.selectionStart ?? valueRef.current.length,
      selectionEnd: textarea.selectionEnd ?? valueRef.current.length,
      scrollTop: scrollEl?.scrollTop ?? 0,
    };
  }, []);

  const syncLiveCaret = useCallback(() => {
    onSyncCaret(readCaret());
  }, [onSyncCaret, readCaret]);

  const activate = useCallback(
    (mutate?: (handoff: BootHandoffState) => void) => {
      onActivateFullEditor(readCaret(), mutate);
    },
    [onActivateFullEditor, readCaret],
  );

  useEffect(() => {
    if (isComposingRef.current) return;
    if (
      needsFullEditorForState({
        draft,
        input,
        decorationSources: renderer.decorationSources,
      })
    ) {
      activate();
    }
  }, [activate, draft, input, renderer.decorationSources]);

  useLayoutEffect(() => {
    const formElement = formRef.current;
    const scrollElement = scrollContainerRef.current;
    if (!formElement || !scrollElement) return;
    if (maxHeight === undefined) {
      formElement.style.removeProperty(
        COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY,
      );
      return;
    }
    const chromeHeight = formElement.offsetHeight - scrollElement.offsetHeight;
    formElement.style.setProperty(
      COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY,
      `${maxHeight - chromeHeight}px`,
    );
  }, [maxHeight]);

  useLayoutEffect(() => {
    const formElement = formRef.current;
    if (!formElement) return;
    if (compactPlaceholder === undefined) {
      formElement.style.removeProperty(
        "--promptbox-container-compact-placeholder",
      );
      return;
    }
    formElement.style.setProperty(
      "--promptbox-container-compact-placeholder",
      JSON.stringify(compactPlaceholder),
    );
  }, [compactPlaceholder]);

  const syncTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (showCompactLayout) {
      textarea.style.height = "";
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [showCompactLayout]);

  useLayoutEffect(() => {
    syncTextareaHeight();
  }, [value, syncTextareaHeight]);

  const focusEnd = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea || composerInputLocked) return;
    textarea.focus();
    const end = textarea.value.length;
    textarea.setSelectionRange(end, end);
    syncLiveCaret();
  }, [composerInputLocked, syncLiveCaret]);

  useEffect(() => {
    if (!autoFocus || isPointerCoarse) return;
    const focusTextarea = () => {
      const textarea = textareaRef.current;
      if (!textarea || composerInputLocked) return;
      if (
        document.activeElement === textarea ||
        document.activeElement?.closest("[data-sidebar-rename-editor]")
      ) {
        return;
      }
      textarea.focus();
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
      syncLiveCaret();
    };
    if (typeof window.requestAnimationFrame !== "function") {
      focusTextarea();
      return;
    }
    const handle = window.requestAnimationFrame(focusTextarea);
    return () => window.cancelAnimationFrame(handle);
  }, [
    autoFocus,
    composerInputLocked,
    history?.resetKey,
    isPointerCoarse,
    syncLiveCaret,
  ]);

  const hasSubmittableInput = value.trim().length > 0 || attachments.length > 0;
  const canSubmitAction = useCallback(
    (action: ExperimentalComposerAction | null) =>
      action !== null &&
      (!action.requiresInput || hasSubmittableInput) &&
      !isAttaching &&
      !isSubmitting &&
      !submitDisabled,
    [hasSubmittableInput, isAttaching, isSubmitting, submitDisabled],
  );
  const canPrimarySubmit = canSubmitAction(primarySubmitAction);
  const canSubmit = hasSubmittableInput && canPrimarySubmit;
  const canModifierSubmit = canSubmitAction(modifierSubmitAction);

  const showStop = Boolean(isRunning && onStop && !canSubmit && !isAttaching);
  const canStartVoiceInput =
    voice !== undefined && voice.isSupported && !isSubmitting;
  const showVoiceAsPrimaryAction =
    isPointerCoarse &&
    !isAttaching &&
    !hasSubmittableInput &&
    canStartVoiceInput;
  const showCompactVoiceAction =
    showCompactLayout &&
    canStartVoiceInput &&
    (!showVoiceAsPrimaryAction || showStop);

  const visiblePromptActions = useMemo(
    () => (promptActions ?? []).filter((action) => action.text.length > 0),
    [promptActions],
  );
  const hasPlusMenu =
    visiblePromptActions.length > 0 ||
    onAttachFiles !== undefined ||
    contributions.plusMenuItems.length > 0;
  const hasSendMenu =
    Boolean(showModifierInMenu && onModifierSubmit) ||
    contributions.sendMenuItems.length > 0;

  const composerEditorState = useMemo<ExperimentalComposerEditorState>(
    () => ({ layout: composerLayout }),
    [composerLayout],
  );

  const insertAtCursor = useCallback(
    (inserted: ComposerDraft, block: boolean) => {
      if (
        block ||
        inserted.mentions.length > 0 ||
        hasQuoteLine(inserted.text)
      ) {
        activate((handoff) => {
          handoff.pendingInsert = { draft: inserted, block };
        });
        return true;
      }
      const textarea = textareaRef.current;
      const currentText = valueRef.current;
      const capturedKey = composerKeyRef.current;
      const start = textarea?.selectionStart ?? currentText.length;
      const end = textarea?.selectionEnd ?? currentText.length;
      const nextText =
        currentText.slice(0, start) + inserted.text + currentText.slice(end);
      const nextCursor = start + inserted.text.length;
      composer.replace({ text: nextText, mentions: [] });
      if (textarea) {
        if (!isPointerCoarse) textarea.focus();
        requestAnimationFrame(() => {
          if (composerKeyRef.current !== capturedKey) return;
          textarea.setSelectionRange(nextCursor, nextCursor);
          syncLiveCaret();
        });
      }
      return true;
    },
    [activate, composer, isPointerCoarse, syncLiveCaret],
  );

  const composerEditor = useMemo<ExperimentalComposerEditor>(
    () => ({
      state: composerEditorState,
      insertAtCursor,
      focus: () => {
        const textarea = textareaRef.current;
        if (!textarea || composerInputLocked) return false;
        textarea.focus();
        syncLiveCaret();
        return true;
      },
      acceptsThreadDrop: () => !composerInputLocked,
      insertDroppedThreads: (threads, x, y) => {
        activate((handoff) => {
          handoff.pendingDroppedThreads = { threads, x, y };
        });
      },
      focusEnd,
      openPopup: (pluginId, popupId) => {
        activate((handoff) => {
          handoff.pendingPopup = { pluginId, popupId };
        });
        return true;
      },
      closePopup: () => false,
      isPopupOpen: () => false,
    }),
    [
      activate,
      composerEditorState,
      composerInputLocked,
      focusEnd,
      insertAtCursor,
      syncLiveCaret,
    ],
  );

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const nextText = event.target.value;
      const selStart = event.target.selectionStart ?? nextText.length;
      const selEnd = event.target.selectionEnd ?? nextText.length;
      composer.replace({ text: nextText, mentions: [] });
      syncLiveCaret();
      if (isComposingRef.current) return;
      if (
        hasQuoteLine(nextText) ||
        findBootActiveTrigger(nextText, selStart, selEnd, triggers) !== null
      ) {
        activate();
      }
    },
    [activate, composer, syncLiveCaret, triggers],
  );

  const handleCompositionStart = useCallback(() => {
    isComposingRef.current = true;
    onCompositionChange(true);
  }, [onCompositionChange]);

  const handleCompositionEnd = useCallback(
    (event: CompositionEvent<HTMLTextAreaElement>) => {
      isComposingRef.current = false;
      const textarea = event.currentTarget;
      const nextText = textarea.value;
      if (nextText !== valueRef.current) {
        composer.replace({ text: nextText, mentions: [] });
      }
      const selStart = textarea.selectionStart ?? nextText.length;
      const selEnd = textarea.selectionEnd ?? nextText.length;
      syncLiveCaret();
      onCompositionChange(false);
      if (
        hasQuoteLine(nextText) ||
        findBootActiveTrigger(nextText, selStart, selEnd, triggers) !== null
      ) {
        activate();
      }
    },
    [activate, composer, onCompositionChange, syncLiveCaret, triggers],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      const nativeEvent = event.nativeEvent;
      if (isImeComposing(nativeEvent)) return;

      if (rendererRef.current.dispatchAppCommandKey(nativeEvent)) {
        event.preventDefault();
        return;
      }

      if (isNonImeKey(nativeEvent, "Escape")) {
        event.preventDefault();
        if (onEscape) {
          onEscape();
        } else {
          textareaRef.current?.blur();
        }
        return;
      }

      if (isModifierSubmitKeyEvent(nativeEvent)) {
        if (canModifierSubmit && onModifierSubmit) {
          event.preventDefault();
          onModifierSubmit();
          return;
        }
      }

      if (
        isNonImeKey(nativeEvent, "Enter") &&
        !nativeEvent.shiftKey &&
        !nativeEvent.ctrlKey &&
        !nativeEvent.metaKey &&
        !nativeEvent.altKey &&
        !isPointerCoarse
      ) {
        event.preventDefault();
        if (canPrimarySubmit) {
          onSubmit();
        }
        return;
      }

      if (
        history &&
        history.entries.length > 0 &&
        valueRef.current.trim().length === 0 &&
        attachments.length === 0 &&
        isNonImeKey(nativeEvent, "ArrowUp") &&
        !nativeEvent.shiftKey &&
        !nativeEvent.ctrlKey &&
        !nativeEvent.metaKey &&
        !nativeEvent.altKey
      ) {
        const textarea = event.currentTarget;
        const atEnd =
          textarea.selectionStart === textarea.value.length &&
          textarea.selectionEnd === textarea.value.length;
        if (atEnd) {
          event.preventDefault();
          activate((handoff) => {
            handoff.pendingHistoryKey = "ArrowUp";
          });
        }
      }
    },
    [
      activate,
      attachments.length,
      canModifierSubmit,
      canPrimarySubmit,
      history,
      isPointerCoarse,
      onEscape,
      onModifierSubmit,
      onSubmit,
    ],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const clipboardData = event.clipboardData;
      const html = clipboardData?.getData("text/html") ?? "";
      const plainText = clipboardData?.getData("text/plain") ?? "";
      const files = Array.from(clipboardData?.items ?? [])
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);

      const hasFiles = onAttachFiles !== undefined && files.length > 0;
      const isLargeText =
        onAttachFiles !== undefined &&
        plainText.length >= PASTED_TEXT_ATTACHMENT_MIN_LENGTH;
      const hasCopiedMessage =
        html.length > 0 &&
        rendererRef.current.clipboard.readMessage(html) !== null;
      const hasRichHtml = htmlNeedsRichPaste(html);
      const hasThreadLink =
        plainText.length > 0 &&
        textHasThreadLinkCandidate(plainText, (url) =>
          rendererRef.current.threadLinks.parse(url),
        );

      if (
        hasFiles ||
        isLargeText ||
        hasCopiedMessage ||
        hasRichHtml ||
        hasThreadLink
      ) {
        event.preventDefault();
        activate((handoff) => {
          handoff.pendingPaste = { plainText, html, files };
        });
        return;
      }

      if (hasQuoteLine(plainText)) {
        activate();
      }
    },
    [activate, onAttachFiles],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLFormElement>) => {
      if (!onAttachFiles) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      activate((handoff) => {
        handoff.pendingFiles.push(...files);
      });
    },
    [activate, onAttachFiles],
  );

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (canPrimarySubmit) onSubmit();
    },
    [canPrimarySubmit, onSubmit],
  );

  const handleFormMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLFormElement>) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("button, a, input, select, textarea")) return;
      textareaRef.current?.focus();
    },
    [],
  );

  const handleVoiceClick = useCallback(() => {
    if (!voice || !canStartVoiceInput) return;
    activate((handoff) => {
      handoff.pendingVoiceStart = true;
    });
    void voice.start();
  }, [activate, canStartVoiceInput, voice]);

  const handleVoicePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!isPointerCoarse || event.button !== 0) return;
      event.preventDefault();
    },
    [isPointerCoarse],
  );

  const effectiveSubmitTitle = isAttaching
    ? "Uploading attachments..."
    : submitDisabledReason && !canSubmit
      ? submitDisabledReason
      : submitTitle;

  const submitButton = (
    <Button
      data-promptbox-submit-action=""
      type="submit"
      size={showCompactLayout ? "icon" : "sm"}
      variant="default"
      aria-label={effectiveSubmitTitle}
      aria-busy={isSubmitting || isAttaching}
      disabled={!canSubmit}
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        showCompactLayout
          ? COMPACT_PROMPT_ACTION_BUTTON_CLASS
          : ["ml-1", COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS],
        "transition-colors",
        submitLabel !== undefined &&
          !showCompactLayout &&
          "size-auto h-8 gap-1.5 px-2.5",
      )}
    >
      {isSubmitting || isAttaching ? (
        <ActivityMotion motion="spin" icon="Loading" iconClassName="size-4" />
      ) : (
        <>
          <SdkIcon name={submitIcon ?? "CornerDownLeft"} className="size-4" />
          {submitLabel !== undefined && !showCompactLayout ? (
            <span data-promptbox-submit-label="">{submitLabel}</span>
          ) : null}
        </>
      )}
    </Button>
  );

  return (
    <form
      ref={formRef}
      data-promptbox=""
      data-promptbox-boot=""
      data-promptbox-compact={showCompactLayout ? "" : undefined}
      data-promptbox-collapsed={compact === undefined ? undefined : ""}
      onSubmit={handleSubmit}
      onMouseDown={handleFormMouseDown}
      onDragOver={(event) => {
        if (!onAttachFiles) return;
        event.preventDefault();
      }}
      onDrop={handleDrop}
      className={cn(
        "group/promptbox relative w-full rounded-xl border border-border bg-background shadow-lift",
        showCompactLayout && "overflow-hidden",
      )}
    >
      {destination ? <div className="px-3 pt-1.5">{destination}</div> : null}
      <div
        data-promptbox-layout=""
        className={cn(COLLAPSING_GRID_CLASS, showCompactLayout && "relative")}
        style={{ gridTemplateRows: "1fr" }}
      >
        <div
          data-promptbox-main=""
          className={cn(
            "min-h-0 overflow-hidden transition-opacity duration-[180ms] motion-reduce:transition-none",
            showCompactLayout && "relative flex h-12 items-center",
          )}
        >
          <div
            data-promptbox-input-region=""
            className={cn("relative", showCompactLayout && "min-w-0 flex-1")}
          >
            {!showCompactLayout ? (
              <>
                <div data-promptbox-expanded-only="">
                  <AppCommandShortcutHint
                    shortcut={renderer.focusComposerShortcut}
                    className={cn(
                      "absolute top-2 z-20 group-focus-within/promptbox:hidden",
                      onCollapse ? "right-10" : "right-2",
                    )}
                  />
                </div>
                {onCollapse ? (
                  <div
                    data-promptbox-expanded-only=""
                    data-promptbox-standard-actions=""
                    className="absolute right-[13px] top-2 z-20 flex items-center"
                  >
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      onMouseDown={(event) => {
                        event.preventDefault();
                      }}
                      onClick={onCollapse}
                      aria-label="Collapse prompt box"
                      className={cn(
                        CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
                        COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
                        PROMPT_STACK_EDGE_CARET_BUTTON_WIDTH_CLASS,
                      )}
                    >
                      <Icon name="ChevronDown" className="size-3.5" />
                    </Button>
                  </div>
                ) : null}
              </>
            ) : null}
            <div
              ref={scrollContainerRef}
              data-promptbox-editor-scroll=""
              aria-busy={composerInputLocked || undefined}
              onScroll={syncLiveCaret}
              className={cn(
                "w-full overflow-y-auto bg-transparent px-4 pb-1 pr-14 pt-3 outline-none",
                COARSE_POINTER_TEXT_BASE_CLASS,
                "leading-relaxed",
                showCompactLayout && "h-12 overflow-hidden pb-0 pr-2 pt-0",
              )}
              style={{
                minHeight: showCompactLayout
                  ? "48px"
                  : `min(${minHeight}px, max(${COMPOSER_EDITOR_SINGLE_LINE_HEIGHT}px, var(${COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY}, ${minHeight}px)))`,
                height: showCompactLayout ? "48px" : undefined,
                maxHeight: showCompactLayout
                  ? "48px"
                  : `min(${COMPOSER_EDITOR_MAX_HEIGHT_BY_LAYOUT[layoutKind]}, var(${COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY}, 100dvh))`,
              }}
            >
              <div
                data-promptbox-editor-content=""
                data-promptbox-compact-content={
                  showCompactLayout ? "" : undefined
                }
                className={cn(
                  "h-full min-h-full",
                  showCompactLayout && "flex items-center",
                )}
              >
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={value}
                  readOnly={composerInputLocked}
                  tabIndex={composerInputLocked ? -1 : 0}
                  aria-readonly={composerInputLocked ? "true" : undefined}
                  aria-label={effectivePlaceholder}
                  placeholder={effectivePlaceholder}
                  enterKeyHint={editorEnterKeyHint}
                  onChange={handleChange}
                  onCompositionStart={handleCompositionStart}
                  onCompositionEnd={handleCompositionEnd}
                  onKeyDown={handleKeyDown}
                  onKeyUp={syncLiveCaret}
                  onMouseUp={syncLiveCaret}
                  onPaste={handlePaste}
                  onSelect={syncLiveCaret}
                  onFocus={syncLiveCaret}
                  onBlur={syncLiveCaret}
                  className={cn(
                    "block w-full resize-none bg-transparent leading-[1.7] outline-none",
                    "placeholder:font-light placeholder:text-subtle-foreground placeholder:opacity-70",
                    showCompactLayout
                      ? "h-[1.7em] overflow-hidden whitespace-nowrap"
                      : "min-h-full overflow-hidden",
                  )}
                />
              </div>
            </div>
          </div>

          <ComposerRoot
            rootRef={formRef}
            editor={composerEditor}
            menuRef={menuRef}
            menuOpen={false}
          />

          <div
            data-promptbox-action-row=""
            className={cn(
              "relative flex shrink-0 select-none flex-row flex-wrap items-center gap-3 pb-2 pl-3.5 pr-[13px] pt-1.5",
              showCompactLayout && "flex-nowrap gap-0 p-0 pr-2",
            )}
          >
            {!showCompactLayout ? (
              <div
                data-promptbox-expanded-only=""
                data-promptbox-standard-actions=""
                className="flex min-w-9 flex-1 flex-row items-center gap-1"
                aria-live="polite"
              >
                {hasPlusMenu ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Prompt actions"
                    onPointerEnter={onWarmFullEditor}
                    onFocus={onWarmFullEditor}
                    onClick={() => {
                      activate((handoff) => {
                        handoff.pendingPlusMenu = true;
                      });
                    }}
                    className={cn(
                      COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
                      CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
                      "-ml-1.5",
                    )}
                  >
                    <Icon name="Plus" className="size-4" />
                  </Button>
                ) : null}
                {executionControls}
              </div>
            ) : null}
            <div
              data-promptbox-standard-actions=""
              className="flex min-w-0 max-w-full shrink-0 flex-row flex-wrap items-center justify-end gap-1"
            >
              {!showCompactLayout ? (
                <div
                  className="contents"
                  onPointerEnter={onWarmFullEditor}
                  onFocus={onWarmFullEditor}
                >
                  <contributions.Actions />
                </div>
              ) : null}
              {compactBeforeSend}
              {!showCompactLayout || showCompactVoiceAction ? (
                voice && (!showVoiceAsPrimaryAction || showStop) ? (
                  <VoiceInputButton
                    warning={voice.microphoneWarning ?? null}
                    data-promptbox-expanded-only={
                      showCompactLayout ? undefined : ""
                    }
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={
                      !voice.isSupported
                        ? voice.unsupportedMessage
                        : "Start voice input"
                    }
                    disabled={!canStartVoiceInput}
                    onPointerEnter={onWarmFullEditor}
                    onPointerDown={handleVoicePointerDown}
                    onClick={handleVoiceClick}
                    className={
                      showCompactLayout
                        ? COMPACT_PROMPT_ACTION_BUTTON_CLASS
                        : COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS
                    }
                  >
                    <Icon name="Mic" className="size-4" />
                  </VoiceInputButton>
                ) : null
              ) : null}
              <div
                data-promptbox-submit-group=""
                className="flex shrink-0 flex-row items-center"
              >
                {showStop ? (
                  <Button
                    data-promptbox-submit-action=""
                    type="button"
                    size="icon"
                    variant="secondary"
                    aria-label="Stop run"
                    onClick={onStop}
                    className={
                      showCompactLayout
                        ? COMPACT_PROMPT_ACTION_BUTTON_CLASS
                        : COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS
                    }
                  >
                    <Icon
                      name="Square"
                      className="size-3.5 fill-current [&_*]:stroke-0"
                    />
                  </Button>
                ) : showVoiceAsPrimaryAction ? (
                  <VoiceInputButton
                    warning={voice?.microphoneWarning ?? null}
                    data-promptbox-submit-action=""
                    type="button"
                    size={showCompactLayout ? "icon" : "sm"}
                    variant="default"
                    aria-label="Start voice input"
                    onPointerEnter={onWarmFullEditor}
                    onPointerDown={handleVoicePointerDown}
                    onClick={handleVoiceClick}
                    className={cn(
                      showCompactLayout
                        ? COMPACT_PROMPT_ACTION_BUTTON_CLASS
                        : ["ml-1", COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS],
                      "transition-colors",
                    )}
                  >
                    <Icon name="Mic" className="size-4" />
                  </VoiceInputButton>
                ) : hasSendMenu ? (
                  <div
                    data-promptbox-send-menu=""
                    className={cn(
                      "group/send ml-1 inline-flex items-center rounded-md [&_[data-promptbox-submit-action]]:ml-0",
                      "bg-foreground text-background [&_button]:!bg-transparent [&_button]:!text-inherit [&_button]:!opacity-100",
                      hasSubmittableInput &&
                        "[&_[data-promptbox-submit-action]]:rounded-r-none",
                      canSubmit
                        ? "[&_button:hover]:!bg-background/15"
                        : "opacity-50",
                    )}
                  >
                    {submitButton}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label="Send options"
                      disabled={!canSubmit}
                      aria-hidden={hasSubmittableInput ? undefined : true}
                      onPointerEnter={onWarmFullEditor}
                      onClick={() => {
                        if (!canSubmit) return;
                        activate((handoff) => {
                          handoff.pendingSendMenu = true;
                        });
                      }}
                      className={cn(
                        "min-w-0 overflow-hidden rounded-l-none px-0 transition-[width] duration-150 ease-out motion-reduce:transition-none",
                        hasSubmittableInput ? "w-6" : "w-0",
                      )}
                    >
                      <Icon
                        name="ChevronDown"
                        className="opacity-50 transition-opacity duration-150 group-hover/send:opacity-100 group-focus-within/send:opacity-100 motion-reduce:transition-none"
                      />
                    </Button>
                  </div>
                ) : (
                  submitButton
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
