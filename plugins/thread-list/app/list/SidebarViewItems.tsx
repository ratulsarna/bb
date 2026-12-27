import { useEffect, useState, type ComponentType } from "react";
import type { SidebarHeaderMenuContentsProps } from "./SidebarViewItemsImpl.js";

type MenuContentsComponent = ComponentType<SidebarHeaderMenuContentsProps>;

let loadedMenuContents: MenuContentsComponent | null = null;
let loadMenuContentsPromise: Promise<MenuContentsComponent> | null = null;

function loadMenuContents(): Promise<MenuContentsComponent> {
  if (loadedMenuContents !== null) return Promise.resolve(loadedMenuContents);
  loadMenuContentsPromise ??= import("./SidebarViewItemsImpl.js")
    .then((mod) => {
      loadedMenuContents = mod.default;
      return mod.default;
    })
    .catch((error: unknown) => {
      loadMenuContentsPromise = null;
      throw error;
    });
  return loadMenuContentsPromise;
}

export function SidebarHeaderMenuContents(
  props: SidebarHeaderMenuContentsProps,
) {
  const [Contents, setContents] = useState<MenuContentsComponent | null>(
    () => loadedMenuContents,
  );

  useEffect(() => {
    if (Contents !== null) return;
    let active = true;
    void loadMenuContents().then((resolved) => {
      if (active) setContents(() => resolved);
    });
    return () => {
      active = false;
    };
  }, [Contents]);

  if (Contents === null) return null;
  return <Contents {...props} />;
}
