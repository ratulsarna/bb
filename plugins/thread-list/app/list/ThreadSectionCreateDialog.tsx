import { useEffect, useState, type ComponentType } from "react";
import type { ThreadSectionCreateDialogProps } from "./ThreadSectionCreateDialogImpl.js";

type DialogComponent = ComponentType<ThreadSectionCreateDialogProps>;

let loadedDialog: DialogComponent | null = null;
let loadDialogPromise: Promise<DialogComponent> | null = null;

function loadDialog(): Promise<DialogComponent> {
  if (loadedDialog !== null) return Promise.resolve(loadedDialog);
  loadDialogPromise ??= import("./ThreadSectionCreateDialogImpl.js")
    .then((mod) => {
      loadedDialog = mod.default;
      return mod.default;
    })
    .catch((error: unknown) => {
      loadDialogPromise = null;
      throw error;
    });
  return loadDialogPromise;
}

export function ThreadSectionCreateDialog(
  props: ThreadSectionCreateDialogProps,
) {
  const [Dialog, setDialog] = useState<DialogComponent | null>(
    () => loadedDialog,
  );

  useEffect(() => {
    if (!props.open || Dialog !== null) return;
    let active = true;
    void loadDialog().then((resolved) => {
      if (active) setDialog(() => resolved);
    });
    return () => {
      active = false;
    };
  }, [Dialog, props.open]);

  if (Dialog === null) return null;
  return <Dialog {...props} />;
}
