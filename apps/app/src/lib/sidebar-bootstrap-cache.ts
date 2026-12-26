import type {
  EnvironmentHostLifecycle,
  EnvironmentStatus,
  EnvironmentWorkspaceDisplayKind,
  PermissionMode,
  ThreadFailureKind,
  ThreadOriginKind,
  ThreadParentNotifications,
  ThreadQueuedWork,
  ThreadRuntimeDisplayStatus,
  ThreadStatus,
  ThreadVisibility,
} from "@bb/domain";
import type { SidebarBootstrapResponse } from "@bb/server-contract";
import { createJsonLocalStorage } from "@/lib/browser-storage";

type PlainRecord = Record<string, unknown>;

function keySet<T extends string>(map: Readonly<Record<T, true>>): Set<string> {
  return new Set(Object.keys(map));
}

const THREAD_STATUSES = keySet<ThreadStatus>({
  pending: true,
  idle: true,
  starting: true,
  active: true,
  stopping: true,
  error: true,
});
const THREAD_DISPLAY_STATUSES = keySet<ThreadRuntimeDisplayStatus>({
  pending: true,
  idle: true,
  starting: true,
  active: true,
  stopping: true,
  error: true,
  provisioning: true,
  "waiting-for-host": true,
});
const THREAD_FAILURE_KINDS = keySet<ThreadFailureKind>({
  provisioning: true,
});
const THREAD_VISIBILITIES = keySet<ThreadVisibility>({
  visible: true,
  hidden: true,
});
const THREAD_PARENT_NOTIFICATIONS = keySet<ThreadParentNotifications>({
  auto: true,
  stuck: true,
  off: true,
});
const THREAD_ORIGIN_KINDS = keySet<ThreadOriginKind>({
  fork: true,
});
const THREAD_QUEUED_WORKS = keySet<ThreadQueuedWork>({
  none: true,
  waiting: true,
  failed: true,
});
const ENVIRONMENT_STATUSES = keySet<EnvironmentStatus>({
  creating: true,
  provisioning: true,
  ready: true,
  error: true,
  destroyed: true,
});
const ENVIRONMENT_HOST_LIFECYCLES = keySet<EnvironmentHostLifecycle>({
  active: true,
  removing: true,
  "cleanup-failed": true,
  removed: true,
});
const ENVIRONMENT_WORKSPACE_DISPLAY_KINDS =
  keySet<EnvironmentWorkspaceDisplayKind>({
    "managed-worktree": true,
    "unmanaged-worktree": true,
    other: true,
  });
const PERMISSION_MODES = keySet<PermissionMode>({
  "accept-edits": true,
  auto: true,
  full: true,
});

function isRecord(value: unknown): value is PlainRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function isNullableNumber(value: unknown): boolean {
  return value === null || typeof value === "number";
}

function isNonNegativeInt(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isStringArray(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (typeof value[index] !== "string") return false;
  }
  return true;
}

function isThreadSection(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 4 &&
    typeof value.id === "string" &&
    isNonEmptyString(value.name) &&
    typeof value.createdAt === "number" &&
    typeof value.updatedAt === "number"
  );
}

function isProjectSource(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    value.type === "local_path" &&
    typeof value.id === "string" &&
    typeof value.projectId === "string" &&
    typeof value.hostId === "string" &&
    typeof value.path === "string" &&
    typeof value.isDefault === "boolean" &&
    typeof value.createdAt === "number" &&
    typeof value.updatedAt === "number"
  );
}

function isProjectExecutionDefaults(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.providerId) &&
    isNonEmptyString(value.model) &&
    isNonEmptyString(value.serviceTier) &&
    isNonEmptyString(value.reasoningLevel) &&
    typeof value.permissionMode === "string" &&
    PERMISSION_MODES.has(value.permissionMode)
  );
}

function isThreadListEntry(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { runtime, activity } = value;
  if (!isRecord(runtime) || !isRecord(activity)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.projectId === "string" &&
    isNullableString(value.environmentId) &&
    typeof value.providerId === "string" &&
    isNullableString(value.title) &&
    isNullableString(value.titleFallback) &&
    isNullableString(value.sectionId) &&
    typeof value.status === "string" &&
    THREAD_STATUSES.has(value.status) &&
    isNullableString(value.parentThreadId) &&
    isNullableString(value.lifecycleOwnerThreadId) &&
    isNullableString(value.sourceThreadId) &&
    (value.originKind === null ||
      (typeof value.originKind === "string" &&
        THREAD_ORIGIN_KINDS.has(value.originKind))) &&
    isNullableString(value.originPluginId) &&
    typeof value.visibility === "string" &&
    THREAD_VISIBILITIES.has(value.visibility) &&
    typeof value.parentNotifications === "string" &&
    THREAD_PARENT_NOTIFICATIONS.has(value.parentNotifications) &&
    isNullableNumber(value.archivedAt) &&
    isNullableNumber(value.pinnedAt) &&
    isNullableNumber(value.deletedAt) &&
    isNullableNumber(value.lastReadAt) &&
    typeof value.latestAttentionAt === "number" &&
    typeof value.createdAt === "number" &&
    typeof value.updatedAt === "number" &&
    typeof runtime.displayStatus === "string" &&
    THREAD_DISPLAY_STATUSES.has(runtime.displayStatus) &&
    (runtime.failure === null ||
      (typeof runtime.failure === "string" &&
        THREAD_FAILURE_KINDS.has(runtime.failure))) &&
    typeof value.statusChangedAt === "number" &&
    isNonNegativeInt(activity.activeWorkflowCount) &&
    isNonNegativeInt(activity.activeBackgroundAgentCount) &&
    isNonNegativeInt(activity.activeBackgroundCommandCount) &&
    isNonNegativeInt(activity.activePlanModeCount) &&
    typeof value.queuedWork === "string" &&
    THREAD_QUEUED_WORKS.has(value.queuedWork) &&
    isNullableString(value.pinSortKey) &&
    typeof value.hasPendingInteraction === "boolean" &&
    isNullableString(value.environmentHostId) &&
    isNullableString(value.environmentName) &&
    isNullableString(value.environmentBranchName) &&
    isNullableString(value.environmentPath) &&
    (value.environmentStatus === null ||
      (typeof value.environmentStatus === "string" &&
        ENVIRONMENT_STATUSES.has(value.environmentStatus))) &&
    (value.environmentHostLifecycle === null ||
      (typeof value.environmentHostLifecycle === "string" &&
        ENVIRONMENT_HOST_LIFECYCLES.has(value.environmentHostLifecycle))) &&
    isNullableString(value.environmentProviderId) &&
    (value.environmentIsWorktree === null ||
      typeof value.environmentIsWorktree === "boolean") &&
    typeof value.environmentWorkspaceDisplayKind === "string" &&
    ENVIRONMENT_WORKSPACE_DISPLAY_KINDS.has(
      value.environmentWorkspaceDisplayKind,
    ) &&
    isStringArray(value.workEnvironmentIds)
  );
}

function isProjectWithThreads(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    (value.kind !== "standard" && value.kind !== "personal") ||
    typeof value.name !== "string" ||
    !isNullableString(value.gitRemoteUrl) ||
    typeof value.createdAt !== "number" ||
    typeof value.updatedAt !== "number" ||
    !Array.isArray(value.sources) ||
    !Array.isArray(value.threads)
  ) {
    return false;
  }
  if (
    value.defaultExecutionOptions !== null &&
    !isProjectExecutionDefaults(value.defaultExecutionOptions)
  ) {
    return false;
  }
  for (let index = 0; index < value.sources.length; index += 1) {
    if (!isProjectSource(value.sources[index])) return false;
  }
  for (let index = 0; index < value.threads.length; index += 1) {
    if (!isThreadListEntry(value.threads[index])) return false;
  }
  return true;
}

function isSidebarPage(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (
    !isNullableString(value.nextCursor) ||
    typeof value.hasUnread !== "boolean" ||
    !isNonNegativeInt(value.pendingCount)
  ) {
    return false;
  }
  if (value.attention !== undefined) {
    if (
      !isRecord(value.attention) ||
      !isStringArray(value.attention.pendingThreadIds) ||
      !isStringArray(value.attention.unreadThreadIds)
    ) {
      return false;
    }
  }
  return true;
}

function isSidebarBootstrapResponse(
  value: unknown,
): value is SidebarBootstrapResponse {
  if (!isRecord(value)) return false;
  if (value.page !== undefined && !isSidebarPage(value.page)) return false;
  if (!Array.isArray(value.sections) || !Array.isArray(value.projects)) {
    return false;
  }
  for (let index = 0; index < value.sections.length; index += 1) {
    if (!isThreadSection(value.sections[index])) return false;
  }
  if (!isProjectWithThreads(value.personalProject)) return false;
  for (let index = 0; index < value.projects.length; index += 1) {
    if (!isProjectWithThreads(value.projects[index])) return false;
  }
  return true;
}

const CACHE_PREFIX = "bb.sidebar-bootstrap";
const CACHE_VERSION = "1";
const ZERO_SCOPE_KEY = `${CACHE_PREFIX}.${CACHE_VERSION}`;
const VERSION_PREFIX = `${ZERO_SCOPE_KEY}.`;
const storage = createJsonLocalStorage<SidebarBootstrapResponse | null>(
  (value): value is SidebarBootstrapResponse | null =>
    isSidebarBootstrapResponse(value),
);

let pruned = false;

function pruneOtherVersions(): void {
  if (pruned) return;
  pruned = true;
  try {
    const stale: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const stored = window.localStorage.key(index);
      if (
        stored !== null &&
        stored.startsWith(`${CACHE_PREFIX}.`) &&
        stored !== ZERO_SCOPE_KEY &&
        !stored.startsWith(VERSION_PREFIX)
      ) {
        stale.push(stored);
      }
    }
    for (const key of stale) window.localStorage.removeItem(key);
  } catch {}
}

function readStoredBootstrap(key: string): SidebarBootstrapResponse | null {
  try {
    pruneOtherVersions();
    return storage.getItem(key, null);
  } catch {
    return null;
  }
}

function writeStoredBootstrap(
  key: string,
  value: SidebarBootstrapResponse,
): void {
  pruneOtherVersions();
  try {
    storage.setItem(key, value);
  } catch {}
}

export const SIDEBAR_BOOTSTRAP_CACHE_KEY = ZERO_SCOPE_KEY;
export const COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY = `${VERSION_PREFIX}compact`;
export const MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT = 30;

const SIDEBAR_BOOTSTRAP_WRITE_IDLE_TIMEOUT_MS = 5_000;
const SIDEBAR_BOOTSTRAP_WRITE_FALLBACK_DELAY_MS = 1_000;

type SidebarProject = SidebarBootstrapResponse["projects"][number];

function boundProject(project: SidebarProject): SidebarProject {
  return project.threads.length <= MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT
    ? project
    : {
        ...project,
        threads: project.threads.slice(
          0,
          MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
        ),
      };
}

function boundSidebarBootstrapForCache(
  response: SidebarBootstrapResponse,
): SidebarBootstrapResponse {
  return {
    ...(response.page === undefined ? {} : { page: response.page }),
    sections: response.sections,
    projects: response.projects.map(boundProject),
    personalProject: boundProject(response.personalProject),
  };
}

function scheduleIdleWrite(flush: () => void): void {
  if (typeof window === "undefined") return;
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(flush, {
      timeout: SIDEBAR_BOOTSTRAP_WRITE_IDLE_TIMEOUT_MS,
    });
    return;
  }
  window.setTimeout(flush, SIDEBAR_BOOTSTRAP_WRITE_FALLBACK_DELAY_MS);
}

let compactReplay: SidebarBootstrapResponse | null | undefined;
let pendingCompactWrite: SidebarBootstrapResponse | null = null;

function flushPendingCompactWrite(): void {
  const value = pendingCompactWrite;
  pendingCompactWrite = null;
  if (value === null) return;
  writeStoredBootstrap(COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY, value);
}

export function readCachedCompactSidebarBootstrap(): SidebarBootstrapResponse | null {
  if (compactReplay === undefined) {
    compactReplay = readStoredBootstrap(COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY);
  }
  return compactReplay;
}

export function writeCachedCompactSidebarBootstrap(
  value: SidebarBootstrapResponse,
): void {
  let bounded: SidebarBootstrapResponse;
  try {
    bounded = boundSidebarBootstrapForCache(value);
  } catch {
    return;
  }
  compactReplay = bounded;
  const alreadyScheduled = pendingCompactWrite !== null;
  pendingCompactWrite = bounded;
  if (!alreadyScheduled) scheduleIdleWrite(flushPendingCompactWrite);
}

let replay: SidebarBootstrapResponse | null | undefined;
let pendingWrite: SidebarBootstrapResponse | null = null;

function flushPendingWrite(): void {
  const value = pendingWrite;
  pendingWrite = null;
  if (value === null) return;
  writeStoredBootstrap(SIDEBAR_BOOTSTRAP_CACHE_KEY, value);
}

export function readCachedSidebarBootstrap(): SidebarBootstrapResponse | null {
  if (replay === undefined) {
    replay = readStoredBootstrap(SIDEBAR_BOOTSTRAP_CACHE_KEY);
  }
  return replay;
}

export function writeCachedSidebarBootstrap(
  response: SidebarBootstrapResponse,
): void {
  let bounded: SidebarBootstrapResponse;
  try {
    bounded = boundSidebarBootstrapForCache(response);
  } catch {
    return;
  }
  replay = bounded;
  const alreadyScheduled = pendingWrite !== null;
  pendingWrite = bounded;
  if (!alreadyScheduled) scheduleIdleWrite(flushPendingWrite);
}

export function resetSidebarBootstrapCacheForTest(): void {
  replay = undefined;
  compactReplay = undefined;
  pendingWrite = null;
  pendingCompactWrite = null;
}
