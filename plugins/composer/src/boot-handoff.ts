import { createContext } from "react";
import type {
  ComposerDraft,
  ExperimentalComposerCommandTrigger,
  ExperimentalComposerEditor,
  ExperimentalComposerInput,
  ExperimentalDroppedThreadMention,
} from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalComposerDecorationSource,
  PluginMentionTrigger,
} from "@get-bb/plugin-sdk";
import {
  findActiveTrigger,
  type ActiveTrigger,
  type TypeaheadTrigger,
} from "./mentions/find-active-trigger";

export interface BootCaretSnapshot {
  wasFocused: boolean;
  selectionStart: number;
  selectionEnd: number;
  scrollTop: number;
}

export interface BootPendingPaste {
  plainText: string;
  html: string;
  files: File[];
}

export interface BootHandoffState {
  composerKey: string;
  caret: BootCaretSnapshot;
  pendingPlusMenu: boolean;
  pendingSendMenu: boolean;
  pendingVoiceStart: boolean;
  pendingFiles: File[];
  pendingPaste: BootPendingPaste | null;
  pendingDroppedThreads: {
    threads: readonly ExperimentalDroppedThreadMention[];
    x: number;
    y: number;
  } | null;
  pendingPopup: { pluginId: string; popupId: string } | null;
  pendingInsert: { draft: ComposerDraft; block: boolean } | null;
  pendingHistoryKey: "ArrowUp" | "ArrowDown" | null;
}

export function createEmptyBootHandoff(
  composerKey: string,
  caret: BootCaretSnapshot,
): BootHandoffState {
  return {
    composerKey,
    caret,
    pendingPlusMenu: false,
    pendingSendMenu: false,
    pendingVoiceStart: false,
    pendingFiles: [],
    pendingPaste: null,
    pendingDroppedThreads: null,
    pendingPopup: null,
    pendingInsert: null,
    pendingHistoryKey: null,
  };
}

export const BootComposerReadyContext = createContext<
  ((editor: ExperimentalComposerEditor) => void) | null
>(null);

const DEFAULT_MENTION_TRIGGER: PluginMentionTrigger = "@";
const QUOTE_LINE_PATTERN = /(?:^|\n)>(?: |$|\n)/u;
const URL_CANDIDATE_PATTERN = /https?:\/\/[^\s<>"')]+/gu;
const RICH_HTML_MARKER_PATTERN = /data-bb-prompt-mention|<blockquote\b/iu;

export function buildBootTypeaheadTriggers(
  mentionTriggers: readonly PluginMentionTrigger[] | undefined,
  commandTriggers: readonly ExperimentalComposerCommandTrigger[] | undefined,
): TypeaheadTrigger[] {
  const mentions: TypeaheadTrigger[] = (
    mentionTriggers ?? [DEFAULT_MENTION_TRIGGER]
  ).map((char) => ({ char, kind: "mention" }));
  const commands: TypeaheadTrigger[] = (commandTriggers ?? []).map((char) => ({
    char,
    kind: "command",
  }));
  return [...mentions, ...commands];
}

export function findBootActiveTrigger(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  triggers: readonly TypeaheadTrigger[],
): ActiveTrigger | null {
  if (selectionStart !== selectionEnd || triggers.length === 0) return null;
  return findActiveTrigger(
    {
      state: {
        selection: { empty: true, from: selectionStart },
        doc: {
          textBetween: (from, to) => text.slice(from, to),
        },
      },
    },
    triggers,
  );
}

export function hasQuoteLine(text: string): boolean {
  return QUOTE_LINE_PATTERN.test(text);
}

export function textHasThreadLinkCandidate(
  text: string,
  parseLink: (url: string) => unknown,
): boolean {
  for (const match of text.matchAll(URL_CANDIDATE_PATTERN)) {
    const candidate = match[0].replace(/[.,;:!?]+$/u, "");
    if (parseLink(candidate) !== null) return true;
  }
  return false;
}

export function htmlNeedsRichPaste(html: string): boolean {
  return html.length > 0 && RICH_HTML_MARKER_PATTERN.test(html);
}

export function decorationSourcesMatchText(
  sources: readonly ExperimentalComposerDecorationSource[],
  text: string,
): boolean {
  if (text.length === 0 || sources.length === 0) return false;
  for (const source of sources) {
    for (const rule of source.effects) {
      try {
        const result: unknown = rule.match(text);
        if (Array.isArray(result) && result.length > 0) return true;
      } catch {}
    }
  }
  return false;
}

export function needsFullEditorForState({
  draft,
  input,
  decorationSources,
}: {
  draft: ComposerDraft;
  input: ExperimentalComposerInput;
  decorationSources: readonly ExperimentalComposerDecorationSource[];
}): boolean {
  if (draft.mentions.length > 0) return true;
  if (hasQuoteLine(draft.text)) return true;
  const attachments = input.attachments;
  if (attachments) {
    if ((attachments.items?.length ?? 0) > 0) return true;
    if ((attachments.pendingUploads?.length ?? 0) > 0) return true;
    if (attachments.error) return true;
  }
  const voice = input.voice;
  if (voice) {
    if (voice.state !== "idle") return true;
    if (voice.failedRecordings.length > 0) return true;
  }
  if (decorationSourcesMatchText(decorationSources, draft.text)) return true;
  return false;
}
