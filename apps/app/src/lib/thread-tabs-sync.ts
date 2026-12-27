import { closeSecondaryPanelTabInState } from "@bb/client-core";
import type { QueryClient } from "@tanstack/react-query";
import type {
  ThreadTab,
  ThreadTabFileOpenerOwner,
  ThreadTabsResponse,
} from "@bb/server-contract/thread-tabs";
import type { TerminalCreateTarget } from "@bb/server-contract/terminal-target";
import { appToast } from "@/components/ui/app-toast";
import {
  getCachedThreadTabs,
  invalidateCachedThreadTabs,
  setCachedThreadTabs,
} from "@/hooks/cache-owners/thread-tabs-cache-owner";
import { BbHttpError, sdk } from "./sdk";
import {
  areFixedPanelTabsEquivalent,
  ensureOpenFixedPanelHasActiveTab,
  migrateLegacyFixedPanelTab,
  type FixedPanelTab,
  type FixedPanelTabsState,
} from "./fixed-panel-tabs-state";

interface ThreadTabsSyncArgs {
  queryClient: QueryClient;
  threadId: string;
}

interface PersistThreadTabsArgs extends ThreadTabsSyncArgs {
  previousTabs: readonly FixedPanelTab[];
  tabs: readonly FixedPanelTab[];
}

interface MigrateLocalThreadTabsArgs extends ThreadTabsSyncArgs {
  tabs: readonly FixedPanelTab[];
}

const THREAD_TAB_ID_MAX_LENGTH = 4_194_304;
const THREAD_TAB_PATH_MAX_LENGTH = 32_768;
const THREAD_TAB_TITLE_MAX_LENGTH = 1_024;
const THREAD_TAB_URL_MAX_LENGTH = 4_096;
const THREAD_TAB_PARAMS_MAX_LENGTH = 1_048_576;
const THREAD_TAB_SOURCE_MESSAGE_MAX_LENGTH = 2_097_152;
const THREAD_TAB_LIST_MAX_LENGTH = 200;
const THREAD_TABS_JSON_MAX_LENGTH = 8_388_608;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  if (keys.length !== expected.length) {
    return false;
  }
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) {
      return false;
    }
  }
  return true;
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      return false;
    }
  }
  return true;
}

function isBoundedString(
  value: unknown,
  minLength: number,
  maxLength?: number,
): value is string {
  return (
    typeof value === "string" &&
    value.length >= minLength &&
    (maxLength === undefined || value.length <= maxLength)
  );
}

function isNullableNonEmptyString(
  value: unknown,
  maxLength?: number,
): value is string | null {
  return value === null || isBoundedString(value, 1, maxLength);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseLineRange(
  value: unknown,
): { startLineNumber: number; endLineNumber: number } | null | undefined {
  if (value === null) {
    return null;
  }
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, ["endLineNumber", "startLineNumber"]) ||
    !isPositiveSafeInteger(value.startLineNumber) ||
    !isPositiveSafeInteger(value.endLineNumber) ||
    value.startLineNumber > value.endLineNumber
  ) {
    return undefined;
  }
  return {
    endLineNumber: value.endLineNumber,
    startLineNumber: value.startLineNumber,
  };
}

function parseEnvironmentFileSource(
  value: unknown,
):
  | { kind: "working-tree" }
  | { kind: "head" }
  | { kind: "merge-base"; ref: string }
  | null {
  if (!isPlainObject(value)) {
    return null;
  }
  if (value.kind === "working-tree" && hasExactKeys(value, ["kind"])) {
    return { kind: "working-tree" };
  }
  if (value.kind === "head" && hasExactKeys(value, ["kind"])) {
    return { kind: "head" };
  }
  if (
    value.kind === "merge-base" &&
    hasExactKeys(value, ["kind", "ref"]) &&
    isBoundedString(value.ref, 1, THREAD_TAB_PATH_MAX_LENGTH)
  ) {
    return { kind: "merge-base", ref: value.ref };
  }
  return null;
}

const HOST_FILE_OPENER_KEYS = new Set([
  "environmentId",
  "hostId",
  "kind",
  "tab",
  "threadId",
]);

function parseFileOpenerOwner(value: unknown): ThreadTabFileOpenerOwner | null {
  if (!isPlainObject(value)) {
    return null;
  }
  switch (value.kind) {
    case "workspace-file-preview": {
      if (
        !hasExactKeys(value, [
          "environmentId",
          "kind",
          "projectId",
          "tab",
          "threadId",
        ]) ||
        !isNullableNonEmptyString(value.environmentId) ||
        !isNullableNonEmptyString(value.projectId) ||
        !isNullableNonEmptyString(value.threadId) ||
        !isPlainObject(value.tab) ||
        !hasExactKeys(value.tab, ["lineRange", "path", "source", "statusLabel"])
      ) {
        return null;
      }
      const lineRange = parseLineRange(value.tab.lineRange);
      const source = parseEnvironmentFileSource(value.tab.source);
      if (
        lineRange === undefined ||
        source === null ||
        !isBoundedString(value.tab.path, 1, THREAD_TAB_PATH_MAX_LENGTH) ||
        (value.tab.statusLabel !== null && value.tab.statusLabel !== "deleted")
      ) {
        return null;
      }
      return {
        environmentId: value.environmentId,
        kind: "workspace-file-preview",
        projectId: value.projectId,
        tab: {
          lineRange,
          path: value.tab.path,
          source,
          statusLabel: value.tab.statusLabel,
        },
        threadId: value.threadId,
      };
    }
    case "host-file-preview": {
      if (
        !hasOnlyKeys(value, HOST_FILE_OPENER_KEYS) ||
        !isPlainObject(value.tab) ||
        !hasExactKeys(value.tab, ["lineRange", "path"])
      ) {
        return null;
      }
      const environmentId =
        value.environmentId === undefined ? null : value.environmentId;
      const hostId = value.hostId === undefined ? null : value.hostId;
      const threadId = value.threadId === undefined ? null : value.threadId;
      const lineRange = parseLineRange(value.tab.lineRange);
      if (
        !isNullableNonEmptyString(environmentId) ||
        !isNullableNonEmptyString(hostId) ||
        !isNullableNonEmptyString(threadId) ||
        lineRange === undefined ||
        !isBoundedString(value.tab.path, 1, THREAD_TAB_PATH_MAX_LENGTH) ||
        !(hostId !== null || (environmentId !== null && threadId !== null))
      ) {
        return null;
      }
      return {
        environmentId,
        hostId,
        kind: "host-file-preview",
        tab: {
          lineRange,
          path: value.tab.path,
        },
        threadId,
      };
    }
    case "thread-storage-file-preview": {
      if (
        !hasExactKeys(value, ["environmentId", "kind", "tab", "threadId"]) ||
        !isNullableNonEmptyString(value.environmentId) ||
        !isBoundedString(value.threadId, 1) ||
        !isPlainObject(value.tab) ||
        !hasExactKeys(value.tab, ["lineRange", "path"])
      ) {
        return null;
      }
      const lineRange = parseLineRange(value.tab.lineRange);
      if (
        lineRange === undefined ||
        !isBoundedString(value.tab.path, 1, THREAD_TAB_PATH_MAX_LENGTH)
      ) {
        return null;
      }
      return {
        environmentId: value.environmentId,
        kind: "thread-storage-file-preview",
        tab: {
          lineRange,
          path: value.tab.path,
        },
        threadId: value.threadId,
      };
    }
    default:
      return null;
  }
}

const TERMINAL_THREAD_TARGET_KEYS = new Set([
  "kind",
  "threadId",
  "environmentId",
]);

function parseTerminalCreateTarget(
  value: unknown,
): TerminalCreateTarget | null {
  if (!isPlainObject(value)) {
    return null;
  }
  switch (value.kind) {
    case "thread": {
      if (
        !hasOnlyKeys(value, TERMINAL_THREAD_TARGET_KEYS) ||
        !isBoundedString(value.threadId, 1) ||
        (value.environmentId !== undefined &&
          !isBoundedString(value.environmentId, 1))
      ) {
        return null;
      }
      return {
        kind: "thread",
        threadId: value.threadId,
        ...(value.environmentId !== undefined
          ? { environmentId: value.environmentId }
          : {}),
      };
    }
    case "environment":
      return hasExactKeys(value, ["kind", "environmentId"]) &&
        isBoundedString(value.environmentId, 1)
        ? { kind: "environment", environmentId: value.environmentId }
        : null;
    case "host_path": {
      if (
        !hasExactKeys(value, ["kind", "hostId", "cwd"]) ||
        !isBoundedString(value.hostId, 1)
      ) {
        return null;
      }
      if (value.cwd === null) {
        return { kind: "host_path", hostId: value.hostId, cwd: null };
      }
      if (typeof value.cwd !== "string") {
        return null;
      }
      const trimmed = value.cwd.trim();
      if (trimmed.length === 0) {
        return null;
      }
      return { kind: "host_path", hostId: value.hostId, cwd: trimmed };
    }
    default:
      return null;
  }
}

const PLUGIN_PANEL_TAB_KEYS = new Set([
  "actionId",
  "fileOpenerOwner",
  "id",
  "kind",
  "paramsJson",
  "pluginId",
  "title",
]);
const HOST_FILE_TAB_KEYS = new Set([
  "environmentId",
  "hostId",
  "id",
  "kind",
  "lineRange",
  "path",
  "threadId",
]);
const BROWSER_TAB_KEYS = new Set([
  "environmentId",
  "id",
  "kind",
  "desktopTarget",
  "title",
  "url",
]);
const TERMINAL_TAB_KEYS = new Set(["id", "kind", "target", "terminalId"]);

function parseThreadTab(value: unknown): ThreadTab | null {
  if (
    !isPlainObject(value) ||
    !isBoundedString(value.id, 1, THREAD_TAB_ID_MAX_LENGTH)
  ) {
    return null;
  }
  switch (value.kind) {
    case "thread-info":
      return hasExactKeys(value, ["id", "kind"])
        ? { id: value.id, kind: "thread-info" }
        : null;
    case "git-diff":
      return hasExactKeys(value, ["id", "kind"])
        ? { id: value.id, kind: "git-diff" }
        : null;
    case "new-tab":
      return hasExactKeys(value, ["id", "kind"])
        ? { id: value.id, kind: "new-tab" }
        : null;
    case "plugin-fixed":
      return hasExactKeys(value, ["id", "kind", "pluginId", "tabId"]) &&
        isBoundedString(value.pluginId, 1, THREAD_TAB_PATH_MAX_LENGTH) &&
        isBoundedString(value.tabId, 1, THREAD_TAB_PATH_MAX_LENGTH)
        ? {
            id: value.id,
            kind: "plugin-fixed",
            pluginId: value.pluginId,
            tabId: value.tabId,
          }
        : null;
    case "plugin-panel": {
      if (
        !hasOnlyKeys(value, PLUGIN_PANEL_TAB_KEYS) ||
        !isBoundedString(value.actionId, 1, THREAD_TAB_PATH_MAX_LENGTH) ||
        !isBoundedString(value.pluginId, 1, THREAD_TAB_PATH_MAX_LENGTH) ||
        !isBoundedString(value.title, 1, THREAD_TAB_TITLE_MAX_LENGTH) ||
        !(
          value.paramsJson === null ||
          isBoundedString(value.paramsJson, 0, THREAD_TAB_PARAMS_MAX_LENGTH)
        )
      ) {
        return null;
      }
      let fileOpenerOwner: ThreadTabFileOpenerOwner | undefined;
      if (value.fileOpenerOwner !== undefined) {
        const parsedOwner = parseFileOpenerOwner(value.fileOpenerOwner);
        if (parsedOwner === null) {
          return null;
        }
        fileOpenerOwner = parsedOwner;
      }
      return {
        actionId: value.actionId,
        ...(fileOpenerOwner !== undefined ? { fileOpenerOwner } : {}),
        id: value.id,
        kind: "plugin-panel",
        paramsJson: value.paramsJson,
        pluginId: value.pluginId,
        title: value.title,
      };
    }
    case "workspace-file-preview": {
      if (
        !hasExactKeys(value, [
          "environmentId",
          "id",
          "kind",
          "lineRange",
          "path",
          "projectId",
          "source",
          "statusLabel",
        ]) ||
        !isNullableNonEmptyString(value.environmentId) ||
        !isNullableNonEmptyString(value.projectId) ||
        !isBoundedString(value.path, 1, THREAD_TAB_PATH_MAX_LENGTH) ||
        (value.statusLabel !== null && value.statusLabel !== "deleted")
      ) {
        return null;
      }
      const lineRange = parseLineRange(value.lineRange);
      const source = parseEnvironmentFileSource(value.source);
      if (lineRange === undefined || source === null) {
        return null;
      }
      return {
        environmentId: value.environmentId,
        id: value.id,
        kind: "workspace-file-preview",
        lineRange,
        path: value.path,
        projectId: value.projectId,
        source,
        statusLabel: value.statusLabel,
      };
    }
    case "host-file-preview": {
      if (
        !hasOnlyKeys(value, HOST_FILE_TAB_KEYS) ||
        !Object.hasOwn(value, "environmentId") ||
        !Object.hasOwn(value, "lineRange") ||
        !Object.hasOwn(value, "path") ||
        !Object.hasOwn(value, "threadId") ||
        !isNullableNonEmptyString(value.environmentId) ||
        !isNullableNonEmptyString(value.threadId) ||
        !isBoundedString(value.path, 1, THREAD_TAB_PATH_MAX_LENGTH)
      ) {
        return null;
      }
      const hostId = value.hostId === undefined ? null : value.hostId;
      const lineRange = parseLineRange(value.lineRange);
      if (!isNullableNonEmptyString(hostId) || lineRange === undefined) {
        return null;
      }
      return {
        environmentId: value.environmentId,
        hostId,
        id: value.id,
        kind: "host-file-preview",
        lineRange,
        path: value.path,
        threadId: value.threadId,
      };
    }
    case "thread-storage-file-preview": {
      if (
        !hasExactKeys(value, [
          "environmentId",
          "id",
          "isPinned",
          "kind",
          "lineRange",
          "path",
          "threadId",
        ]) ||
        !isNullableNonEmptyString(value.environmentId) ||
        typeof value.isPinned !== "boolean" ||
        !isNullableNonEmptyString(value.threadId) ||
        !isBoundedString(value.path, 1, THREAD_TAB_PATH_MAX_LENGTH)
      ) {
        return null;
      }
      const lineRange = parseLineRange(value.lineRange);
      if (lineRange === undefined) {
        return null;
      }
      return {
        environmentId: value.environmentId,
        id: value.id,
        isPinned: value.isPinned,
        kind: "thread-storage-file-preview",
        lineRange,
        path: value.path,
        threadId: value.threadId,
      };
    }
    case "attachment-file-preview":
      return hasExactKeys(value, ["id", "kind", "name", "path", "projectId"]) &&
        isBoundedString(value.name, 1, THREAD_TAB_TITLE_MAX_LENGTH) &&
        isBoundedString(value.path, 1, THREAD_TAB_PATH_MAX_LENGTH) &&
        isBoundedString(value.projectId, 1)
        ? {
            id: value.id,
            kind: "attachment-file-preview",
            name: value.name,
            path: value.path,
            projectId: value.projectId,
          }
        : null;
    case "browser": {
      if (
        !hasOnlyKeys(value, BROWSER_TAB_KEYS) ||
        !Object.hasOwn(value, "environmentId") ||
        !Object.hasOwn(value, "title") ||
        !Object.hasOwn(value, "url") ||
        !isNullableNonEmptyString(value.environmentId) ||
        !isNullableNonEmptyString(value.title, THREAD_TAB_TITLE_MAX_LENGTH) ||
        !isBoundedString(value.url, 0, THREAD_TAB_URL_MAX_LENGTH)
      ) {
        return null;
      }
      let desktopTarget:
        | { hostId: string; instanceId: string; generation: string }
        | undefined;
      if (value.desktopTarget !== undefined) {
        if (
          !isPlainObject(value.desktopTarget) ||
          !hasExactKeys(value.desktopTarget, [
            "hostId",
            "instanceId",
            "generation",
          ]) ||
          !isBoundedString(value.desktopTarget.hostId, 1) ||
          !isBoundedString(value.desktopTarget.instanceId, 1) ||
          !isBoundedString(value.desktopTarget.generation, 1)
        ) {
          return null;
        }
        desktopTarget = {
          hostId: value.desktopTarget.hostId,
          instanceId: value.desktopTarget.instanceId,
          generation: value.desktopTarget.generation,
        };
      }
      return {
        environmentId: value.environmentId,
        id: value.id,
        kind: "browser",
        ...(desktopTarget !== undefined ? { desktopTarget } : {}),
        title: value.title,
        url: value.url,
      };
    }
    case "side-chat":
      return hasExactKeys(value, [
        "id",
        "kind",
        "sourceMessageText",
        "sourceSeqEnd",
        "threadId",
        "title",
      ]) &&
        isBoundedString(
          value.sourceMessageText,
          0,
          THREAD_TAB_SOURCE_MESSAGE_MAX_LENGTH,
        ) &&
        (value.sourceSeqEnd === null ||
          isNonNegativeSafeInteger(value.sourceSeqEnd)) &&
        isNullableNonEmptyString(value.threadId) &&
        isBoundedString(value.title, 1, THREAD_TAB_TITLE_MAX_LENGTH)
        ? {
            id: value.id,
            kind: "side-chat",
            sourceMessageText: value.sourceMessageText,
            sourceSeqEnd: value.sourceSeqEnd,
            threadId: value.threadId,
            title: value.title,
          }
        : null;
    case "terminal": {
      if (
        !hasOnlyKeys(value, TERMINAL_TAB_KEYS) ||
        !isBoundedString(value.terminalId, 1, THREAD_TAB_PATH_MAX_LENGTH)
      ) {
        return null;
      }
      let target: TerminalCreateTarget | undefined;
      if (value.target !== undefined) {
        const parsedTarget = parseTerminalCreateTarget(value.target);
        if (parsedTarget === null) {
          return null;
        }
        target = parsedTarget;
      }
      return {
        id: value.id,
        kind: "terminal",
        ...(target !== undefined ? { target } : {}),
        terminalId: value.terminalId,
      };
    }
    default:
      return null;
  }
}

export function parseThreadTabs(value: unknown): ThreadTab[] {
  if (!Array.isArray(value) || value.length > THREAD_TAB_LIST_MAX_LENGTH) {
    throw new Error("Invalid thread tabs");
  }
  const tabs: ThreadTab[] = [];
  const seenIds = new Set<string>();
  for (const item of value) {
    const tab = parseThreadTab(item);
    if (tab === null) {
      throw new Error("Invalid thread tab");
    }
    if (seenIds.has(tab.id)) {
      throw new Error(`Duplicate tab id: ${tab.id}`);
    }
    seenIds.add(tab.id);
    tabs.push(tab);
  }
  if (JSON.stringify(tabs).length > THREAD_TABS_JSON_MAX_LENGTH) {
    throw new Error("Thread tabs payload is too large");
  }
  return tabs;
}

const writeQueues = new WeakMap<QueryClient, Map<string, Promise<void>>>();
const pendingWriteCounts = new WeakMap<QueryClient, Map<string, number>>();
const attemptedLocalMigrations = new WeakMap<QueryClient, Set<string>>();
const MAX_WRITE_ATTEMPTS = 3;

type PersistedThreadFixedPanelTab = Exclude<
  FixedPanelTab,
  { kind: "plugin-page-fixed" | "plugin-detail" }
>;

function isClientOnlyThreadTab(tab: FixedPanelTab): boolean {
  return tab.kind === "plugin-page-fixed" || tab.kind === "plugin-detail";
}

function persistedThreadTabs(
  tabs: readonly (FixedPanelTab | ThreadTab)[],
): readonly PersistedThreadFixedPanelTab[] {
  const seenTabIds = new Set<string>();
  return tabs
    .filter(
      (tab): tab is PersistedThreadFixedPanelTab =>
        tab.kind !== "side-chat" &&
        tab.kind !== "plugin-page-fixed" &&
        tab.kind !== "plugin-detail",
    )
    .map(migrateLegacyFixedPanelTab)
    .filter((tab) => {
      if (seenTabIds.has(tab.id)) return false;
      seenTabIds.add(tab.id);
      return true;
    });
}

export function areThreadTabListsEquivalent(
  left: readonly (FixedPanelTab | ThreadTab)[],
  right: readonly (FixedPanelTab | ThreadTab)[],
): boolean {
  const leftTabs = persistedThreadTabs(left);
  const rightTabs = persistedThreadTabs(right);
  return (
    leftTabs.length === rightTabs.length &&
    leftTabs.every((tab, index) => {
      const other = rightTabs[index];
      return other !== undefined && areFixedPanelTabsEquivalent(tab, other);
    })
  );
}

export function reconcileFixedPanelTabsState(
  current: FixedPanelTabsState,
  serverTabs: readonly ThreadTab[],
): FixedPanelTabsState {
  if (areThreadTabListsEquivalent(current.secondary.tabs, serverTabs)) {
    return current;
  }
  const tabs: FixedPanelTab[] = [...persistedThreadTabs(serverTabs)];
  current.secondary.tabs.forEach((tab, index) => {
    if (isClientOnlyThreadTab(tab) && !tabs.some(({ id }) => id === tab.id)) {
      tabs.splice(Math.min(index, tabs.length), 0, tab);
    }
  });
  const retainedIds = new Set(tabs.map((tab) => tab.id));
  let reconciled = current;
  for (const tab of current.secondary.tabs) {
    if (!retainedIds.has(tab.id)) {
      reconciled = closeSecondaryPanelTabInState(reconciled, tab.id);
    }
  }
  const activeTabId = reconciled.secondary.activeTabId;
  return {
    ...current,
    secondary: {
      ...reconciled.secondary,
      isOpen: current.secondary.isOpen,
      activeTabId,
      tabs,
    },
  };
}

export type FixedPanelTabsHydration =
  | { kind: "migrate-local-tabs" }
  | { kind: "replace"; state: FixedPanelTabsState };

export function resolveFixedPanelTabsHydration({
  current,
  hasPendingWrite,
  localTabs,
  server,
}: {
  current: FixedPanelTabsState;
  hasPendingWrite: boolean;
  localTabs: readonly FixedPanelTab[];
  server: ThreadTabsResponse;
}): FixedPanelTabsHydration | null {
  if (hasPendingWrite) return null;
  if (server.revision === 0 && localTabs.length > 0) {
    return { kind: "migrate-local-tabs" };
  }
  const next = ensureOpenFixedPanelHasActiveTab(
    reconcileFixedPanelTabsState(current, server.tabs),
  );
  return next === current ? null : { kind: "replace", state: next };
}

function getWriteQueue(queryClient: QueryClient): Map<string, Promise<void>> {
  let queue = writeQueues.get(queryClient);
  if (queue === undefined) {
    queue = new Map();
    writeQueues.set(queryClient, queue);
  }
  return queue;
}

function adjustPendingWriteCount(
  queryClient: QueryClient,
  threadId: string,
  adjustment: 1 | -1,
): void {
  let counts = pendingWriteCounts.get(queryClient);
  if (counts === undefined) {
    counts = new Map();
    pendingWriteCounts.set(queryClient, counts);
  }
  const nextCount = (counts.get(threadId) ?? 0) + adjustment;
  if (nextCount <= 0) {
    counts.delete(threadId);
  } else {
    counts.set(threadId, nextCount);
  }
}

export function hasPendingThreadTabsWrite(
  queryClient: QueryClient,
  threadId: string,
): boolean {
  return (pendingWriteCounts.get(queryClient)?.get(threadId) ?? 0) > 0;
}

async function readCurrentThreadTabs({
  queryClient,
  threadId,
}: ThreadTabsSyncArgs): Promise<ThreadTabsResponse> {
  const cached = getCachedThreadTabs(queryClient, threadId);
  if (cached !== undefined) {
    return cached;
  }
  const response = await sdk.threads.tabs.get({ threadId });
  setCachedThreadTabs(queryClient, threadId, response);
  return response;
}

function isThreadTabsConflict(error: unknown): boolean {
  return (
    error instanceof BbHttpError &&
    error.status === 409 &&
    error.code === "thread_tabs_conflict"
  );
}

function withServerDesktopTarget(
  local: PersistedThreadFixedPanelTab,
  server: PersistedThreadFixedPanelTab,
): PersistedThreadFixedPanelTab {
  if (local.kind !== "browser" || server.kind !== "browser") return local;
  if (local.desktopTarget === server.desktopTarget) return local;
  const { desktopTarget: _localTarget, ...rest } = local;
  return server.desktopTarget === undefined
    ? rest
    : { ...rest, desktopTarget: server.desktopTarget };
}

export function mergeThreadTabChanges(
  serverTabs: readonly ThreadTab[],
  previousTabs: readonly FixedPanelTab[],
  nextTabs: readonly FixedPanelTab[],
): readonly PersistedThreadFixedPanelTab[] {
  const previous = persistedThreadTabs(previousTabs);
  const next = persistedThreadTabs(nextTabs);
  const previousById = new Map(previous.map((tab) => [tab.id, tab]));
  const nextById = new Map(next.map((tab) => [tab.id, tab]));
  const merged = persistedThreadTabs(serverTabs)
    .filter((tab) => !previousById.has(tab.id) || nextById.has(tab.id))
    .map((tab) => {
      const before = previousById.get(tab.id);
      const after = nextById.get(tab.id);
      return before !== undefined &&
        after !== undefined &&
        !areFixedPanelTabsEquivalent(before, after)
        ? withServerDesktopTarget(after, tab)
        : tab;
    });
  for (const [index, tab] of next.entries()) {
    if (previousById.has(tab.id)) continue;
    const existingIndex = merged.findIndex((item) => item.id === tab.id);
    const followingIds = new Set(next.slice(index + 1).map((item) => item.id));
    if (
      existingIndex !== -1 &&
      !merged.some((item) => followingIds.has(item.id))
    ) {
      continue;
    }
    const existing =
      existingIndex === -1 ? undefined : merged.splice(existingIndex, 1)[0];
    const insertionIndex = merged.findIndex((item) =>
      followingIds.has(item.id),
    );
    merged.splice(
      insertionIndex === -1 ? merged.length : insertionIndex,
      0,
      existing ?? tab,
    );
  }
  const retainedIds = new Set(merged.map((tab) => tab.id));
  const beforeOrder = previous.filter(
    (tab) => nextById.has(tab.id) && retainedIds.has(tab.id),
  );
  const afterOrder = next.filter(
    (tab) => previousById.has(tab.id) && retainedIds.has(tab.id),
  );
  if (beforeOrder.some((tab, index) => tab.id !== afterOrder[index]?.id)) {
    const ordered = next
      .filter((tab) => retainedIds.has(tab.id))
      .map((tab) => merged.find((item) => item.id === tab.id) ?? tab);
    let index = 0;
    return merged.map((tab) =>
      nextById.has(tab.id) ? (ordered[index++] ?? tab) : tab,
    );
  }
  return merged;
}

async function persistThreadTabs({
  previousTabs,
  tabs,
  queryClient,
  threadId,
}: PersistThreadTabsArgs): Promise<void> {
  let current = await readCurrentThreadTabs({ queryClient, threadId });
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const tabsToPersist = mergeThreadTabChanges(
      current.tabs,
      previousTabs,
      tabs,
    );
    if (
      !current.tabs.some(
        (tab) => tab.kind === "git-diff" || tab.kind === "thread-info",
      ) &&
      areThreadTabListsEquivalent(current.tabs, tabsToPersist)
    ) {
      return;
    }
    try {
      const response = await sdk.threads.tabs.update({
        expectedRevision: current.revision,
        tabs: parseThreadTabs(tabsToPersist),
        threadId,
      });
      setCachedThreadTabs(queryClient, threadId, response);
      return;
    } catch (error) {
      if (!isThreadTabsConflict(error) || attempt === MAX_WRITE_ATTEMPTS) {
        throw error;
      }
      current = await sdk.threads.tabs.get({ threadId });
      setCachedThreadTabs(queryClient, threadId, current);
    }
  }
}

async function migrateLocalThreadTabs({
  queryClient,
  tabs,
  threadId,
}: MigrateLocalThreadTabsArgs): Promise<void> {
  const current = await readCurrentThreadTabs({ queryClient, threadId });
  if (current.revision !== 0) {
    return;
  }
  const tabsToPersist = persistedThreadTabs(tabs);
  const response = await sdk.threads.tabs.update({
    expectedRevision: 0,
    tabs: parseThreadTabs(tabsToPersist),
    threadId,
  });
  setCachedThreadTabs(queryClient, threadId, response);
}

function enqueueThreadTabsWrite(
  { queryClient, threadId }: ThreadTabsSyncArgs,
  operation: () => Promise<void>,
): void {
  const queue = getWriteQueue(queryClient);
  const previous = queue.get(threadId) ?? Promise.resolve();
  adjustPendingWriteCount(queryClient, threadId, 1);
  const next = previous.catch(() => undefined).then(operation);
  queue.set(threadId, next);

  let didFail = false;
  void next
    .catch((error: unknown) => {
      didFail = true;
      if (!isThreadTabsConflict(error)) {
        appToast.error("Couldn’t sync tabs", {
          description:
            error instanceof Error ? error.message : "Please try again.",
        });
      }
    })
    .finally(() => {
      adjustPendingWriteCount(queryClient, threadId, -1);
      if (didFail) {
        invalidateCachedThreadTabs(queryClient, threadId);
      }
      if (queue.get(threadId) === next) {
        queue.delete(threadId);
      }
    });
}

export function scheduleThreadTabsPersistence(
  args: PersistThreadTabsArgs,
): void {
  enqueueThreadTabsWrite(args, () => persistThreadTabs(args));
}

export function scheduleLocalThreadTabsMigration(
  args: MigrateLocalThreadTabsArgs,
): void {
  let attempted = attemptedLocalMigrations.get(args.queryClient);
  if (attempted === undefined) {
    attempted = new Set();
    attemptedLocalMigrations.set(args.queryClient, attempted);
  }
  if (attempted.has(args.threadId)) {
    return;
  }
  attempted.add(args.threadId);
  enqueueThreadTabsWrite(args, () => migrateLocalThreadTabs(args));
}
