import { useEffect } from "react";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";

type AppShellElement = HTMLDivElement;

export const SHELL_SAFE_AREA_BOTTOM_PROPERTY = "--bb-safe-area-bottom";

export const KEYBOARD_OPEN_MIN_SHRINK_PX = 80;

function getVisualViewportPageTop(visualViewport: VisualViewport) {
  return Math.round(window.scrollY + visualViewport.offsetTop);
}

export function isKeyboardFocusTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement)
  );
}

function attachMobileVisualViewportHeight(
  shell: AppShellElement,
  restoreImmediatelyOnKeyboardDismissal: boolean,
): (() => void) | undefined {
  const visualViewport = window.visualViewport;
  if (!visualViewport) return undefined;
  const viewportStyleRoot = shell.ownerDocument.body;

  let animationFrame: number | null = null;
  let appliedOverride: { top: number; height: number } | null = null;
  let shellContainingBlockHeight = 0;
  let shellContainingBlockHeightStale = true;
  let viewportHeightBeforeKeyboard: number | null = null;
  let appliedKeyboardInset = false;
  const setKeyboardInset = (open: boolean) => {
    if (open === appliedKeyboardInset) return;
    appliedKeyboardInset = open;
    if (open) {
      viewportStyleRoot.style.setProperty(
        SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        "0px",
      );
    } else {
      viewportStyleRoot.style.removeProperty(SHELL_SAFE_AREA_BOTTOM_PROPERTY);
    }
  };
  const updateKeyboardInset = () => {
    if (
      viewportHeightBeforeKeyboard === null ||
      !isKeyboardFocusTarget(document.activeElement)
    ) {
      setKeyboardInset(false);
      return;
    }
    setKeyboardInset(
      viewportHeightBeforeKeyboard - visualViewport.height >=
        KEYBOARD_OPEN_MIN_SHRINK_PX,
    );
  };
  const clearViewportOverride = () => {
    if (appliedOverride === null) return;
    appliedOverride = null;
    shell.style.removeProperty("top");
    shell.style.removeProperty("height");
    viewportStyleRoot.style.removeProperty("--bb-shell-height");
  };
  const updateHeight = () => {
    animationFrame = null;
    updateKeyboardInset();
    if (visualViewport.scale !== 1) {
      clearViewportOverride();
      return;
    }

    const visualViewportHeight = Math.round(visualViewport.height);
    if (shellContainingBlockHeightStale) {
      shellContainingBlockHeight = document.body.clientHeight;
      shellContainingBlockHeightStale = false;
    }
    const hasVisualViewportPan =
      visualViewport.offsetTop > 1 || window.scrollY > 0;
    if (
      Math.abs(shellContainingBlockHeight - visualViewportHeight) <= 1 &&
      !hasVisualViewportPan
    ) {
      clearViewportOverride();
      return;
    }

    if (hasVisualViewportPan) {
      window.scrollTo(0, 0);
    }
    const shellTop = getVisualViewportPageTop(visualViewport);
    if (
      appliedOverride !== null &&
      appliedOverride.top === shellTop &&
      appliedOverride.height === visualViewportHeight
    ) {
      return;
    }
    appliedOverride = { top: shellTop, height: visualViewportHeight };
    shell.style.top = `${shellTop}px`;
    shell.style.height = `${visualViewportHeight}px`;
    viewportStyleRoot.style.setProperty(
      "--bb-shell-height",
      `${visualViewportHeight}px`,
    );
  };
  const scheduleUpdate = () => {
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
    }
    animationFrame = window.requestAnimationFrame(updateHeight);
  };
  const scheduleContainingBlockUpdate = () => {
    shellContainingBlockHeightStale = true;
    scheduleUpdate();
  };
  const handleVisualViewportScroll = () => {
    if (
      appliedOverride === null &&
      !isKeyboardFocusTarget(document.activeElement)
    ) {
      return;
    }
    scheduleUpdate();
  };

  const handleFocusOut = (event: FocusEvent) => {
    if (!isKeyboardFocusTarget(event.target)) return;
    if (isKeyboardFocusTarget(event.relatedTarget)) return;
    viewportHeightBeforeKeyboard = null;
    setKeyboardInset(false);
    if (!restoreImmediatelyOnKeyboardDismissal) return;
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = null;
    }
    clearViewportOverride();
  };
  const handleFocusIn = (event: FocusEvent) => {
    if (!isKeyboardFocusTarget(event.target)) return;
    viewportHeightBeforeKeyboard ??= visualViewport.height;
    scheduleContainingBlockUpdate();
  };

  let unobserveInitialContainingBlock: (() => void) | null = null;
  const stopInitialContainingBlockObserver = () => {
    unobserveInitialContainingBlock?.();
    unobserveInitialContainingBlock = null;
  };
  const initialVisualViewportHeight = Math.round(visualViewport.height);
  const needsImmediateSync =
    visualViewport.scale !== 1 ||
    visualViewport.offsetTop > 1 ||
    window.scrollY > 0 ||
    Math.abs(window.innerHeight - initialVisualViewportHeight) > 1;
  if (needsImmediateSync || typeof ResizeObserver === "undefined") {
    updateHeight();
  } else {
    unobserveInitialContainingBlock = observeSharedResize(viewportStyleRoot, {
      read: (entry) =>
        entry === undefined
          ? document.body.clientHeight
          : Math.round(entry.contentRect.height),
      write: (height) => {
        stopInitialContainingBlockObserver();
        shellContainingBlockHeight = height;
        shellContainingBlockHeightStale = false;
        if (
          Math.abs(height - Math.round(visualViewport.height)) > 1 ||
          visualViewport.offsetTop > 1 ||
          window.scrollY > 0
        ) {
          updateHeight();
        }
      },
    });
  }
  visualViewport.addEventListener("resize", scheduleUpdate);
  visualViewport.addEventListener("scroll", handleVisualViewportScroll);
  window.addEventListener("resize", scheduleContainingBlockUpdate);
  window.addEventListener("orientationchange", scheduleContainingBlockUpdate);
  document.addEventListener("focusout", handleFocusOut);
  document.addEventListener("focusin", handleFocusIn);

  return () => {
    stopInitialContainingBlockObserver();
    visualViewport.removeEventListener("resize", scheduleUpdate);
    visualViewport.removeEventListener("scroll", handleVisualViewportScroll);
    window.removeEventListener("resize", scheduleContainingBlockUpdate);
    window.removeEventListener(
      "orientationchange",
      scheduleContainingBlockUpdate,
    );
    document.removeEventListener("focusout", handleFocusOut);
    document.removeEventListener("focusin", handleFocusIn);
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
    }
    setKeyboardInset(false);
    clearViewportOverride();
  };
}

export function useMobileVisualViewportHeight(
  shell: AppShellElement | null,
  restoreImmediatelyOnKeyboardDismissal: boolean,
) {
  useEffect(() => {
    if (!shell) return;
    return attachMobileVisualViewportHeight(
      shell,
      restoreImmediatelyOnKeyboardDismissal,
    );
  }, [restoreImmediatelyOnKeyboardDismissal, shell]);
}
