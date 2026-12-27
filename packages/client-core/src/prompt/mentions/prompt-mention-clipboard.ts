import type { PromptMentionResource } from "@bb/domain";
import { PLUGIN_MENTION_TRIGGER_VALUES } from "./plugin-mention-triggers.js";

const PROMPT_MENTION_CLIPBOARD_RESOURCE_ATTR = "data-prompt-mention-resource";
const PROMPT_MENTION_CLIPBOARD_SERIALIZED_TEXT_ATTR =
  "data-prompt-mention-serialized-text";

interface PromptMentionClipboardPayload {
  resource: PromptMentionResource;
  serializedText: string;
}

interface PromptMentionClipboardDataAttributes {
  "data-prompt-mention": "true";
  "data-prompt-mention-resource": string;
  "data-prompt-mention-serialized-text": string;
}

interface PromptMentionClipboardDataAttributesArgs {
  resource: PromptMentionResource;
  serializedText: string;
}

interface ParsePromptMentionClipboardElementArgs {
  element: Pick<Element, "getAttribute">;
}

function parsePromptMentionResource(
  value: unknown,
): PromptMentionResource | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const normalized =
    raw.kind === "folder" && typeof raw.folderId === "string"
      ? { ...raw, kind: "section", sectionId: raw.folderId }
      : raw;
  const label = normalized.label;
  if (typeof label !== "string") return null;
  switch (normalized.kind) {
    case "thread": {
      if (typeof normalized.threadId !== "string") return null;
      if (
        normalized.projectId !== undefined &&
        typeof normalized.projectId !== "string"
      ) {
        return null;
      }
      return {
        kind: "thread",
        threadId: normalized.threadId,
        ...(normalized.projectId === undefined
          ? {}
          : { projectId: normalized.projectId }),
        label,
      };
    }
    case "project":
      return typeof normalized.projectId === "string"
        ? { kind: "project", projectId: normalized.projectId, label }
        : null;
    case "section":
      return typeof normalized.sectionId === "string"
        ? { kind: "section", sectionId: normalized.sectionId, label }
        : null;
    case "path": {
      const { source, entryKind, path } = normalized;
      if (
        (source !== "workspace" && source !== "thread-storage") ||
        (entryKind !== "file" && entryKind !== "directory") ||
        typeof path !== "string"
      ) {
        return null;
      }
      return { kind: "path", source, entryKind, path, label };
    }
    case "command": {
      const { trigger, name, source, origin, argumentHint } = normalized;
      if (
        (trigger !== "/" && trigger !== "$") ||
        typeof name !== "string" ||
        (source !== "skill" && source !== "command") ||
        (origin !== "builtin" && origin !== "project" && origin !== "user") ||
        (argumentHint !== null && typeof argumentHint !== "string")
      ) {
        return null;
      }
      return {
        kind: "command",
        trigger,
        name,
        source,
        origin,
        label,
        argumentHint,
      };
    }
    case "plugin": {
      const { pluginId, icon, itemId } = normalized;
      if (
        typeof pluginId !== "string" ||
        typeof itemId !== "string" ||
        (icon !== undefined && icon !== null && typeof icon !== "string")
      ) {
        return null;
      }
      return {
        kind: "plugin",
        pluginId,
        ...(icon === undefined ? {} : { icon }),
        itemId,
        label,
      };
    }
    case "attachment":
      return typeof normalized.path === "string"
        ? { kind: "attachment", path: normalized.path, label }
        : null;
    default:
      return null;
  }
}

function parseJsonAttribute(value: string): unknown | null {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function promptMentionClipboardDataAttributes(
  args: PromptMentionClipboardDataAttributesArgs,
): PromptMentionClipboardDataAttributes {
  return {
    "data-prompt-mention": "true",
    [PROMPT_MENTION_CLIPBOARD_RESOURCE_ATTR]: JSON.stringify(args.resource),
    [PROMPT_MENTION_CLIPBOARD_SERIALIZED_TEXT_ATTR]: args.serializedText,
  };
}

export function serializedTextForPromptMentionResource(
  resource: PromptMentionResource,
): string {
  if (resource.kind === "thread") {
    return `@thread:${resource.threadId}`;
  }
  if (resource.kind === "project") {
    return `@project:${resource.projectId}`;
  }
  if (resource.kind === "section") {
    return `@section:${resource.sectionId}`;
  }
  if (resource.kind === "command") {
    return `${resource.trigger}${resource.name}`;
  }
  if (resource.kind === "plugin" || resource.kind === "attachment") {
    return `@${resource.label}`;
  }

  const sourceQualifiedPath =
    resource.source === "thread-storage"
      ? `thread-storage:${resource.path}`
      : resource.path;
  const directorySuffix =
    resource.entryKind === "directory" && !sourceQualifiedPath.endsWith("/")
      ? "/"
      : "";
  return `@${sourceQualifiedPath}${directorySuffix}`;
}

type PathMentionResource = Extract<PromptMentionResource, { kind: "path" }>;

export function pathMentionResource({
  path,
  source,
  entryKind,
}: Pick<
  PathMentionResource,
  "path" | "source" | "entryKind"
>): PathMentionResource {
  const normalizedPath = path.replace(/\/+$/u, "") || path;
  return {
    kind: "path",
    source,
    entryKind,
    path: normalizedPath,
    label: normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1) || path,
  };
}

function isSerializedPluginMentionText(
  resource: Extract<PromptMentionResource, { kind: "plugin" }>,
  serializedText: string,
): boolean {
  if (serializedText === resource.label) {
    return PLUGIN_MENTION_TRIGGER_VALUES.some((trigger) =>
      resource.label.startsWith(trigger),
    );
  }
  return PLUGIN_MENTION_TRIGGER_VALUES.some(
    (trigger) => serializedText === `${trigger}${resource.label}`,
  );
}

function serializedTextForClipboardPayload(
  resource: PromptMentionResource,
  serializedText: string,
): string | null {
  if (resource.kind === "plugin") {
    return isSerializedPluginMentionText(resource, serializedText)
      ? serializedText
      : null;
  }

  return serializedTextForPromptMentionResource(resource);
}

export function parsePromptMentionClipboardElement({
  element,
}: ParsePromptMentionClipboardElementArgs): PromptMentionClipboardPayload | null {
  if (element.getAttribute("data-prompt-mention") !== "true") {
    return null;
  }

  const serializedText = element.getAttribute(
    PROMPT_MENTION_CLIPBOARD_SERIALIZED_TEXT_ATTR,
  );
  const resourceJson = element.getAttribute(
    PROMPT_MENTION_CLIPBOARD_RESOURCE_ATTR,
  );
  if (!serializedText || !resourceJson) {
    return null;
  }

  const parsedResource = parseJsonAttribute(resourceJson);
  const resource = parsePromptMentionResource(parsedResource);
  if (resource === null) {
    return null;
  }
  const normalizedSerializedText = serializedTextForClipboardPayload(
    resource,
    serializedText,
  );
  if (normalizedSerializedText === null) {
    return null;
  }

  return {
    resource,
    serializedText: normalizedSerializedText,
  };
}
