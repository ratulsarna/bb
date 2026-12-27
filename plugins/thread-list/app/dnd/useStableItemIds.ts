import { useMemo, useState } from "react";

export function hasSameItemIds(
  left: readonly string[] | undefined,
  right: readonly string[],
): boolean {
  if (left === undefined || left.length !== right.length) return false;
  return left.every((itemId, index) => itemId === right[index]);
}

function hasSameItemIdSet(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length) return false;
  const members = new Set(left);
  return right.every((itemId) => members.has(itemId));
}

export function canKeepSortableItemIds(
  previous: readonly string[] | undefined,
  next: readonly string[],
  dragging: boolean,
): boolean {
  if (previous === undefined) return false;
  return dragging
    ? hasSameItemIds(previous, next)
    : hasSameItemIdSet(previous, next);
}

function createSortableItemIdsResolver<ItemIds extends readonly string[]>(
  initial: ItemIds,
) {
  let kept = initial;
  return (itemIds: ItemIds, dragging: boolean): ItemIds => {
    if (kept === itemIds || canKeepSortableItemIds(kept, itemIds, dragging)) {
      return kept;
    }
    kept = itemIds;
    return itemIds;
  };
}

export function useSortableItemIds<ItemIds extends readonly string[]>(
  itemIds: ItemIds,
  dragging: boolean,
): ItemIds {
  const [resolve] = useState(() => createSortableItemIdsResolver(itemIds));
  return useMemo(
    () => resolve(itemIds, dragging),
    [dragging, itemIds, resolve],
  );
}
