import { arrayMove } from "@bb/client-core";
import {
  MAX_PANES,
  countPanes,
  computePaneRects,
  findPane,
  listPanes,
  movePane,
  removePane,
  resizeSplit,
  setFocus,
  splitPane,
  type LayoutNode,
  type PaneContent,
  type PaneNode,
  type SplitLayout,
  type SplitPath,
  type SplitSide,
} from "@/lib/split-layout";
import type { SplitDropTarget } from "@/lib/split-drag";
import {
  FIXED_PANEL_TABS_IDLE_EXPIRY_MS,
  createThreadInfoFixedPanelTab,
  migrateLegacyFixedPanelTabId,
  getFixedPanelTabsStateStorageKey,
} from "@/lib/fixed-panel-tabs-state";

const SIDEBAR_SPLIT_LAYOUT_STORAGE_VERSION = 1;
const SIDEBAR_SPLIT_LAYOUT_STORAGE_PREFIX =
  "bb.thread.secondaryPanelSplitLayout";
export const SIDEBAR_FIXED_INFO_TAB_ID = createThreadInfoFixedPanelTab().id;

const SIDEBAR_SPLIT_PLUGIN_ID = "bb-secondary-panel-split";
const NORMALIZED_SPLIT_SIZE_EPSILON = 1e-9;

export interface SidebarSplitStorage {
  readonly length: number;
  getItem(key: string): string | null;
  key(index: number): string | null;
  removeItem(key: string): void;
}

export interface SidebarTabGroup {
  id: string;
  tabIds: string[];
  activeTabId: string;
}

export interface SidebarSplitState {
  version: typeof SIDEBAR_SPLIT_LAYOUT_STORAGE_VERSION;
  groups: Record<string, SidebarTabGroup>;
  layout: SplitLayout;
  maximizedPaneId: string | null;
}

export interface SidebarTabPlacement {
  followingTabId: string | null;
  groupId: string;
  index: number;
  precedingTabId: string | null;
}

interface SidebarSplitIds {
  groupId: string;
  paneId: string;
}

function groupContent(groupId: string): PaneContent {
  return {
    kind: "plugin-panel",
    pluginId: SIDEBAR_SPLIT_PLUGIN_ID,
    panelPath: groupId,
    subPath: "",
  };
}

export function sidebarPaneNode(paneId: string, groupId: string): PaneNode {
  return { type: "pane", paneId, content: groupContent(groupId) };
}

export function sidebarPaneGroupId(pane: PaneNode): string | null {
  return pane.content.kind === "plugin-panel" &&
    pane.content.pluginId === SIDEBAR_SPLIT_PLUGIN_ID
    ? pane.content.panelPath
    : null;
}

export function createSidebarSplitState(
  tabIds: readonly string[],
  activeTabId: string,
  ids: SidebarSplitIds = { groupId: "group-primary", paneId: "pane-primary" },
): SidebarSplitState {
  const normalizedTabs = [...new Set(tabIds)];
  const resolvedActive = normalizedTabs.includes(activeTabId)
    ? activeTabId
    : (normalizedTabs[0] ?? SIDEBAR_FIXED_INFO_TAB_ID);
  return {
    version: SIDEBAR_SPLIT_LAYOUT_STORAGE_VERSION,
    groups: {
      [ids.groupId]: {
        id: ids.groupId,
        tabIds: normalizedTabs,
        activeTabId: resolvedActive,
      },
    },
    layout: {
      root: sidebarPaneNode(ids.paneId, ids.groupId),
      focusedPaneId: ids.paneId,
    },
    maximizedPaneId: null,
  };
}

function areStringArraysEqual(
  first: readonly string[],
  second: readonly string[],
): boolean {
  return (
    first.length === second.length &&
    first.every((value, index) => value === second[index])
  );
}

function areLayoutNodesEqual(first: LayoutNode, second: LayoutNode): boolean {
  if (first.type !== second.type) return false;
  if (first.type === "pane" || second.type === "pane") {
    return (
      first.type === "pane" &&
      second.type === "pane" &&
      first.paneId === second.paneId &&
      sidebarPaneGroupId(first) === sidebarPaneGroupId(second)
    );
  }
  return (
    first.dir === second.dir &&
    first.sizes.length === second.sizes.length &&
    first.sizes.every((size, index) => size === second.sizes[index]) &&
    first.children.length === second.children.length &&
    first.children.every((child, index) => {
      const otherChild = second.children[index];
      return otherChild !== undefined && areLayoutNodesEqual(child, otherChild);
    })
  );
}

function areSidebarSplitStatesEqual(
  first: SidebarSplitState,
  second: SidebarSplitState,
): boolean {
  const firstGroupIds = Object.keys(first.groups);
  const secondGroupIds = Object.keys(second.groups);
  if (
    first.version !== second.version ||
    first.layout.focusedPaneId !== second.layout.focusedPaneId ||
    first.maximizedPaneId !== second.maximizedPaneId ||
    !areStringArraysEqual(firstGroupIds, secondGroupIds) ||
    !areLayoutNodesEqual(first.layout.root, second.layout.root)
  ) {
    return false;
  }
  return firstGroupIds.every((groupId) => {
    const firstGroup = first.groups[groupId];
    const secondGroup = second.groups[groupId];
    return (
      firstGroup !== undefined &&
      secondGroup !== undefined &&
      firstGroup.id === secondGroup.id &&
      firstGroup.activeTabId === secondGroup.activeTabId &&
      areStringArraysEqual(firstGroup.tabIds, secondGroup.tabIds)
    );
  });
}

function preserveSidebarSplitStateIdentity(
  current: SidebarSplitState,
  next: SidebarSplitState,
): SidebarSplitState {
  return areSidebarSplitStatesEqual(current, next) ? current : next;
}

export function getSidebarTabPlacement(
  state: SidebarSplitState,
  tabId: string,
): SidebarTabPlacement | null {
  const group = Object.values(state.groups).find((candidate) =>
    candidate.tabIds.includes(tabId),
  );
  if (group === undefined) return null;
  const index = group.tabIds.indexOf(tabId);
  return {
    followingTabId: group.tabIds[index + 1] ?? null,
    groupId: group.id,
    index,
    precedingTabId: group.tabIds[index - 1] ?? null,
  };
}

export function restoreSidebarTabPlacement(
  state: SidebarSplitState,
  tabId: string,
  placement: SidebarTabPlacement,
): SidebarSplitState {
  const currentGroup = Object.values(state.groups).find((group) =>
    group.tabIds.includes(tabId),
  );
  if (currentGroup === undefined) return state;
  const placedGroup = state.groups[placement.groupId];
  const targetGroup =
    placedGroup !== undefined &&
    (placedGroup.id === currentGroup.id || currentGroup.tabIds.length > 1)
      ? placedGroup
      : currentGroup;
  const groups = Object.fromEntries(
    Object.entries(state.groups).map(([groupId, group]) => {
      const tabIds = group.tabIds.filter((candidate) => candidate !== tabId);
      return [
        groupId,
        {
          ...group,
          tabIds,
          activeTabId:
            group.activeTabId === tabId
              ? (tabIds[0] ?? targetGroup.activeTabId)
              : group.activeTabId,
        },
      ];
    }),
  );
  const nextTargetGroup = groups[targetGroup.id];
  if (nextTargetGroup === undefined) return state;
  const followingIndex =
    placement.followingTabId === null
      ? -1
      : nextTargetGroup.tabIds.indexOf(placement.followingTabId);
  const precedingIndex =
    placement.precedingTabId === null
      ? -1
      : nextTargetGroup.tabIds.indexOf(placement.precedingTabId);
  const insertAt =
    followingIndex >= 0
      ? followingIndex
      : precedingIndex >= 0
        ? precedingIndex + 1
        : Math.min(placement.index, nextTargetGroup.tabIds.length);
  const tabIds = [...nextTargetGroup.tabIds];
  tabIds.splice(insertAt, 0, tabId);
  groups[targetGroup.id] = { ...nextTargetGroup, tabIds };
  return { ...state, groups };
}

function insertMissingTabsInAvailableOrder(
  tabIds: readonly string[],
  missingTabIds: readonly string[],
  availableTabIds: readonly string[],
): string[] {
  const next = [...tabIds];
  for (const missingTabId of missingTabIds) {
    const availableIndex = availableTabIds.indexOf(missingTabId);
    const followingTabId = availableTabIds
      .slice(availableIndex + 1)
      .find((tabId) => next.includes(tabId));
    if (followingTabId !== undefined) {
      next.splice(next.indexOf(followingTabId), 0, missingTabId);
      continue;
    }
    const precedingTabId = availableTabIds
      .slice(0, availableIndex)
      .reverse()
      .find((tabId) => next.includes(tabId));
    const insertAt =
      precedingTabId === undefined
        ? next.length
        : next.indexOf(precedingTabId) + 1;
    next.splice(insertAt, 0, missingTabId);
  }
  return next;
}

export function isCanonicalSidebarSplitState(
  state: SidebarSplitState,
  availableTabIds: readonly string[],
  activeTabId: string,
): boolean {
  return areSidebarSplitStatesEqual(
    state,
    createSidebarSplitState(availableTabIds, activeTabId),
  );
}

function findSidebarPaneGroup(
  state: SidebarSplitState,
  paneId: string,
): { groupId: string; group: SidebarTabGroup } | null {
  const pane = findPane(state.layout.root, paneId);
  const groupId = pane === null ? null : sidebarPaneGroupId(pane);
  const group = groupId === null ? undefined : state.groups[groupId];
  return groupId === null || group === undefined ? null : { groupId, group };
}

function maximizedPaneAfterRemoval(
  previousMaximizedPaneId: string | null,
  removedPaneId: string,
  layout: SplitLayout,
): string | null {
  if (countPanes(layout.root) <= 1) return null;
  return previousMaximizedPaneId === removedPaneId
    ? layout.focusedPaneId
    : previousMaximizedPaneId;
}

export function getSidebarGroupForPane(
  state: SidebarSplitState,
  paneId: string,
): SidebarTabGroup | null {
  return findSidebarPaneGroup(state, paneId)?.group ?? null;
}

export function adjacentSidebarTab(
  state: SidebarSplitState,
  direction: -1 | 1,
  fixedTabIds: readonly string[],
  newTabButton?: { focused: boolean },
): { paneId: string; tabId: string | null } | null {
  const rects = computePaneRects(state.layout.root);
  const tabs = listPanes(state.layout.root)
    .filter(
      (pane) =>
        state.maximizedPaneId === null || pane.paneId === state.maximizedPaneId,
    )
    .sort((a, b) => {
      const first = rects.get(a.paneId);
      const second = rects.get(b.paneId);
      if (first === undefined || second === undefined) return 0;
      return first.y - second.y || first.x - second.x;
    })
    .flatMap((pane) => {
      const group = getSidebarGroupForPane(state, pane.paneId);
      if (group === null) return [];
      const tabIds: (string | null)[] = [
        ...fixedTabIds.filter((id) => group.tabIds.includes(id)),
        ...group.tabIds.filter((id) => !fixedTabIds.includes(id)),
      ];
      if (newTabButton !== undefined) tabIds.push(null);
      return tabIds.map((tabId) => ({ paneId: pane.paneId, tabId }));
    });
  if (tabs.length === 0) return null;
  const paneId = state.maximizedPaneId ?? state.layout.focusedPaneId;
  const activeTabId = newTabButton?.focused
    ? null
    : getSidebarGroupForPane(state, paneId)?.activeTabId;
  const index = tabs.findIndex(
    (tab) => tab.paneId === paneId && tab.tabId === activeTabId,
  );
  return tabs[(index + direction + tabs.length) % tabs.length] ?? null;
}

export function selectSidebarTab(
  state: SidebarSplitState,
  paneId: string,
  tabId: string,
): SidebarSplitState {
  const paneGroup = findSidebarPaneGroup(state, paneId);
  if (paneGroup === null || !paneGroup.group.tabIds.includes(tabId)) {
    return state;
  }
  const { groupId, group } = paneGroup;
  const maximizedPaneId = state.maximizedPaneId === null ? null : paneId;
  if (
    group.activeTabId === tabId &&
    state.layout.focusedPaneId === paneId &&
    state.maximizedPaneId === maximizedPaneId
  ) {
    return state;
  }
  return {
    ...state,
    groups: {
      ...state.groups,
      [groupId]: { ...group, activeTabId: tabId },
    },
    layout: setFocus(state.layout, paneId),
    maximizedPaneId,
  };
}

export function focusSidebarPane(
  state: SidebarSplitState,
  paneId: string,
): SidebarSplitState {
  if (findPane(state.layout.root, paneId) === null) return state;
  const maximizedPaneId = state.maximizedPaneId === null ? null : paneId;
  if (
    state.layout.focusedPaneId === paneId &&
    state.maximizedPaneId === maximizedPaneId
  ) {
    return state;
  }
  return {
    ...state,
    layout: setFocus(state.layout, paneId),
    maximizedPaneId,
  };
}

export function replaceSidebarTab(
  state: SidebarSplitState,
  previousTabId: string,
  nextTabId: string,
): SidebarSplitState {
  if (previousTabId === nextTabId) return state;
  const groups = Object.values(state.groups);
  if (groups.some((group) => group.tabIds.includes(nextTabId))) return state;
  const owner = groups.find((group) => group.tabIds.includes(previousTabId));
  if (owner === undefined) return state;
  return {
    ...state,
    groups: {
      ...state.groups,
      [owner.id]: {
        ...owner,
        tabIds: owner.tabIds.map((tabId) =>
          tabId === previousTabId ? nextTabId : tabId,
        ),
        activeTabId:
          owner.activeTabId === previousTabId ? nextTabId : owner.activeTabId,
      },
    },
  };
}

export function reorderSidebarTab(
  state: SidebarSplitState,
  paneId: string,
  activeTabId: string,
  overTabId: string,
): SidebarSplitState {
  const paneGroup = findSidebarPaneGroup(state, paneId);
  if (
    paneGroup === null ||
    !paneGroup.group.tabIds.includes(activeTabId) ||
    !paneGroup.group.tabIds.includes(overTabId) ||
    activeTabId === overTabId
  ) {
    return state;
  }
  const { groupId, group } = paneGroup;
  const from = group.tabIds.indexOf(activeTabId);
  const to = group.tabIds.indexOf(overTabId);
  const tabIds = arrayMove(group.tabIds, from, to);
  return {
    ...state,
    groups: { ...state.groups, [groupId]: { ...group, tabIds } },
  };
}

export function moveSidebarTab(
  state: SidebarSplitState,
  sourcePaneId: string,
  tabId: string,
  target: SplitDropTarget,
  ids: Pick<SidebarSplitIds, "groupId">,
): SidebarSplitState {
  const sourcePaneGroup = findSidebarPaneGroup(state, sourcePaneId);
  const targetPaneGroup = findSidebarPaneGroup(state, target.paneId);
  if (
    sourcePaneGroup === null ||
    targetPaneGroup === null ||
    !sourcePaneGroup.group.tabIds.includes(tabId)
  ) {
    return state;
  }
  const { groupId: sourceGroupId, group: sourceGroup } = sourcePaneGroup;
  const { groupId: targetGroupId, group: targetGroup } = targetPaneGroup;

  if (target.zone === "center") {
    if (sourcePaneId === target.paneId) return state;
    const groups = { ...state.groups };
    groups[targetGroupId] = {
      ...targetGroup,
      tabIds: [...targetGroup.tabIds.filter((id) => id !== tabId), tabId],
      activeTabId: tabId,
    };
    if (sourceGroup.tabIds.length === 1) {
      delete groups[sourceGroupId];
      const layout = removePane(state.layout, sourcePaneId);
      return {
        ...state,
        groups,
        layout: setFocus(layout, target.paneId),
        maximizedPaneId:
          countPanes(layout.root) > 1 && state.maximizedPaneId !== null
            ? target.paneId
            : null,
      };
    }
    const remainingTabs = sourceGroup.tabIds.filter((id) => id !== tabId);
    groups[sourceGroupId] = {
      ...sourceGroup,
      tabIds: remainingTabs,
      activeTabId:
        sourceGroup.activeTabId === tabId
          ? (remainingTabs[0] ?? targetGroup.activeTabId)
          : sourceGroup.activeTabId,
    };
    return {
      ...state,
      groups,
      layout: setFocus(state.layout, target.paneId),
      maximizedPaneId: state.maximizedPaneId === null ? null : target.paneId,
    };
  }

  if (sourceGroup.tabIds.length === 1) {
    const layout = movePane(
      state.layout,
      sourcePaneId,
      target.paneId,
      target.zone,
    );
    return layout === state.layout ? state : { ...state, layout };
  }
  if (countPanes(state.layout.root) >= MAX_PANES) return state;
  if (state.groups[ids.groupId] !== undefined) return state;

  const remainingTabs = sourceGroup.tabIds.filter((id) => id !== tabId);
  const layout = splitPane(
    state.layout,
    target.paneId,
    target.zone,
    groupContent(ids.groupId),
  );
  return {
    ...state,
    groups: {
      ...state.groups,
      [sourceGroupId]: {
        ...sourceGroup,
        tabIds: remainingTabs,
        activeTabId:
          sourceGroup.activeTabId === tabId
            ? (remainingTabs[0] ?? sourceGroup.activeTabId)
            : sourceGroup.activeTabId,
      },
      [ids.groupId]: {
        id: ids.groupId,
        tabIds: [tabId],
        activeTabId: tabId,
      },
    },
    layout,
    maximizedPaneId:
      state.maximizedPaneId === sourcePaneId
        ? layout.focusedPaneId
        : state.maximizedPaneId,
  };
}

function removeEmptySidebarPane(
  state: SidebarSplitState,
  paneId: string,
): SidebarSplitState {
  if (countPanes(state.layout.root) <= 1) return state;
  const closedPaneGroup = findSidebarPaneGroup(state, paneId);
  if (closedPaneGroup === null || closedPaneGroup.group.tabIds.length > 0) {
    return state;
  }

  const groups = { ...state.groups };
  delete groups[closedPaneGroup.groupId];
  const layout = removePane(state.layout, paneId);
  return {
    ...state,
    groups,
    layout,
    maximizedPaneId: maximizedPaneAfterRemoval(
      state.maximizedPaneId,
      paneId,
      layout,
    ),
  };
}

export function removeSidebarSplit(
  state: SidebarSplitState,
  paneId: string,
): SidebarSplitState {
  if (countPanes(state.layout.root) <= 1) return state;
  const removedPaneGroup = findSidebarPaneGroup(state, paneId);
  if (removedPaneGroup === null) return state;
  const { groupId: removedGroupId, group: removedGroup } = removedPaneGroup;

  const removedFocusedPane = state.layout.focusedPaneId === paneId;
  const layout = removePane(state.layout, paneId);
  const survivorPane = findPane(layout.root, layout.focusedPaneId);
  const survivorGroupId =
    survivorPane === null ? null : sidebarPaneGroupId(survivorPane);
  const survivorGroup =
    survivorGroupId === null ? undefined : state.groups[survivorGroupId];
  if (survivorGroupId === null || survivorGroup === undefined) return state;

  const groups = { ...state.groups };
  delete groups[removedGroupId];
  groups[survivorGroupId] = {
    ...survivorGroup,
    tabIds: [
      ...survivorGroup.tabIds,
      ...removedGroup.tabIds.filter(
        (tabId) => !survivorGroup.tabIds.includes(tabId),
      ),
    ],
    activeTabId: removedFocusedPane
      ? removedGroup.activeTabId
      : survivorGroup.activeTabId,
  };
  return {
    ...state,
    groups,
    layout,
    maximizedPaneId: maximizedPaneAfterRemoval(
      state.maximizedPaneId,
      paneId,
      layout,
    ),
  };
}

export function setSidebarPaneMaximized(
  state: SidebarSplitState,
  paneId: string | null,
): SidebarSplitState {
  if (paneId === null) {
    return state.maximizedPaneId === null
      ? state
      : { ...state, maximizedPaneId: null };
  }
  if (
    countPanes(state.layout.root) < 2 ||
    findPane(state.layout.root, paneId) === null
  ) {
    return state;
  }
  if (
    state.maximizedPaneId === paneId &&
    state.layout.focusedPaneId === paneId
  ) {
    return state;
  }
  return {
    ...state,
    layout: setFocus(state.layout, paneId),
    maximizedPaneId: paneId,
  };
}

export function toggleSidebarPaneMaximize(
  state: SidebarSplitState,
  paneId: string,
): SidebarSplitState {
  return setSidebarPaneMaximized(
    state,
    state.maximizedPaneId === paneId ? null : paneId,
  );
}

export function moveSidebarPaneToSide(
  state: SidebarSplitState,
  paneId: string,
  targetPaneId: string,
  side: SplitSide,
): SidebarSplitState {
  const layout = movePane(state.layout, paneId, targetPaneId, side);
  return layout === state.layout ? state : { ...state, layout };
}

export function resizeSidebarSplit(
  state: SidebarSplitState,
  path: SplitPath,
  childIndex: number,
  fraction: number,
): SidebarSplitState {
  const layout = resizeSplit(state.layout, path, childIndex, fraction);
  return layout === state.layout ? state : { ...state, layout };
}

export function reconcileSidebarSplitState(
  state: SidebarSplitState,
  availableTabIds: readonly string[],
  activeTabId: string,
): SidebarSplitState {
  const available = [...new Set(availableTabIds)];
  if (available.length === 0) return state;
  const allowed = new Set(available);
  const seen = new Set<string>();
  let next = state;
  const groups = { ...state.groups };

  for (const pane of listPanes(state.layout.root)) {
    const groupId = sidebarPaneGroupId(pane);
    const group = groupId === null ? undefined : groups[groupId];
    if (groupId === null || group === undefined) {
      return preserveSidebarSplitStateIdentity(
        state,
        createSidebarSplitState(available, activeTabId),
      );
    }
    const tabIds = group.tabIds.filter((id) => {
      if (!allowed.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    groups[groupId] = {
      ...group,
      tabIds,
      activeTabId: tabIds.includes(group.activeTabId)
        ? group.activeTabId
        : (tabIds[0] ?? activeTabId),
    };
  }

  next = { ...state, groups };
  for (const pane of listPanes(next.layout.root)) {
    const groupId = sidebarPaneGroupId(pane);
    const group = groupId === null ? undefined : next.groups[groupId];
    if (group !== undefined && group.tabIds.length === 0) {
      if (countPanes(next.layout.root) === 1) break;
      next = removeEmptySidebarPane(next, pane.paneId);
    }
  }

  const missing = available.filter((id) => !seen.has(id));
  const focusedGroup = getSidebarGroupForPane(next, next.layout.focusedPaneId);
  if (focusedGroup === null)
    return preserveSidebarSplitStateIdentity(
      state,
      createSidebarSplitState(available, activeTabId),
    );
  if (missing.length > 0 || focusedGroup.tabIds.length === 0) {
    next = {
      ...next,
      groups: {
        ...next.groups,
        [focusedGroup.id]: {
          ...focusedGroup,
          tabIds: insertMissingTabsInAvailableOrder(
            focusedGroup.tabIds,
            missing,
            available,
          ),
          activeTabId:
            focusedGroup.tabIds.length === 0
              ? activeTabId
              : focusedGroup.activeTabId,
        },
      },
    };
  }
  for (const pane of listPanes(next.layout.root)) {
    const groupId = sidebarPaneGroupId(pane);
    const group = groupId === null ? undefined : next.groups[groupId];
    if (
      groupId !== null &&
      group !== undefined &&
      !group.tabIds.includes(group.activeTabId)
    ) {
      const fallbackActiveTabId = group.tabIds[0];
      if (fallbackActiveTabId === undefined) {
        return preserveSidebarSplitStateIdentity(
          state,
          createSidebarSplitState(available, activeTabId),
        );
      }
      next = {
        ...next,
        groups: {
          ...next.groups,
          [groupId]: { ...group, activeTabId: fallbackActiveTabId },
        },
      };
    }
  }
  if (
    next.maximizedPaneId !== null &&
    findPane(next.layout.root, next.maximizedPaneId) === null
  ) {
    next = {
      ...next,
      maximizedPaneId:
        countPanes(next.layout.root) > 1 ? next.layout.focusedPaneId : null,
    };
  }
  return preserveSidebarSplitStateIdentity(state, next);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) return false;
  }
  return true;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function parseSidebarPaneContent(value: unknown): PaneContent | null {
  if (!isPlainRecord(value)) return null;
  if (!hasOnlyKeys(value, ["kind", "pluginId", "panelPath", "subPath"])) {
    return null;
  }
  if (
    value.kind !== "plugin-panel" ||
    value.pluginId !== SIDEBAR_SPLIT_PLUGIN_ID ||
    !isNonEmptyString(value.panelPath) ||
    value.subPath !== ""
  ) {
    return null;
  }
  return {
    kind: "plugin-panel",
    pluginId: SIDEBAR_SPLIT_PLUGIN_ID,
    panelPath: value.panelPath,
    subPath: "",
  };
}

function parseSidebarLayoutNode(value: unknown): LayoutNode | null {
  if (!isPlainRecord(value)) return null;
  if (value.type === "pane") {
    if (!hasOnlyKeys(value, ["type", "paneId", "content"])) return null;
    if (!isNonEmptyString(value.paneId)) return null;
    const content = parseSidebarPaneContent(value.content);
    if (content === null) return null;
    return { type: "pane", paneId: value.paneId, content };
  }
  if (value.type === "split") {
    if (!hasOnlyKeys(value, ["type", "dir", "sizes", "children"])) return null;
    if (value.dir !== "row" && value.dir !== "col") return null;
    if (!Array.isArray(value.sizes) || !Array.isArray(value.children)) {
      return null;
    }
    if (
      value.sizes.length < 2 ||
      value.children.length < 2 ||
      value.sizes.length !== value.children.length
    ) {
      return null;
    }
    const sizes: number[] = [];
    for (const size of value.sizes) {
      if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
        return null;
      }
      sizes.push(size);
    }
    const children: LayoutNode[] = [];
    for (const child of value.children) {
      const parsedChild = parseSidebarLayoutNode(child);
      if (parsedChild === null) return null;
      children.push(parsedChild);
    }
    return { type: "split", dir: value.dir, sizes, children };
  }
  return null;
}

function hasNormalizedSplitSizes(node: LayoutNode): boolean {
  if (node.type === "pane") return true;
  const total = node.sizes.reduce((sum, size) => sum + size, 0);
  return (
    Math.abs(total - 1) <= NORMALIZED_SPLIT_SIZE_EPSILON &&
    node.children.every(hasNormalizedSplitSizes)
  );
}

function parseStoredSidebarSplitState(
  value: unknown,
): SidebarSplitState | null {
  if (!isPlainRecord(value)) return null;
  if (!hasOnlyKeys(value, ["version", "groups", "layout", "maximizedPaneId"])) {
    return null;
  }
  if (value.version !== SIDEBAR_SPLIT_LAYOUT_STORAGE_VERSION) return null;
  if (!isPlainRecord(value.groups) || !isPlainRecord(value.layout)) return null;
  if (!hasOnlyKeys(value.layout, ["root", "focusedPaneId"])) return null;
  if (!isNonEmptyString(value.layout.focusedPaneId)) return null;
  const root = parseSidebarLayoutNode(value.layout.root);
  if (root === null) return null;
  const rawMax = value.maximizedPaneId;
  if (rawMax !== undefined && rawMax !== null && !isNonEmptyString(rawMax)) {
    return null;
  }
  const groups: Record<string, SidebarTabGroup> = {};
  for (const [groupKey, rawGroup] of Object.entries(value.groups)) {
    if (!isPlainRecord(rawGroup)) return null;
    if (!hasOnlyKeys(rawGroup, ["id", "tabIds", "activeTabId"])) return null;
    if (
      !isNonEmptyString(rawGroup.id) ||
      !isNonEmptyString(rawGroup.activeTabId) ||
      !Array.isArray(rawGroup.tabIds) ||
      rawGroup.tabIds.length === 0
    ) {
      return null;
    }
    const tabIds: string[] = [];
    for (const tabId of rawGroup.tabIds) {
      if (!isNonEmptyString(tabId)) return null;
      tabIds.push(tabId);
    }
    if (rawGroup.id !== groupKey || !tabIds.includes(rawGroup.activeTabId)) {
      return null;
    }
    groups[groupKey] = {
      id: rawGroup.id,
      tabIds,
      activeTabId: rawGroup.activeTabId,
    };
  }
  const layout: SplitLayout = {
    root,
    focusedPaneId: value.layout.focusedPaneId,
  };
  const panes = listPanes(root);
  const paneIds = panes.map((pane) => pane.paneId);
  const groupIds = panes.map(sidebarPaneGroupId);
  const storedGroupIds = Object.keys(groups);
  if (
    panes.length > MAX_PANES ||
    new Set(paneIds).size !== paneIds.length ||
    !paneIds.includes(layout.focusedPaneId) ||
    !hasNormalizedSplitSizes(root)
  ) {
    return null;
  }
  const referencedGroupIds = groupIds.filter(
    (groupId): groupId is string => groupId !== null,
  );
  if (
    referencedGroupIds.length !== panes.length ||
    new Set(referencedGroupIds).size !== referencedGroupIds.length ||
    referencedGroupIds.length !== storedGroupIds.length ||
    referencedGroupIds.some((groupId) => groups[groupId] === undefined)
  ) {
    return null;
  }
  return {
    version: SIDEBAR_SPLIT_LAYOUT_STORAGE_VERSION,
    groups,
    layout,
    maximizedPaneId:
      typeof rawMax === "string" && findPane(root, rawMax) !== null
        ? rawMax
        : null,
  };
}

export function sidebarSplitStorageKey(panelStateId: string): string {
  return `${SIDEBAR_SPLIT_LAYOUT_STORAGE_PREFIX}.${panelStateId}`;
}

function getFixedPanelTabsLastUsedAt(
  storedValue: string | null,
): number | null {
  if (storedValue === null) return null;
  try {
    const parsed: unknown = JSON.parse(storedValue);
    if (typeof parsed !== "object" || parsed === null) return null;
    const lastUsedAt = Reflect.get(parsed, "lastUsedAt");
    return typeof lastUsedAt === "number" &&
      Number.isInteger(lastUsedAt) &&
      lastUsedAt >= 0
      ? lastUsedAt
      : null;
  } catch {
    return null;
  }
}

export function pruneSidebarSplitStorage({
  storage,
  now,
}: {
  storage: SidebarSplitStorage;
  now: number;
}): void {
  const splitKeys: string[] = [];
  const keyPrefix = `${SIDEBAR_SPLIT_LAYOUT_STORAGE_PREFIX}.`;
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(keyPrefix)) splitKeys.push(key);
  }

  for (const splitKey of splitKeys) {
    const panelStateId = splitKey.slice(keyPrefix.length);
    const fixedPanelTabsKey = getFixedPanelTabsStateStorageKey({
      threadId: panelStateId,
    });
    const lastUsedAt = getFixedPanelTabsLastUsedAt(
      storage.getItem(fixedPanelTabsKey),
    );
    if (
      panelStateId.length === 0 ||
      lastUsedAt === null ||
      now - lastUsedAt > FIXED_PANEL_TABS_IDLE_EXPIRY_MS
    ) {
      storage.removeItem(splitKey);
    }
  }
}

export function parseSidebarSplitState(
  storedValue: string | null,
  availableTabIds: readonly string[],
  activeTabId: string,
): SidebarSplitState {
  if (storedValue !== null) {
    try {
      const parsed = parseStoredSidebarSplitState(JSON.parse(storedValue));
      if (parsed !== null) {
        return reconcileSidebarSplitState(
          {
            ...parsed,
            groups: Object.fromEntries(
              Object.entries(parsed.groups).map(([id, group]) => [
                id,
                {
                  ...group,
                  tabIds: group.tabIds.map(migrateLegacyFixedPanelTabId),
                  activeTabId: migrateLegacyFixedPanelTabId(group.activeTabId),
                },
              ]),
            ),
          },
          availableTabIds,
          activeTabId,
        );
      }
    } catch {}
  }
  return createSidebarSplitState(availableTabIds, activeTabId);
}

export function serializeSidebarSplitState(state: SidebarSplitState): string {
  return JSON.stringify(state);
}
