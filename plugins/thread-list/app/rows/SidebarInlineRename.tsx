import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  useInlineRename,
  useRenameController,
  useRenameSessionValue,
  type InlineRenameArgs,
  type RenameController,
  type RenameSession,
} from "@/components/ui/inline-rename";
import type { InlineRenameEditor as InlineRenameEditorType } from "@/components/ui/inline-rename-editor";
import type { RenameSessionDialog as RenameSessionDialogType } from "@/components/ui/rename-session-dialog";

type RenameEditorComponent = typeof InlineRenameEditorType;
type RenameDialogComponent = typeof RenameSessionDialogType;

let loadedRenameEditor: RenameEditorComponent | null = null;
let loadRenameEditorPromise: Promise<RenameEditorComponent> | null = null;

function loadRenameEditor(): Promise<RenameEditorComponent> {
  if (loadedRenameEditor !== null) return Promise.resolve(loadedRenameEditor);
  loadRenameEditorPromise ??= import("@/components/ui/inline-rename-editor")
    .then((mod) => {
      loadedRenameEditor = mod.InlineRenameEditor;
      return mod.InlineRenameEditor;
    })
    .catch((error: unknown) => {
      loadRenameEditorPromise = null;
      throw error;
    });
  return loadRenameEditorPromise;
}

let loadedRenameDialog: RenameDialogComponent | null = null;
let loadRenameDialogPromise: Promise<RenameDialogComponent> | null = null;

function loadRenameDialog(): Promise<RenameDialogComponent> {
  if (loadedRenameDialog !== null) return Promise.resolve(loadedRenameDialog);
  loadRenameDialogPromise ??= import("@/components/ui/rename-session-dialog")
    .then((mod) => {
      loadedRenameDialog = mod.RenameSessionDialog;
      return mod.RenameSessionDialog;
    })
    .catch((error: unknown) => {
      loadRenameDialogPromise = null;
      throw error;
    });
  return loadRenameDialogPromise;
}

function DeferredInlineRenameEditor(
  props: Parameters<RenameEditorComponent>[0],
) {
  const [Editor, setEditor] = useState<ComponentType<
    Parameters<RenameEditorComponent>[0]
  > | null>(() => loadedRenameEditor);

  useEffect(() => {
    if (Editor !== null) return;
    let active = true;
    void loadRenameEditor().then((resolved) => {
      if (active) setEditor(() => resolved);
    });
    return () => {
      active = false;
    };
  }, [Editor]);

  if (Editor === null) return null;
  return <Editor {...props} />;
}

function DeferredRenameSessionDialog({
  controller,
}: {
  controller: RenameController;
}) {
  const presentation = useRenameSessionValue(
    controller,
    (session) => session.presentation,
  );
  const [Dialog, setDialog] = useState<RenameDialogComponent | null>(
    () => loadedRenameDialog,
  );

  useEffect(() => {
    if (presentation !== "dialog" || Dialog !== null) return;
    let active = true;
    void loadRenameDialog().then((resolved) => {
      if (active) setDialog(() => resolved);
    });
    return () => {
      active = false;
    };
  }, [Dialog, presentation]);

  if (Dialog === null) return null;
  return <Dialog controller={controller} />;
}

const SidebarRenameContext = createContext<RenameController | null>(null);

export function SidebarRenameProvider({ children }: { children: ReactNode }) {
  const controller = useRenameController();
  return (
    <SidebarRenameContext.Provider value={controller}>
      {children}
      <DeferredRenameSessionDialog controller={controller} />
    </SidebarRenameContext.Provider>
  );
}

export type SidebarRenameTarget = Pick<RenameSession, "kind" | "id" | "name">;

const IDLE_RENAME_STORE: Pick<RenameController, "subscribe" | "getSession"> = {
  subscribe: () => () => {},
  getSession: () => null,
};

export function useSidebarRenameState(): SidebarRenameTarget | null {
  const store = useContext(SidebarRenameContext) ?? IDLE_RENAME_STORE;
  const kind = useRenameSessionValue(store, (session) => session.kind);
  const id = useRenameSessionValue(store, (session) => session.id);
  const name = useRenameSessionValue(store, (session) => session.name);
  return useMemo(
    () =>
      kind === null || id === null || name === null ? null : { kind, id, name },
    [kind, id, name],
  );
}

export function useSidebarRename(args: InlineRenameArgs) {
  const controller = useContext(SidebarRenameContext);
  if (!controller) {
    throw new Error("useSidebarRename requires a SidebarRenameProvider");
  }
  return useInlineRename(args, {
    controller,
    Editor: DeferredInlineRenameEditor,
  });
}
