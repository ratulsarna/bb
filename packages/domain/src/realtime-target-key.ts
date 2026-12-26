import type { RealtimeSubscriptionTarget } from "./change-kinds.js";
import type { JsonValue } from "./json-value.js";

function canonicalPluginReadInput(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map(canonicalPluginReadInput).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalPluginReadInput(value[key]!)}`,
    )
    .join(",")}}`;
}

function assertUnhandledRealtimeSubscriptionTarget(target: never): never {
  throw new Error(`Unhandled realtime subscription target: ${target}`);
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
    default:
      return assertUnhandledRealtimeSubscriptionTarget(target);
  }
}
