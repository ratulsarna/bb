import { startTransition, useLayoutEffect } from "react";
import { useAtomValue, useStore } from "jotai";
import {
  experimental_usePluginId,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { threadListRpcContract } from "../../server.js";
import { PREFERENCES_CHANGED_CHANNEL } from "../../shared/preferences.js";
import {
  applyRemotePreferenceSignal,
  attachPreferencesStore,
  hydratePreferences,
  hydratePreferencesFromMirror,
  preferencesReadyAtom,
} from "./preferences-sync.js";

export function usePreferencesReady(): boolean {
  return useAtomValue(preferencesReadyAtom());
}

function isSecondarySidebarRoute(): boolean {
  if (typeof window === "undefined") return false;
  const pathname = window.location.pathname;
  return (
    pathname === "/plugins" ||
    pathname.startsWith("/plugins/") ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/")
  );
}

let syncOwnerCount = 0;

export function usePreferencesSync(): void {
  const rpc = useRpc<typeof threadListRpcContract>();
  const store = useStore();
  const pluginId = experimental_usePluginId();
  useLayoutEffect(() => {
    attachPreferencesStore(store, pluginId);
    syncOwnerCount += 1;
    let deferredFrame: number | null = null;
    if (syncOwnerCount === 1) {
      if (
        isSecondarySidebarRoute() &&
        typeof window.requestAnimationFrame === "function"
      ) {
        deferredFrame = window.requestAnimationFrame(() => {
          deferredFrame = null;
          startTransition(() => {
            hydratePreferencesFromMirror();
          });
        });
      } else {
        hydratePreferencesFromMirror();
      }
      void hydratePreferences(rpc).catch((error: unknown) => {
        store.set(preferencesReadyAtom(), true);
        console.warn(
          `${pluginId}: loading preferences failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }
    return () => {
      if (deferredFrame !== null) {
        window.cancelAnimationFrame(deferredFrame);
      }
      syncOwnerCount -= 1;
    };
  }, [pluginId, rpc, store]);
  useRealtime(PREFERENCES_CHANGED_CHANNEL, applyRemotePreferenceSignal);
}

export function PreferencesSync() {
  usePreferencesSync();
  return null;
}
