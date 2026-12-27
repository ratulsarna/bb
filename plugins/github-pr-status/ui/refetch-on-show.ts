import { useEffect, useRef } from "react";

export const DEFAULT_REFRESH_ON_SHOW_COOLDOWN_MS = 20_000;

const shownCounts = new Map<string, number>();
const lastRefreshAtByKey = new Map<string, number>();

export function shouldRunRefreshOnShow(
  key: string,
  cooldownMs: number,
  now = Date.now(),
): boolean {
  if (cooldownMs <= 0) {
    lastRefreshAtByKey.set(key, now);
    return true;
  }
  const previous = lastRefreshAtByKey.get(key);
  if (previous !== undefined && now - previous < cooldownMs) {
    return false;
  }
  lastRefreshAtByKey.set(key, now);
  return true;
}

export function clearRefreshOnShowCooldown(key: string): void {
  lastRefreshAtByKey.delete(key);
}

export function resetRefreshOnShowCooldownsForTest(): void {
  lastRefreshAtByKey.clear();
}

export function useRefetchOnShowAndFocus({
  shown,
  loaded,
  refetch,
  refreshOnShow,
  refreshCooldownMs = 0,
}: {
  shown: string | null;
  loaded: boolean;
  refetch: () => Promise<void>;
  refreshOnShow?: () => void;
  refreshCooldownMs?: number;
}): void {
  const latest = useRef({ loaded, refetch, refreshOnShow, refreshCooldownMs });
  useEffect(() => {
    latest.current = { loaded, refetch, refreshOnShow, refreshCooldownMs };
  });
  useEffect(() => {
    if (shown === null) return;
    const shownBefore = shownCounts.get(shown) ?? 0;
    shownCounts.set(shown, shownBefore + 1);
    if (shownBefore === 0) {
      const current = latest.current;
      if (current.refreshOnShow) {
        if (
          current.refreshCooldownMs <= 0 ||
          shouldRunRefreshOnShow(shown, current.refreshCooldownMs)
        ) {
          current.refreshOnShow();
        }
      } else if (current.loaded) {
        void current.refetch();
      }
    }
    const refetchIfVisible = () => {
      if (document.visibilityState === "hidden") return;
      void latest.current.refetch();
    };
    document.addEventListener("visibilitychange", refetchIfVisible);
    window.addEventListener("pageshow", refetchIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", refetchIfVisible);
      window.removeEventListener("pageshow", refetchIfVisible);
      queueMicrotask(() => {
        const count = (shownCounts.get(shown) ?? 1) - 1;
        if (count > 0) shownCounts.set(shown, count);
        else shownCounts.delete(shown);
      });
    };
  }, [shown]);
}
