import type { PromptInput } from "./shared-types.js";

export const PROMPT_HISTORY_ENTRY_LIMIT = 50;
export const PROMPT_HISTORY_PAGE_DEFAULT_LIMIT = 100;
export const PROMPT_HISTORY_PAGE_MAX_LIMIT = 1000;

interface PromptHistoryComparableEntry {
  input: readonly PromptInput[];
}

interface TakeVisiblePromptHistoryEntriesArgs<
  TEntry extends PromptHistoryComparableEntry,
> {
  entries: readonly TEntry[];
  limit: number;
}

export function arePromptHistoryInputsEqual(
  left: readonly PromptInput[],
  right: readonly PromptInput[],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function takeVisiblePromptHistoryEntries<
  TEntry extends PromptHistoryComparableEntry,
>({ entries, limit }: TakeVisiblePromptHistoryEntriesArgs<TEntry>): TEntry[] {
  if (limit <= 0 || entries.length === 0) {
    return [];
  }

  const visibleEntries: TEntry[] = [];
  for (const entry of entries) {
    const lastVisibleEntry = visibleEntries[visibleEntries.length - 1];
    if (
      lastVisibleEntry &&
      arePromptHistoryInputsEqual(lastVisibleEntry.input, entry.input)
    ) {
      continue;
    }

    visibleEntries.push(entry);
    if (visibleEntries.length >= limit) {
      break;
    }
  }

  return visibleEntries;
}
