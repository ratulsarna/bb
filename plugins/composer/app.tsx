import {
  definePluginApp,
  experimental_useComposerRenderer as useComposerRenderer,
} from "@get-bb/plugin-sdk/app";
import {
  useCallback,
  useEffect,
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

let loadedEntry: LazyPromptBoxEntryComponent | null = null;
let loadEntryPromise: Promise<LazyPromptBoxEntryComponent> | null = null;

function loadPromptBoxEntry(): Promise<LazyPromptBoxEntryComponent> {
  if (loadedEntry !== null) return Promise.resolve(loadedEntry);
  loadEntryPromise ??= import("./src/LazyPromptBoxEntry")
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

export function resetComposerEditorForTest(): void {
  loadedEntry = null;
  loadEntryPromise = null;
}

function Composer() {
  const { input } = useComposerRenderer();
  const [Entry, setEntry] = useState<LazyPromptBoxEntryComponent | null>(
    () => loadedEntry,
  );
  const liveHandoffRef = useRef<BootHandoffState | null>(null);
  const activationStartedRef = useRef(false);
  const mountedRef = useRef(true);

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
    if (current !== null) {
      liveHandoffRef.current = { ...current, caret };
    }
  }, []);

  const activateFullEditor = useCallback(
    (
      caret: BootCaretSnapshot,
      mutate?: (handoff: BootHandoffState) => void,
    ) => {
      const base = liveHandoffRef.current ?? createEmptyBootHandoff(caret);
      const next: BootHandoffState = {
        ...base,
        caret,
        pendingFiles: [...base.pendingFiles],
      };
      mutate?.(next);
      liveHandoffRef.current = next;
      if (loadedEntry !== null) {
        setEntry(() => loadedEntry);
        return;
      }
      if (activationStartedRef.current) return;
      activationStartedRef.current = true;
      void loadPromptBoxEntry()
        .then((resolved) => {
          if (mountedRef.current) {
            setEntry(() => resolved);
          }
        })
        .catch(() => {
          activationStartedRef.current = false;
        });
    },
    [],
  );

  const consumeHandoff = useCallback((): BootHandoffState | null => {
    const current = liveHandoffRef.current;
    liveHandoffRef.current = null;
    return current;
  }, []);

  if (Entry !== null) {
    return <Entry input={input} consumeHandoff={consumeHandoff} />;
  }

  return (
    <BootComposer
      input={input}
      onSyncCaret={syncCaret}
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
