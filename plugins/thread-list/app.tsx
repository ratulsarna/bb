import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  definePluginApp,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { BootThreadList } from "./app/BootThreadList.js";
import { PreferencesSync } from "./app/preferences/PreferencesSync.js";
import { moveThreadAction } from "./app/rows/moveThreadAction.js";
import { SidebarScrollAreaProvider } from "./app/ui/sidebar-core.js";

const IDLE_UPGRADE_TIMEOUT_MS = 1_500;

type FullThreadListComponent = ComponentType<
  Pick<
    PluginThreadListProps,
    "activeThreadId" | "isCompactViewport" | "onNavigate"
  >
>;

interface BootHandoffSnapshot {
  focusedThreadId: string | null;
  focusedToggleThreadId: string | null;
  scrollTop: number;
}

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

function captureBootHandoff(
  container: HTMLElement | null,
  scrollElement: HTMLElement,
): BootHandoffSnapshot {
  const active =
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement &&
    container !== null &&
    container.contains(document.activeElement)
      ? document.activeElement
      : null;
  const focusedToggleThreadId =
    active?.closest<HTMLElement>("[data-sidebar-boot-toggle]")?.dataset
      .sidebarBootToggle ?? null;
  const focusedThreadId =
    focusedToggleThreadId !== null
      ? null
      : (active?.closest<HTMLElement>("[data-sidebar-thread-id]")?.dataset
          .sidebarThreadId ?? null);
  return {
    focusedThreadId,
    focusedToggleThreadId,
    scrollTop: scrollElement.scrollTop,
  };
}

function findThreadLink(
  container: HTMLElement,
  threadId: string,
): HTMLElement | null {
  for (const element of container.querySelectorAll<HTMLElement>(
    "[data-sidebar-thread-id]",
  )) {
    if (element.dataset.sidebarThreadId === threadId) {
      return element;
    }
  }
  return null;
}

function restoreBootHandoff(
  container: HTMLElement | null,
  scrollElement: HTMLElement,
  snapshot: BootHandoffSnapshot,
): void {
  if (scrollElement.scrollTop !== snapshot.scrollTop) {
    scrollElement.scrollTop = snapshot.scrollTop;
  }
  if (container === null) return;
  if (snapshot.focusedToggleThreadId !== null) {
    const link = findThreadLink(container, snapshot.focusedToggleThreadId);
    const toggle = link
      ?.closest("[data-sidebar-rename-row]")
      ?.querySelector<HTMLElement>("button[aria-expanded]");
    (toggle ?? link)?.focus({ preventScroll: true });
    return;
  }
  if (snapshot.focusedThreadId !== null) {
    findThreadLink(container, snapshot.focusedThreadId)?.focus({
      preventScroll: true,
    });
  }
}

function moveBootKeyboardFocus(
  container: HTMLElement | null,
  direction: 1 | -1,
): void {
  if (container === null || typeof document === "undefined") return;
  const links = Array.from(
    container.querySelectorAll<HTMLElement>("a[data-sidebar-thread-id]"),
  );
  if (links.length === 0) return;
  const activeLink =
    document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>("a[data-sidebar-thread-id]")
      : null;
  const currentIndex = activeLink === null ? -1 : links.indexOf(activeLink);
  const nextIndex =
    currentIndex === -1
      ? direction === 1
        ? 0
        : links.length - 1
      : Math.max(0, Math.min(links.length - 1, currentIndex + direction));
  links[nextIndex]?.focus({ preventScroll: true });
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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handoffRef = useRef<BootHandoffSnapshot | null>(null);
  const upgradeRequestedRef = useRef(false);
  const idleCancelRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);

  const cancelIdleUpgrade = useCallback(() => {
    idleCancelRef.current?.();
    idleCancelRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelIdleUpgrade();
    };
  }, [cancelIdleUpgrade]);

  const requestFullUpgrade = useCallback(() => {
    cancelIdleUpgrade();
    if (loadedFullThreadList !== null) {
      handoffRef.current = captureBootHandoff(
        containerRef.current,
        experimental_scrollElement,
      );
      setFullList(() => loadedFullThreadList);
      return;
    }
    if (upgradeRequestedRef.current) return;
    upgradeRequestedRef.current = true;
    void loadFullThreadList()
      .then((resolved) => {
        if (!mountedRef.current) return;
        handoffRef.current = captureBootHandoff(
          containerRef.current,
          experimental_scrollElement,
        );
        setFullList(() => resolved);
      })
      .catch(() => {
        upgradeRequestedRef.current = false;
      });
  }, [cancelIdleUpgrade, experimental_scrollElement]);

  const scheduleIdleUpgrade = useCallback(() => {
    if (loadedFullThreadList !== null || upgradeRequestedRef.current) return;
    if (idleCancelRef.current !== null) return;
    if (
      typeof window !== "undefined" &&
      typeof window.requestIdleCallback === "function"
    ) {
      let idleId: number | null = null;
      const scheduleIdle = () => {
        idleId = window.requestIdleCallback(
          () => {
            idleCancelRef.current = null;
            requestFullUpgrade();
          },
          { timeout: IDLE_UPGRADE_TIMEOUT_MS },
        );
      };
      const frameId =
        typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(scheduleIdle)
          : null;
      if (frameId === null) {
        scheduleIdle();
      }
      idleCancelRef.current = () => {
        if (
          frameId !== null &&
          typeof window.cancelAnimationFrame === "function"
        ) {
          window.cancelAnimationFrame(frameId);
        }
        if (
          idleId !== null &&
          typeof window.cancelIdleCallback === "function"
        ) {
          window.cancelIdleCallback(idleId);
        }
      };
      return;
    }
    requestFullUpgrade();
  }, [requestFullUpgrade]);

  const handleBootKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        moveBootKeyboardFocus(
          containerRef.current,
          event.key === "ArrowDown" ? 1 : -1,
        );
      }
      requestFullUpgrade();
    },
    [requestFullUpgrade],
  );

  useLayoutEffect(() => {
    if (FullList === null) return;
    const snapshot = handoffRef.current;
    if (snapshot === null) return;
    handoffRef.current = null;
    restoreBootHandoff(
      containerRef.current,
      experimental_scrollElement,
      snapshot,
    );
  }, [FullList, experimental_scrollElement]);

  return (
    <SidebarScrollAreaProvider scrollElement={experimental_scrollElement}>
      <PreferencesSync />
      <div
        ref={containerRef}
        className="min-w-0"
        onPointerEnter={FullList === null ? requestFullUpgrade : undefined}
        onPointerDownCapture={
          FullList === null ? requestFullUpgrade : undefined
        }
        onFocusCapture={FullList === null ? requestFullUpgrade : undefined}
        onKeyDownCapture={
          FullList === null ? handleBootKeyDownCapture : undefined
        }
        onTouchStartCapture={FullList === null ? requestFullUpgrade : undefined}
        onContextMenuCapture={
          FullList === null ? requestFullUpgrade : undefined
        }
      >
        {FullList !== null ? (
          <FullList
            activeThreadId={activeThreadId}
            isCompactViewport={isCompactViewport}
            onNavigate={onNavigate}
          />
        ) : (
          <BootThreadList
            activeThreadId={activeThreadId}
            onNavigate={onNavigate}
            onDataReadyForUpgrade={scheduleIdleUpgrade}
            onRequestImmediateUpgrade={requestFullUpgrade}
          />
        )}
      </div>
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
