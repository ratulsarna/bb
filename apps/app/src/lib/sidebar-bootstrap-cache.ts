import {
  environmentHostLifecycleSchema,
  environmentStatusSchema,
  environmentWorkspaceDisplayKindSchema,
  projectExecutionDefaultsSchema,
  threadFailureKindSchema,
  threadOriginKindSchema,
  threadParentNotificationsSchema,
  threadQueuedWorkSchema,
  threadRuntimeStateSchema,
  threadStatusSchema,
  threadVisibilitySchema,
} from "@bb/domain";
import type { SidebarBootstrapResponse } from "@bb/server-contract";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";

type PlainRecord = Record<string, unknown>;

const THREAD_STATUSES = new Set<string>(threadStatusSchema.options);
const THREAD_DISPLAY_STATUSES = new Set<string>(
  threadRuntimeStateSchema.shape.displayStatus.options,
);
const THREAD_FAILURE_KINDS = new Set<string>(threadFailureKindSchema.options);
const THREAD_VISIBILITIES = new Set<string>(threadVisibilitySchema.options);
const THREAD_PARENT_NOTIFICATIONS = new Set<string>(
  threadParentNotificationsSchema.options,
);
const THREAD_ORIGIN_KINDS = new Set<string>(threadOriginKindSchema.options);
const THREAD_QUEUED_WORKS = new Set<string>(threadQueuedWorkSchema.options);
const ENVIRONMENT_STATUSES = new Set<string>(environmentStatusSchema.options);
const ENVIRONMENT_HOST_LIFECYCLES = new Set<string>(
  environmentHostLifecycleSchema.options,
);
const ENVIRONMENT_WORKSPACE_DISPLAY_KINDS = new Set<string>(
  environmentWorkspaceDisplayKindSchema.options,
);

function isRecord(value: unknown): value is PlainRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
    typeof value.name === "string" &&
    value.name.length > 0 &&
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
    !projectExecutionDefaultsSchema.safeParse(value.defaultExecutionOptions)
      .success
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

const fastSidebarBootstrapResponseSchema = z.custom<SidebarBootstrapResponse>(
  isSidebarBootstrapResponse,
);

const sidebarBootstrapCache = createLastKnownCache({
  prefix: "bb.sidebar-bootstrap",
  version: "1",
  schema: fastSidebarBootstrapResponseSchema,
});

export const SIDEBAR_BOOTSTRAP_CACHE_KEY = sidebarBootstrapCache.key();
export const COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY =
  sidebarBootstrapCache.key("compact");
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
  sidebarBootstrapCache.write(COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY, value);
}

export function readCachedCompactSidebarBootstrap(): SidebarBootstrapResponse | null {
  if (compactReplay === undefined) {
    compactReplay = sidebarBootstrapCache.read(
      COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY,
    );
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
  sidebarBootstrapCache.write(SIDEBAR_BOOTSTRAP_CACHE_KEY, value);
}

export function readCachedSidebarBootstrap(): SidebarBootstrapResponse | null {
  if (replay === undefined) {
    replay = sidebarBootstrapCache.read(SIDEBAR_BOOTSTRAP_CACHE_KEY);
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
