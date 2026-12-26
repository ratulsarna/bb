import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { PromptTextMention } from "@bb/domain";
import type { PromptDraftAttachment, PromptDraftState } from "@bb/client-core";
import {
  arePromptDraftStatesEqual,
  emptyPromptDraftState,
  isPromptDraftEmpty,
  mergeUnsentPromptDraft,
  parsePromptDraftStorage,
  promptDraftToInput,
  serializePromptDraftStorage,
} from "@bb/client-core";

const PROMPT_DRAFT_STORAGE_PREFIX = "bb.promptbox.contents";
const PROMPT_DRAFT_STORAGE_VERSION = "3";
const PROMPT_DRAFT_STORAGE_KEY_PREFIX = `${PROMPT_DRAFT_STORAGE_PREFIX}-`;
const PROMPT_DRAFT_STORAGE_KEY_SUFFIX = `-${PROMPT_DRAFT_STORAGE_VERSION}`;
const PROMPT_DRAFT_PERSIST_DEBOUNCE_MS = 250;

export type PromptDraftScope =
  | { kind: "automation-edit"; automationId: string }
  | { kind: "new-thread" }
  | { kind: "plugin-new-thread"; key: string }
  | { kind: "plugin-follow-up"; key: string }
  | { kind: "thread"; projectId: string; threadId: string };

interface PromptDraftCacheEntry {
  rawValue: string | null;
  draft: PromptDraftState;
}

type PromptDraftListener = () => void;

interface PromptDraftWriteOptions {
  persist: "immediate" | "deferred";
}

const EMPTY_PROMPT_DRAFT = emptyPromptDraftState();
const EMPTY_THREAD_ID_SET: ReadonlySet<string> = new Set();
const promptDraftCache = new Map<string, PromptDraftCacheEntry>();
const promptDraftSubscribers = new Map<string, Set<PromptDraftListener>>();
const pendingPromptDraftStorageKeys = new Set<string>();
const promptDraftPersistTimers = new Map<string, number>();
const draftPresenceIndexListeners = new Set<PromptDraftListener>();
let nonEmptyDraftKeys: Set<string> | null = null;
let nonEmptyDraftKeysVersion = 0;
let lastObservedStorageLength = -1;
let promptDraftStorageObserverInitialized = false;

function isPromptDraftStorageKey(key: string): boolean {
  return (
    key.startsWith(PROMPT_DRAFT_STORAGE_KEY_PREFIX) &&
    key.endsWith(PROMPT_DRAFT_STORAGE_KEY_SUFFIX)
  );
}

function readLocalStorageLength(): number {
  if (typeof window === "undefined") return -1;
  try {
    return window.localStorage.length;
  } catch {
    return -1;
  }
}

function emitDraftPresenceIndexChange(): void {
  nonEmptyDraftKeysVersion += 1;
  for (const listener of draftPresenceIndexListeners) {
    listener();
  }
}

function rebuildNonEmptyDraftKeys(): Set<string> {
  const next = new Set<string>();
  if (typeof window !== "undefined") {
    try {
      const length = window.localStorage.length;
      if (length === 0 && lastObservedStorageLength > 0) {
        for (const cachedKey of [...promptDraftCache.keys()]) {
          if (!pendingPromptDraftStorageKeys.has(cachedKey)) {
            promptDraftCache.delete(cachedKey);
          }
        }
      }
      for (let index = 0; index < length; index += 1) {
        const key = window.localStorage.key(index);
        if (
          key === null ||
          !isPromptDraftStorageKey(key) ||
          pendingPromptDraftStorageKeys.has(key)
        ) {
          continue;
        }
        if (!isPromptDraftEmpty(readPromptDraft(key))) {
          next.add(key);
        }
      }
      lastObservedStorageLength = length;
    } catch {
      lastObservedStorageLength = -1;
    }
  }
  for (const key of pendingPromptDraftStorageKeys) {
    const draft = promptDraftCache.get(key)?.draft ?? EMPTY_PROMPT_DRAFT;
    if (!isPromptDraftEmpty(draft)) {
      next.add(key);
    }
  }
  nonEmptyDraftKeys = next;
  return next;
}

function getNonEmptyDraftKeys(): ReadonlySet<string> {
  if (typeof window === "undefined") {
    return EMPTY_THREAD_ID_SET;
  }
  const currentLength = readLocalStorageLength();
  if (
    nonEmptyDraftKeys === null ||
    currentLength !== lastObservedStorageLength
  ) {
    return rebuildNonEmptyDraftKeys();
  }
  return nonEmptyDraftKeys;
}

function updateDraftPresenceIndex(storageKey: string, hasInput: boolean): void {
  if (nonEmptyDraftKeys === null) return;
  if (hasInput) {
    if (!nonEmptyDraftKeys.has(storageKey)) {
      nonEmptyDraftKeys.add(storageKey);
      emitDraftPresenceIndexChange();
    }
  } else if (nonEmptyDraftKeys.delete(storageKey)) {
    emitDraftPresenceIndexChange();
  }
}

function subscribeDraftPresenceIndex(
  listener: PromptDraftListener,
): () => void {
  ensurePromptDraftStorageObserver();
  draftPresenceIndexListeners.add(listener);
  return () => {
    draftPresenceIndexListeners.delete(listener);
  };
}

function normalizeStorageSegment(value: string): string {
  return encodeURIComponent(value.trim());
}

function readPromptDraft(storageKey: string | null): PromptDraftState {
  if (!storageKey || typeof window === "undefined") {
    return EMPTY_PROMPT_DRAFT;
  }

  if (pendingPromptDraftStorageKeys.has(storageKey)) {
    return promptDraftCache.get(storageKey)?.draft ?? EMPTY_PROMPT_DRAFT;
  }

  const rawValue = window.localStorage.getItem(storageKey);
  const cachedEntry = promptDraftCache.get(storageKey);
  if (cachedEntry && cachedEntry.rawValue === rawValue) {
    return cachedEntry.draft;
  }

  const draft = parsePromptDraftStorage(rawValue);
  promptDraftCache.set(storageKey, {
    rawValue,
    draft,
  });
  return draft;
}

function emitPromptDraftChange(storageKey: string): void {
  const listeners = promptDraftSubscribers.get(storageKey);
  if (!listeners || listeners.size === 0) return;

  for (const listener of listeners) {
    listener();
  }
}

function clearPromptDraftPersistTimer(storageKey: string): void {
  const timerId = promptDraftPersistTimers.get(storageKey);
  if (timerId === undefined || typeof window === "undefined") return;

  window.clearTimeout(timerId);
  promptDraftPersistTimers.delete(storageKey);
}

function persistPromptDraftCache(storageKey: string): boolean {
  if (typeof window === "undefined") return false;

  clearPromptDraftPersistTimer(storageKey);
  const cachedEntry = promptDraftCache.get(storageKey);
  const serialized = serializePromptDraftStorage(
    cachedEntry?.draft ?? EMPTY_PROMPT_DRAFT,
  );
  try {
    if (serialized === null) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, serialized);
    }
    if (cachedEntry) cachedEntry.rawValue = serialized;
    pendingPromptDraftStorageKeys.delete(storageKey);
    lastObservedStorageLength = readLocalStorageLength();
    return true;
  } catch (error) {
    pendingPromptDraftStorageKeys.add(storageKey);
    if (cachedEntry)
      cachedEntry.rawValue = readStoredPromptDraftValue(storageKey);
    lastObservedStorageLength = readLocalStorageLength();
    console.warn(
      `[prompt-draft] could not persist draft for ${storageKey}; keeping it in memory only`,
      error,
    );
    return false;
  }
}

function readStoredPromptDraftValue(storageKey: string): string | null {
  try {
    return window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function schedulePromptDraftPersist(storageKey: string): void {
  if (typeof window === "undefined") return;

  clearPromptDraftPersistTimer(storageKey);
  pendingPromptDraftStorageKeys.add(storageKey);
  const timerId = window.setTimeout(() => {
    persistPromptDraftCache(storageKey);
  }, PROMPT_DRAFT_PERSIST_DEBOUNCE_MS);
  promptDraftPersistTimers.set(storageKey, timerId);
}

export function flushPendingPromptDraftPersists(): boolean {
  let persisted = true;
  for (const storageKey of Array.from(pendingPromptDraftStorageKeys)) {
    if (!persistPromptDraftCache(storageKey)) persisted = false;
  }
  return persisted;
}

function ensurePromptDraftStorageObserver(): void {
  if (promptDraftStorageObserverInitialized || typeof window === "undefined") {
    return;
  }

  promptDraftStorageObserverInitialized = true;
  window.addEventListener("storage", (event) => {
    if (!event.key) {
      for (const cachedKey of [...promptDraftCache.keys()]) {
        if (!pendingPromptDraftStorageKeys.has(cachedKey)) {
          promptDraftCache.delete(cachedKey);
        }
      }
      nonEmptyDraftKeys = null;
      lastObservedStorageLength = -1;
      emitDraftPresenceIndexChange();
      for (const storageKey of [...promptDraftSubscribers.keys()]) {
        if (!pendingPromptDraftStorageKeys.has(storageKey)) {
          emitPromptDraftChange(storageKey);
        }
      }
      return;
    }
    if (pendingPromptDraftStorageKeys.has(event.key)) return;
    promptDraftCache.delete(event.key);
    lastObservedStorageLength = readLocalStorageLength();
    if (isPromptDraftStorageKey(event.key)) {
      updateDraftPresenceIndex(
        event.key,
        !isPromptDraftEmpty(readPromptDraft(event.key)),
      );
    }
    emitPromptDraftChange(event.key);
  });
  window.addEventListener("pagehide", flushPendingPromptDraftPersists);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushPendingPromptDraftPersists();
    }
  });
}

function subscribePromptDraft(
  storageKey: string | null,
  listener: PromptDraftListener,
): () => void {
  if (!storageKey) {
    return () => {};
  }

  ensurePromptDraftStorageObserver();

  let listeners = promptDraftSubscribers.get(storageKey);
  if (!listeners) {
    listeners = new Set();
    promptDraftSubscribers.set(storageKey, listeners);
  }

  listeners.add(listener);
  return () => {
    const existingListeners = promptDraftSubscribers.get(storageKey);
    if (!existingListeners) return;

    existingListeners.delete(listener);
    if (existingListeners.size === 0) {
      promptDraftSubscribers.delete(storageKey);
    }
  };
}

function writePromptDraft(
  storageKey: string | null,
  value: PromptDraftState,
  options: PromptDraftWriteOptions = { persist: "immediate" },
): void {
  if (!storageKey || typeof window === "undefined") return;

  const normalizedDraft = isPromptDraftEmpty(value)
    ? EMPTY_PROMPT_DRAFT
    : value;
  promptDraftCache.set(storageKey, {
    rawValue: null,
    draft: normalizedDraft,
  });
  if (options.persist === "deferred") {
    schedulePromptDraftPersist(storageKey);
  } else {
    persistPromptDraftCache(storageKey);
  }
  updateDraftPresenceIndex(storageKey, normalizedDraft !== EMPTY_PROMPT_DRAFT);
  emitPromptDraftChange(storageKey);
}

function seedPromptDraftIfEmpty(
  storageKey: string | null,
  value: PromptDraftState,
): boolean {
  if (
    !storageKey ||
    typeof window === "undefined" ||
    isPromptDraftEmpty(value)
  ) {
    return false;
  }

  if (!isPromptDraftEmpty(readPromptDraft(storageKey))) {
    return false;
  }

  writePromptDraft(storageKey, value);
  return true;
}

function getPromptDraftStorageKey(scope: PromptDraftScope): string {
  if (scope.kind === "automation-edit") {
    const normalizedAutomationId = normalizeStorageSegment(scope.automationId);
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-automation-edit-${normalizedAutomationId}-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  if (scope.kind === "new-thread") {
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-draft-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  if (scope.kind === "plugin-new-thread") {
    const normalizedKey = normalizeStorageSegment(scope.key);
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-plugin-draft-${normalizedKey}-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  if (scope.kind === "plugin-follow-up") {
    const normalizedKey = normalizeStorageSegment(scope.key);
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-plugin-follow-up-${normalizedKey}-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  const normalizedProjectId = normalizeStorageSegment(scope.projectId);
  const normalizedThreadId = normalizeStorageSegment(scope.threadId);
  return `${PROMPT_DRAFT_STORAGE_PREFIX}-${normalizedProjectId}-${normalizedThreadId}-${PROMPT_DRAFT_STORAGE_VERSION}`;
}

export interface PromptDraftController {
  storageKey: string;
  getCurrent: () => PromptDraftState;
  subscribe: (listener: () => void) => () => void;
  setDraft: (draft: PromptDraftState) => void;
  setTextAndMentions: (
    nextText: string,
    nextMentions: PromptTextMention[],
  ) => void;
  setAttachments: (attachments: PromptDraftAttachment[]) => void;
  addAttachment: (attachment: PromptDraftAttachment) => void;
  updateAttachments: (
    update: (attachments: PromptDraftAttachment[]) => PromptDraftAttachment[],
  ) => void;
  clear: () => void;
  clearIfCurrentMatches: (expectedDraft: PromptDraftState) => boolean;
  seedIfEmpty: (nextDraft: PromptDraftState) => void;
  restoreUnsent: (unsentDraft: PromptDraftState) => void;
}

type PromptDraftSendTarget = Pick<
  PromptDraftController,
  "clearIfCurrentMatches" | "restoreUnsent"
>;

export async function sendPromptDraft<Result>(
  target: PromptDraftSendTarget,
  submittedDraft: PromptDraftState,
  send: () => Promise<Result>,
): Promise<Result> {
  const cleared = target.clearIfCurrentMatches(submittedDraft);
  try {
    return await send();
  } catch (error) {
    if (cleared) {
      target.restoreUnsent(submittedDraft);
    }
    throw error;
  }
}

function createPromptDraftController(
  storageKey: string,
): PromptDraftController {
  return {
    storageKey,
    getCurrent: () => readPromptDraft(storageKey),
    subscribe: (listener) => subscribePromptDraft(storageKey, listener),
    setDraft: (draft) => writePromptDraft(storageKey, draft),
    setTextAndMentions: (nextText, nextMentions) => {
      writePromptDraft(
        storageKey,
        {
          ...readPromptDraft(storageKey),
          text: nextText,
          mentions: nextMentions,
        },
        { persist: "deferred" },
      );
    },
    setAttachments: (attachments) => {
      writePromptDraft(storageKey, {
        ...readPromptDraft(storageKey),
        attachments,
      });
    },
    addAttachment: (attachment) => {
      const currentDraft = readPromptDraft(storageKey);
      const alreadyExists = currentDraft.attachments.some(
        (existingAttachment) => existingAttachment.path === attachment.path,
      );
      if (alreadyExists) return;

      writePromptDraft(storageKey, {
        ...currentDraft,
        attachments: [...currentDraft.attachments, attachment],
      });
    },
    updateAttachments: (update) => {
      const currentDraft = readPromptDraft(storageKey);
      writePromptDraft(storageKey, {
        ...currentDraft,
        attachments: update(currentDraft.attachments),
      });
    },
    clear: () => writePromptDraft(storageKey, EMPTY_PROMPT_DRAFT),
    clearIfCurrentMatches: (expectedDraft) => {
      if (
        !arePromptDraftStatesEqual(readPromptDraft(storageKey), expectedDraft)
      ) {
        return false;
      }

      writePromptDraft(storageKey, EMPTY_PROMPT_DRAFT);
      return true;
    },
    seedIfEmpty: (nextDraft) => {
      seedPromptDraftIfEmpty(storageKey, nextDraft);
    },
    restoreUnsent: (unsentDraft) => {
      writePromptDraft(
        storageKey,
        mergeUnsentPromptDraft(unsentDraft, readPromptDraft(storageKey)),
      );
    },
  };
}

export function getPromptDraftAccessor(
  scope: PromptDraftScope,
): PromptDraftController {
  return createPromptDraftController(getPromptDraftStorageKey(scope));
}

export function usePromptDraftController(
  scope: PromptDraftScope,
): PromptDraftController {
  const storageKey = getPromptDraftStorageKey(scope);
  return useMemo(() => createPromptDraftController(storageKey), [storageKey]);
}

type PromptDraftSource = Pick<
  PromptDraftController,
  "getCurrent" | "subscribe"
>;

export function usePromptDraftSnapshot(
  source: PromptDraftSource,
): PromptDraftState {
  return useSyncExternalStore(
    source.subscribe,
    source.getCurrent,
    () => EMPTY_PROMPT_DRAFT,
  );
}

export function usePromptDraftInputEmpty(source: PromptDraftSource): boolean {
  return useSyncExternalStore(
    source.subscribe,
    () => promptDraftToInput(source.getCurrent()).length === 0,
    () => true,
  );
}

export function usePromptDraftStorage(scope: PromptDraftScope) {
  const controller = usePromptDraftController(scope);
  const draft = usePromptDraftSnapshot(controller);

  return useMemo(
    () => ({
      ...controller,
      value: draft.text,
      text: draft.text,
      mentions: draft.mentions,
      attachments: draft.attachments,
    }),
    [controller, draft.attachments, draft.mentions, draft.text],
  );
}

export function usePromptDraftHasInput(scope: PromptDraftScope): boolean {
  const storageKey = getPromptDraftStorageKey(scope);

  return useSyncExternalStore(
    useCallback(
      (listener) => subscribePromptDraft(storageKey, listener),
      [storageKey],
    ),
    useCallback(
      () => !isPromptDraftEmpty(readPromptDraft(storageKey)),
      [storageKey],
    ),
    () => false,
  );
}

interface PromptDraftThreadRef {
  id: string;
  projectId: string;
}

function getEmptyPresenceSnapshot(): string {
  return "";
}

function createPromptDraftThreadPresenceStore(
  threads: readonly PromptDraftThreadRef[],
): {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => string;
} {
  let cachedVersion = -1;
  let cachedKeysRef: ReadonlySet<string> | null = null;
  let cachedSignature = "";
  let projectPrefixById: Map<string, string> | null = null;
  return {
    subscribe: subscribeDraftPresenceIndex,
    getSnapshot: (): string => {
      const activeKeys = getNonEmptyDraftKeys();
      const version = nonEmptyDraftKeysVersion;
      if (cachedVersion === version && cachedKeysRef === activeKeys) {
        return cachedSignature;
      }
      cachedVersion = version;
      cachedKeysRef = activeKeys;
      if (activeKeys.size === 0) {
        cachedSignature = "";
        return cachedSignature;
      }
      projectPrefixById ??= new Map();
      const matched: string[] = [];
      const seen = new Set<string>();
      for (const thread of threads) {
        if (seen.has(thread.id)) continue;
        let projectPrefix = projectPrefixById.get(thread.projectId);
        if (projectPrefix === undefined) {
          projectPrefix = `${PROMPT_DRAFT_STORAGE_KEY_PREFIX}${normalizeStorageSegment(thread.projectId)}-`;
          projectPrefixById.set(thread.projectId, projectPrefix);
        }
        const storageKey = `${projectPrefix}${normalizeStorageSegment(thread.id)}${PROMPT_DRAFT_STORAGE_KEY_SUFFIX}`;
        if (activeKeys.has(storageKey)) {
          seen.add(thread.id);
          matched.push(thread.id);
        }
      }
      cachedSignature = matched.join("\u0000");
      return cachedSignature;
    },
  };
}

export function usePromptDraftInputThreadIds(
  threads: readonly PromptDraftThreadRef[],
): ReadonlySet<string> {
  const presenceStore = useMemo(
    () => createPromptDraftThreadPresenceStore(threads),
    [threads],
  );

  const presenceSignature = useSyncExternalStore(
    presenceStore.subscribe,
    presenceStore.getSnapshot,
    getEmptyPresenceSnapshot,
  );

  return useMemo(
    () =>
      presenceSignature.length === 0
        ? EMPTY_THREAD_ID_SET
        : new Set(presenceSignature.split("\u0000")),
    [presenceSignature],
  );
}
