import {
  definePluginApp,
  experimental_useComposerRenderer as useComposerRenderer,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { BootComposer } from "./src/BootComposer";
import {
  createEmptyBootHandoff,
  type BootCaretSnapshot,
  type BootHandoffState,
} from "./src/boot-handoff";
import type { LazyPromptBoxEntryProps } from "./src/LazyPromptBoxEntry";
import "./src/composer.css";

type LazyPromptBoxEntryComponent = ComponentType<LazyPromptBoxEntryProps>;
type LazyPromptBoxEntryLoader = () => Promise<{
  default: LazyPromptBoxEntryComponent;
}>;

let loadedEntry: LazyPromptBoxEntryComponent | null = null;
let loadEntryPromise: Promise<LazyPromptBoxEntryComponent> | null = null;
let customEntryLoader: LazyPromptBoxEntryLoader | null = null;

function loadPromptBoxEntry(): Promise<LazyPromptBoxEntryComponent> {
  if (loadedEntry !== null) return Promise.resolve(loadedEntry);
  const loader =
    customEntryLoader ?? (() => import("./src/LazyPromptBoxEntry"));
  loadEntryPromise ??= loader()
    .then((mod) => {
      loadedEntry = mod.default;
      return mod.default;
    })
    .catch((error: unknown) => {
      loadEntryPromise = null;
      throw error;
    });
  return loadEntryPromise;
}

export async function preloadComposerEditor(): Promise<void> {
  await loadPromptBoxEntry();
}

export function resetComposerEditorForTest(
  loader: LazyPromptBoxEntryLoader | null = null,
): void {
  loadedEntry = null;
  loadEntryPromise = null;
  customEntryLoader = loader;
}

function Composer() {
  const { input } = useComposerRenderer();
  const composer = useComposer();
  const composerKey = composer.key;
  const [Entry, setEntry] = useState<LazyPromptBoxEntryComponent | null>(
    () => loadedEntry,
  );
  const composerKeyRef = useRef(composerKey);
  const liveHandoffRef = useRef<BootHandoffState | null>(null);
  const activationKeyRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const pendingResolvedEntryRef = useRef<{
    composerKey: string;
    entry: LazyPromptBoxEntryComponent;
  } | null>(null);
  const mountedRef = useRef(true);

  useLayoutEffect(() => {
    const previousKey = composerKeyRef.current;
    composerKeyRef.current = composerKey;
    if (previousKey !== composerKey) {
      if (
        liveHandoffRef.current !== null &&
        liveHandoffRef.current.composerKey !== composerKey
      ) {
        liveHandoffRef.current = null;
      }
      if (activationKeyRef.current !== composerKey) {
        activationKeyRef.current = null;
      }
      if (
        pendingResolvedEntryRef.current !== null &&
        pendingResolvedEntryRef.current.composerKey !== composerKey
      ) {
        pendingResolvedEntryRef.current = null;
      }
      isComposingRef.current = false;
    }
  }, [composerKey]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const warmFullEditor = useCallback(() => {
    void loadPromptBoxEntry();
  }, []);

  const syncCaret = useCallback((caret: BootCaretSnapshot) => {
    const current = liveHandoffRef.current;
    if (current !== null && current.composerKey === composerKeyRef.current) {
      liveHandoffRef.current = { ...current, caret };
    }
  }, []);

  const handleCompositionChange = useCallback((composing: boolean) => {
    isComposingRef.current = composing;
    if (composing) return;
    const pending = pendingResolvedEntryRef.current;
    if (pending === null) return;
    pendingResolvedEntryRef.current = null;
    if (mountedRef.current && pending.composerKey === composerKeyRef.current) {
      setEntry(() => pending.entry);
    }
  }, []);

  const activateFullEditor = useCallback(
    (
      caret: BootCaretSnapshot,
      mutate?: (handoff: BootHandoffState) => void,
    ) => {
      const requestKey = composerKeyRef.current;
      const existing =
        liveHandoffRef.current?.composerKey === requestKey
          ? liveHandoffRef.current
          : null;
      const base = existing ?? createEmptyBootHandoff(requestKey, caret);
      const next: BootHandoffState = {
        ...base,
        composerKey: requestKey,
        caret,
        pendingFiles: [...base.pendingFiles],
      };
      mutate?.(next);
      liveHandoffRef.current = next;

      if (loadedEntry !== null) {
        if (isComposingRef.current) {
          pendingResolvedEntryRef.current = {
            composerKey: requestKey,
            entry: loadedEntry,
          };
          return;
        }
        setEntry(() => loadedEntry);
        return;
      }
      if (activationKeyRef.current === requestKey) return;
      activationKeyRef.current = requestKey;
      void loadPromptBoxEntry()
        .then((resolved) => {
          if (!mountedRef.current || composerKeyRef.current !== requestKey) {
            return;
          }
          if (isComposingRef.current) {
            pendingResolvedEntryRef.current = {
              composerKey: requestKey,
              entry: resolved,
            };
            return;
          }
          setEntry(() => resolved);
        })
        .catch(() => {
          if (activationKeyRef.current === requestKey) {
            activationKeyRef.current = null;
          }
        });
    },
    [],
  );

  const consumeHandoff = useCallback((): BootHandoffState | null => {
    const current = liveHandoffRef.current;
    liveHandoffRef.current = null;
    if (current === null || current.composerKey !== composerKeyRef.current) {
      return null;
    }
    return current;
  }, []);

  if (Entry !== null) {
    return <Entry input={input} consumeHandoff={consumeHandoff} />;
  }

  return (
    <BootComposer
      input={input}
      onSyncCaret={syncCaret}
      onCompositionChange={handleCompositionChange}
      onWarmFullEditor={warmFullEditor}
      onActivateFullEditor={activateFullEditor}
    />
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_composer({
    id: "composer",
    title: "Composer",
    description:
      "bb's composer: rich text, @-mentions, slash commands, voice and attachments.",
    component: Composer,
  });
});
