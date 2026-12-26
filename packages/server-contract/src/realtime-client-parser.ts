import type {
  ChangedMessage,
  EnvironmentChangeKind,
  HostChangeKind,
  JsonValue,
  ProjectChangeKind,
  RealtimeSubscriptionTarget,
  SystemChangeKind,
  ThreadChangeKind,
  ThreadEventType,
  ThreadFailureKind,
  ThreadRuntimeDisplayStatus,
  ThreadStatus,
  ThreadStatusChangeMetadata,
  ThreadTimelineSubscriptionTarget,
} from "@bb/domain";
import type { PluginSignal } from "./realtime.js";
import type { ReceivedThreadTimelineSignal } from "./api/thread-signals.js";
import type {
  PanelFileSource,
  ThreadOpenFile,
  ThreadOpenSignal,
  ThreadOpenSplit,
  ThreadPaneAction,
  ThreadPaneActionSignal,
  ThreadTimelineReadResponse,
} from "./api/threads.js";

const PLUGIN_READ_INPUT_MAX_BYTES = 16_384;
const utf8Encoder = new TextEncoder();

const PANEL_FILE_SOURCES: ReadonlySet<string> = new Set<PanelFileSource>([
  "workspace",
  "thread-storage",
  "host",
]);

const THREAD_OPEN_SPLITS: ReadonlySet<string> = new Set<ThreadOpenSplit>([
  "right",
  "down",
  "left",
  "top",
  "replace",
]);

const THREAD_PANE_ACTIONS: ReadonlySet<string> = new Set<ThreadPaneAction>([
  "maximize",
  "restore",
  "toggle",
  "spotlight",
  "clear-spotlight",
]);

const THREAD_CHANGE_KIND_SET: ReadonlySet<string> = new Set<ThreadChangeKind>([
  "thread-created",
  "thread-deleted",
  "events-appended",
  "history-rewritten",
  "history-compacted",
  "interactions-changed",
  "status-changed",
  "title-changed",
  "queue-changed",
  "archived-changed",
  "pin-state-changed",
  "parent-changed",
  "environment-changed",
  "read-state-changed",
  "tabs-changed",
  "terminals-changed",
  "storage-changed",
]);

const PROJECT_CHANGE_KIND_SET: ReadonlySet<string> = new Set<ProjectChangeKind>(
  [
    "project-created",
    "project-updated",
    "project-deleted",
    "project-sources-changed",
    "threads-changed",
    "project-order-changed",
  ],
);

const ENVIRONMENT_CHANGE_KIND_SET: ReadonlySet<string> =
  new Set<EnvironmentChangeKind>([
    "environment-created",
    "environment-deleted",
    "metadata-changed",
    "status-changed",
    "work-status-changed",
    "git-refs-changed",
    "git-branches-changed",
  ]);

const HOST_CHANGE_KIND_SET: ReadonlySet<string> = new Set<HostChangeKind>([
  "host-connected",
  "host-disconnected",
  "provider-model-catalog-changed",
  "provider-commands-changed",
  "provider-cli-status-changed",
  "provider-cli-install-jobs-changed",
]);

const SYSTEM_CHANGE_KIND_SET: ReadonlySet<string> = new Set<SystemChangeKind>([
  "config-changed",
  "plugins-changed",
  "plugin-install-jobs-changed",
  "plugin-update-jobs-changed",
  "provider-registrations-changed",
  "ui-preferences-changed",
  "environment-availability-changed",
  "server-move-changed",
  "app-update-changed",
]);

const THREAD_EVENT_TYPE_SET: ReadonlySet<string> = new Set<ThreadEventType>([
  "thread/started",
  "thread/identity",
  "turn/started",
  "turn/completed",
  "turn/input/accepted",
  "thread/name/updated",
  "thread/compacted",
  "thread/context/cleared",
  "thread/goal/updated",
  "thread/goal/cleared",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/plan/delta",
  "item/mcpToolCall/progress",
  "item/toolCall/progress",
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
  "item/delegation/progress",
  "item/delegation/completed",
  "thread/tokenUsage/updated",
  "thread/contextWindowUsage/updated",
  "turn/plan/updated",
  "turn/mainRun/updated",
  "turn/diff/updated",
  "provider/error",
  "provider/rateLimits/updated",
  "provider.env-resolved",
  "thread/extensionState/updated",
  "provider/warning",
  "provider/modelFallback",
  "provider/unhandled",
  "client/thread/start",
  "client/turn/requested",
  "client/turn/rejected",
  "client/turn/start",
  "system/error",
  "system/manager/user_message",
  "system/thread/interrupted",
  "system/operation",
  "system/interaction/lifecycle",
  "system/permissionGrant/lifecycle",
  "system/userQuestion/lifecycle",
  "system/thread-provisioning",
  "system/provider-turn-watchdog",
]);

const THREAD_STATUS_SET: ReadonlySet<string> = new Set<ThreadStatus>([
  "pending",
  "idle",
  "starting",
  "active",
  "stopping",
  "error",
]);

const THREAD_RUNTIME_DISPLAY_STATUS_SET: ReadonlySet<string> =
  new Set<ThreadRuntimeDisplayStatus>([
    "pending",
    "idle",
    "starting",
    "active",
    "stopping",
    "error",
    "provisioning",
    "waiting-for-host",
  ]);

const THREAD_FAILURE_KIND_SET: ReadonlySet<string> = new Set<ThreadFailureKind>(
  ["provisioning"],
);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidJsonValue(
  value: unknown,
  seen: Set<object> = new Set(),
): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object" || seen.has(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    seen.add(value);
    const valid = value.every((item) => isValidJsonValue(item, seen));
    seen.delete(value);
    return valid;
  }
  if (!isPlainObject(value)) {
    return false;
  }
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (!isValidJsonValue(value[key], seen)) {
      seen.delete(value);
      return false;
    }
  }
  seen.delete(value);
  return true;
}

function canonicalPluginReadInput(value: JsonValue): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalPluginReadInput).join(",")}]`;
  }
  return `{${Object.keys(value)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalPluginReadInput(value[key]!)}`,
    )
    .join(",")}}`;
}

function isValidPluginReadPayload(
  value: unknown,
): value is { input: JsonValue } | { key: string } {
  if (!isPlainObject(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length !== 1) {
    return false;
  }
  let canonical: string;
  if (keys[0] === "input") {
    if (!isValidJsonValue(value.input)) {
      return false;
    }
    canonical = canonicalPluginReadInput({ input: value.input });
  } else if (keys[0] === "key") {
    if (typeof value.key !== "string") {
      return false;
    }
    canonical = canonicalPluginReadInput({ key: value.key });
  } else {
    return false;
  }
  return (
    utf8Encoder.encode(canonical).byteLength <= PLUGIN_READ_INPUT_MAX_BYTES
  );
}

export function isValidRealtimeSubscriptionTarget(target: unknown): boolean {
  if (!isPlainObject(target)) {
    return false;
  }
  const keyCount = Object.keys(target).length;
  switch (target.kind) {
    case "plugin-read":
      return (
        keyCount === 4 &&
        isNonEmptyString(target.pluginId) &&
        isNonEmptyString(target.method) &&
        isValidPluginReadPayload(target.read)
      );
    case "plugin":
      return keyCount === 2 && isNonEmptyString(target.pluginId);
    case "thread-detail":
      return keyCount === 2 && isNonEmptyString(target.threadId);
    case "thread-timeline":
      return (
        keyCount === 4 &&
        isNonEmptyString(target.threadId) &&
        (target.segmentLimit === null ||
          isPositiveSafeInteger(target.segmentLimit)) &&
        typeof target.deferContent === "boolean"
      );
    case "project-detail":
      return keyCount === 2 && isNonEmptyString(target.projectId);
    case "environment-detail":
      return keyCount === 2 && isNonEmptyString(target.environmentId);
    case "host-detail":
      return keyCount === 2 && isNonEmptyString(target.hostId);
    case "thread-list":
    case "project-list":
    case "environment-list":
    case "host-list":
    case "system":
      return keyCount === 1;
    default:
      return false;
  }
}

export function realtimeSubscriptionTargetKey(
  target: RealtimeSubscriptionTarget,
): string {
  switch (target.kind) {
    case "thread-detail":
      return `thread-detail:${target.threadId}`;
    case "thread-timeline":
      return `thread-timeline:${target.threadId}:${target.segmentLimit ?? "default"}:${target.deferContent ? "deferred" : "inline"}`;
    case "thread-list":
      return "thread-list";
    case "project-detail":
      return `project-detail:${target.projectId}`;
    case "project-list":
      return "project-list";
    case "environment-detail":
      return `environment-detail:${target.environmentId}`;
    case "environment-list":
      return "environment-list";
    case "host-detail":
      return `host-detail:${target.hostId}`;
    case "host-list":
      return "host-list";
    case "plugin":
      return `plugin:${target.pluginId}`;
    case "plugin-read":
      return `plugin-read:${canonicalPluginReadInput({ pluginId: target.pluginId, method: target.method, read: target.read })}`;
    case "system":
      return "system";
    default: {
      const unhandled: never = target;
      throw new Error(`Unhandled realtime subscription target: ${unhandled}`);
    }
  }
}

export interface PongRevisions {
  serverEpoch: string;
  stateRevision: number;
  pluginsRevision: number;
}

export interface ParsedPongMessage {
  type: "pong";
  revisions?: PongRevisions;
}

export type ParsedRealtimeMessage =
  | ParsedPongMessage
  | ReceivedThreadTimelineSignal
  | ThreadOpenSignal
  | ThreadPaneActionSignal
  | PluginSignal
  | ChangedMessage;

export type RealtimeParseResult =
  | { success: true; data: ParsedRealtimeMessage }
  | { success: false; error: string };

export type ChangedMessageParseResult =
  | { success: true; data: ChangedMessage }
  | { success: false; error: string };

function failParse(message: string): { success: false; error: string } {
  return { success: false, error: message };
}

function parseThreadTimelineTarget(
  value: unknown,
): ThreadTimelineSubscriptionTarget | null {
  if (!isPlainObject(value) || Object.keys(value).length !== 4) {
    return null;
  }
  if (
    value.kind !== "thread-timeline" ||
    !isNonEmptyString(value.threadId) ||
    !(
      value.segmentLimit === null || isPositiveSafeInteger(value.segmentLimit)
    ) ||
    typeof value.deferContent !== "boolean"
  ) {
    return null;
  }
  return {
    kind: "thread-timeline",
    threadId: value.threadId,
    segmentLimit: value.segmentLimit,
    deferContent: value.deferContent,
  };
}

function isTaggedThreadTimeline(
  value: unknown,
): value is ThreadTimelineReadResponse {
  if (!isPlainObject(value) || !isNonEmptyString(value.tag)) {
    return false;
  }
  if (isPlainObject(value.delta) && isNonEmptyString(value.delta.afterTag)) {
    return true;
  }
  return Array.isArray(value.rows);
}

function parseThreadTimelineSignal(
  value: Record<string, unknown>,
): RealtimeParseResult {
  const target = parseThreadTimelineTarget(value.target);
  if (target === null) {
    return failParse("Invalid thread-timeline signal target");
  }
  const timeline = isTaggedThreadTimeline(value.timeline)
    ? value.timeline
    : null;
  return {
    success: true,
    data: {
      type: "thread-timeline",
      target,
      timeline,
    },
  };
}

function parseThreadOpenSignal(
  value: Record<string, unknown>,
): RealtimeParseResult {
  if (
    typeof value.projectId !== "string" ||
    typeof value.threadId !== "string" ||
    typeof value.split !== "string" ||
    !THREAD_OPEN_SPLITS.has(value.split)
  ) {
    return failParse("Invalid thread-open signal");
  }
  let file: ThreadOpenFile | null;
  if (value.file === null) {
    file = null;
  } else if (
    isPlainObject(value.file) &&
    typeof value.file.source === "string" &&
    PANEL_FILE_SOURCES.has(value.file.source) &&
    isNonEmptyString(value.file.path) &&
    (value.file.lineNumber === null ||
      isPositiveSafeInteger(value.file.lineNumber))
  ) {
    file = {
      source: value.file.source as PanelFileSource,
      path: value.file.path,
      lineNumber: value.file.lineNumber,
    };
  } else {
    return failParse("Invalid thread-open signal file");
  }
  return {
    success: true,
    data: {
      type: "thread-open",
      projectId: value.projectId,
      threadId: value.threadId,
      split: value.split as ThreadOpenSplit,
      file,
    },
  };
}

function parseThreadPaneActionSignal(
  value: Record<string, unknown>,
): RealtimeParseResult {
  if (
    typeof value.projectId !== "string" ||
    typeof value.threadId !== "string" ||
    typeof value.action !== "string" ||
    !THREAD_PANE_ACTIONS.has(value.action)
  ) {
    return failParse("Invalid thread-pane-action signal");
  }
  return {
    success: true,
    data: {
      type: "thread-pane-action",
      projectId: value.projectId,
      threadId: value.threadId,
      action: value.action as ThreadPaneAction,
    },
  };
}

function parsePluginSignal(
  value: Record<string, unknown>,
): RealtimeParseResult {
  if (
    !isNonEmptyString(value.pluginId) ||
    !isNonEmptyString(value.channel) ||
    !Object.hasOwn(value, "payload")
  ) {
    return failParse("Invalid plugin-signal message");
  }
  return {
    success: true,
    data: {
      type: "plugin-signal",
      pluginId: value.pluginId,
      channel: value.channel,
      payload: value.payload,
    },
  };
}

function parseLenientStringEnumArray<TKind extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
): TKind[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const filtered: TKind[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return null;
    }
    if (allowed.has(item)) {
      filtered.push(item as TKind);
    }
  }
  return filtered;
}

function parseThreadStatusChangeMetadata(
  value: unknown,
): ThreadStatusChangeMetadata | undefined {
  if (!isPlainObject(value) || Object.keys(value).length !== 6) {
    return undefined;
  }
  if (
    typeof value.status !== "string" ||
    !THREAD_STATUS_SET.has(value.status) ||
    !isPlainObject(value.runtime) ||
    typeof value.runtime.displayStatus !== "string" ||
    !THREAD_RUNTIME_DISPLAY_STATUS_SET.has(value.runtime.displayStatus) ||
    !(
      value.runtime.failure === null ||
      (typeof value.runtime.failure === "string" &&
        THREAD_FAILURE_KIND_SET.has(value.runtime.failure))
    ) ||
    !isPlainObject(value.activity) ||
    !isNonNegativeSafeInteger(value.activity.activeWorkflowCount) ||
    !isNonNegativeSafeInteger(value.activity.activeBackgroundAgentCount) ||
    !isNonNegativeSafeInteger(value.activity.activeBackgroundCommandCount) ||
    !isNonNegativeSafeInteger(value.activity.activePlanModeCount) ||
    !isFiniteNumber(value.latestAttentionAt) ||
    !isFiniteNumber(value.statusChangedAt) ||
    !isFiniteNumber(value.updatedAt)
  ) {
    return undefined;
  }
  return {
    status: value.status as ThreadStatus,
    runtime: {
      displayStatus: value.runtime.displayStatus as ThreadRuntimeDisplayStatus,
      failure: value.runtime.failure as ThreadFailureKind | null,
    },
    activity: {
      activeWorkflowCount: value.activity.activeWorkflowCount,
      activeBackgroundAgentCount: value.activity.activeBackgroundAgentCount,
      activeBackgroundCommandCount: value.activity.activeBackgroundCommandCount,
      activePlanModeCount: value.activity.activePlanModeCount,
    },
    latestAttentionAt: value.latestAttentionAt,
    statusChangedAt: value.statusChangedAt,
    updatedAt: value.updatedAt,
  };
}

export function parseChangedMessage(value: unknown): ChangedMessageParseResult {
  if (!isPlainObject(value) || value.type !== "changed") {
    return failParse("Invalid changed message");
  }
  switch (value.entity) {
    case "thread": {
      if (value.id !== undefined && typeof value.id !== "string") {
        return failParse("Invalid thread changed message id");
      }
      const changes = parseLenientStringEnumArray<ThreadChangeKind>(
        value.changes,
        THREAD_CHANGE_KIND_SET,
      );
      if (changes === null) {
        return failParse("Invalid thread changed message changes");
      }
      let metadata:
        | Extract<ChangedMessage, { entity: "thread" }>["metadata"]
        | undefined;
      if (value.metadata !== undefined) {
        if (!isPlainObject(value.metadata)) {
          return failParse("Invalid thread changed message metadata");
        }
        const raw = value.metadata;
        if (
          (raw.timelineSequence !== undefined &&
            !isNonNegativeSafeInteger(raw.timelineSequence)) ||
          (raw.backgroundActivityChanged !== undefined &&
            typeof raw.backgroundActivityChanged !== "boolean") ||
          (raw.hasPendingInteraction !== undefined &&
            typeof raw.hasPendingInteraction !== "boolean") ||
          (raw.projectId !== undefined && typeof raw.projectId !== "string")
        ) {
          return failParse("Invalid thread changed message metadata fields");
        }
        let eventTypes: ThreadEventType[] | undefined;
        if (raw.eventTypes !== undefined) {
          const parsedEventTypes = parseLenientStringEnumArray<ThreadEventType>(
            raw.eventTypes,
            THREAD_EVENT_TYPE_SET,
          );
          if (parsedEventTypes === null) {
            return failParse("Invalid thread changed message eventTypes");
          }
          eventTypes = parsedEventTypes;
        }
        const statusChange = parseThreadStatusChangeMetadata(raw.statusChange);
        metadata = {
          ...(raw.timelineSequence !== undefined
            ? { timelineSequence: raw.timelineSequence }
            : {}),
          ...(raw.backgroundActivityChanged !== undefined
            ? { backgroundActivityChanged: raw.backgroundActivityChanged }
            : {}),
          ...(eventTypes !== undefined ? { eventTypes } : {}),
          ...(raw.hasPendingInteraction !== undefined
            ? { hasPendingInteraction: raw.hasPendingInteraction }
            : {}),
          ...(raw.projectId !== undefined ? { projectId: raw.projectId } : {}),
          ...(statusChange !== undefined ? { statusChange } : {}),
        };
      }
      return {
        success: true,
        data: {
          type: "changed",
          entity: "thread",
          ...(value.id !== undefined ? { id: value.id } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
          changes,
        },
      };
    }
    case "project": {
      if (value.id !== undefined && typeof value.id !== "string") {
        return failParse("Invalid project changed message id");
      }
      const changes = parseLenientStringEnumArray<ProjectChangeKind>(
        value.changes,
        PROJECT_CHANGE_KIND_SET,
      );
      if (changes === null) {
        return failParse("Invalid project changed message changes");
      }
      return {
        success: true,
        data: {
          type: "changed",
          entity: "project",
          ...(value.id !== undefined ? { id: value.id } : {}),
          changes,
        },
      };
    }
    case "environment": {
      if (value.id !== undefined && typeof value.id !== "string") {
        return failParse("Invalid environment changed message id");
      }
      const changes = parseLenientStringEnumArray<EnvironmentChangeKind>(
        value.changes,
        ENVIRONMENT_CHANGE_KIND_SET,
      );
      if (changes === null) {
        return failParse("Invalid environment changed message changes");
      }
      return {
        success: true,
        data: {
          type: "changed",
          entity: "environment",
          ...(value.id !== undefined ? { id: value.id } : {}),
          changes,
        },
      };
    }
    case "host": {
      if (value.id !== undefined && typeof value.id !== "string") {
        return failParse("Invalid host changed message id");
      }
      const changes = parseLenientStringEnumArray<HostChangeKind>(
        value.changes,
        HOST_CHANGE_KIND_SET,
      );
      if (changes === null) {
        return failParse("Invalid host changed message changes");
      }
      return {
        success: true,
        data: {
          type: "changed",
          entity: "host",
          ...(value.id !== undefined ? { id: value.id } : {}),
          changes,
        },
      };
    }
    case "system": {
      const changes = parseLenientStringEnumArray<SystemChangeKind>(
        value.changes,
        SYSTEM_CHANGE_KIND_SET,
      );
      if (changes === null) {
        return failParse("Invalid system changed message changes");
      }
      return {
        success: true,
        data: {
          type: "changed",
          entity: "system",
          changes,
        },
      };
    }
    case "plugin": {
      if (!isNonEmptyString(value.pluginId)) {
        return failParse("Invalid plugin changed message pluginId");
      }
      let tags: string[] | null;
      if (value.tags === null) {
        tags = null;
      } else if (
        Array.isArray(value.tags) &&
        value.tags.length > 0 &&
        value.tags.every(isNonEmptyString)
      ) {
        tags = [...value.tags];
      } else {
        return failParse("Invalid plugin changed message tags");
      }
      return {
        success: true,
        data: {
          type: "changed",
          entity: "plugin",
          pluginId: value.pluginId,
          tags,
        },
      };
    }
    default:
      return failParse("Invalid changed message entity");
  }
}

function parsePongRevisions(value: unknown): PongRevisions | undefined {
  if (
    !isPlainObject(value) ||
    !isNonEmptyString(value.serverEpoch) ||
    !isNonNegativeSafeInteger(value.stateRevision) ||
    !isNonNegativeSafeInteger(value.pluginsRevision)
  ) {
    return undefined;
  }
  return {
    serverEpoch: value.serverEpoch,
    stateRevision: value.stateRevision,
    pluginsRevision: value.pluginsRevision,
  };
}

function parsePongMessage(value: Record<string, unknown>): RealtimeParseResult {
  const revisions = parsePongRevisions(value.revisions);
  return {
    success: true,
    data:
      revisions !== undefined ? { type: "pong", revisions } : { type: "pong" },
  };
}

export function parseRealtimeMessage(
  parsed: unknown,
): RealtimeParseResult | null {
  if (!isPlainObject(parsed) || !("type" in parsed)) {
    return null;
  }
  switch (parsed.type) {
    case "pong":
      return parsePongMessage(parsed);
    case "thread-timeline":
      return parseThreadTimelineSignal(parsed);
    case "thread-open":
      return parseThreadOpenSignal(parsed);
    case "thread-pane-action":
      return parseThreadPaneActionSignal(parsed);
    case "plugin-signal":
      return parsePluginSignal(parsed);
    case "changed":
      return parseChangedMessage(parsed);
    default:
      return null;
  }
}
