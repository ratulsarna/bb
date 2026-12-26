import { atomWithStorage } from "jotai/utils";
import { createLocalStorageSyncStorage } from "@/lib/browser-storage";

const MAX_COLLAPSED_THREAD_IDS = 10_000;

function parseCollapsedThreadIds(input: unknown): string[] | null {
  if (!Array.isArray(input) || input.length > MAX_COLLAPSED_THREAD_IDS) {
    return null;
  }
  const result: string[] = [];
  for (const item of input) {
    if (typeof item !== "string" || item.length === 0) return null;
    result.push(item);
  }
  return result;
}

export const mobileRecentsCollapsedThreadIdsAtom = atomWithStorage<string[]>(
  "bb.mobileRecents.collapsedThreads",
  [],
  createLocalStorageSyncStorage<string[]>({
    parse: (storedValue, initialValue) => {
      if (storedValue === null) return initialValue;
      try {
        return parseCollapsedThreadIds(JSON.parse(storedValue)) ?? initialValue;
      } catch {
        return initialValue;
      }
    },
    serialize: JSON.stringify,
  }),
  { getOnInit: true },
);
