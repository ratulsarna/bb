import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  definePluginApp,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { BootThreadList } from "./app/BootThreadList.js";
import { PreferencesSync } from "./app/preferences/PreferencesSync.js";
import { moveThreadAction } from "./app/rows/moveThreadAction.js";
import { SidebarScrollAreaProvider } from "./app/ui/sidebar-core.js";

type FullThreadListComponent = ComponentType<
  Pick<
    PluginThreadListProps,
    "activeThreadId" | "isCompactViewport" | "onNavigate"
  >
>;

let loadedFullThreadList: FullThreadListComponent | null = null;
let loadFullThreadListPromise: Promise<FullThreadListComponent> | null = null;

function loadFullThreadList(): Promise<FullThreadListComponent> {
  if (loadedFullThreadList !== null) {
    return Promise.resolve(loadedFullThreadList);
  }
  loadFullThreadListPromise ??= import("./app/FullThreadList.js")
    .then((mod) => {
      loadedFullThreadList = mod.default;
      return mod.default;
    })
    .catch((error: unknown) => {
      loadFullThreadListPromise = null;
      throw error;
    });
  return loadFullThreadListPromise;
}

export async function preloadThreadList(): Promise<void> {
  await loadFullThreadList();
}

export function resetThreadListForTest(): void {
  loadedFullThreadList = null;
  loadFullThreadListPromise = null;
}

function ThreadList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
  experimental_scrollElement,
}: PluginThreadListProps) {
  const [FullList, setFullList] = useState<FullThreadListComponent | null>(
    () => loadedFullThreadList,
  );
  const upgradeRequestedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestFullUpgrade = useCallback(() => {
    if (loadedFullThreadList !== null) {
      setFullList(() => loadedFullThreadList);
      return;
    }
    if (upgradeRequestedRef.current) return;
    upgradeRequestedRef.current = true;
    void loadFullThreadList()
      .then((resolved) => {
        if (mountedRef.current) {
          setFullList(() => resolved);
        }
      })
      .catch(() => {
        upgradeRequestedRef.current = false;
      });
  }, []);

  return (
    <SidebarScrollAreaProvider scrollElement={experimental_scrollElement}>
      <PreferencesSync />
      {FullList !== null ? (
        <FullList
          activeThreadId={activeThreadId}
          isCompactViewport={isCompactViewport}
          onNavigate={onNavigate}
        />
      ) : (
        <div
          className="contents"
          onPointerEnter={requestFullUpgrade}
          onPointerDownCapture={requestFullUpgrade}
          onFocusCapture={requestFullUpgrade}
          onKeyDownCapture={requestFullUpgrade}
          onTouchStartCapture={requestFullUpgrade}
          onContextMenuCapture={requestFullUpgrade}
        >
          <BootThreadList
            activeThreadId={activeThreadId}
            onNavigate={onNavigate}
            onDataReadyForUpgrade={requestFullUpgrade}
          />
        </div>
      )}
    </SidebarScrollAreaProvider>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "thread-list",
    title: "Thread list",
    description:
      "Pinned threads, custom sections, projects, machines, and nested threads.",
    component: ThreadList,
  });
  app.slots.experimental_threadAction(moveThreadAction);
});
