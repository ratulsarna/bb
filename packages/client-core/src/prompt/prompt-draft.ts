import type {
  PromptInput,
  PromptMentionResource,
  PromptTextMention,
} from "@bb/domain";

type DraftAttachmentBase = {
  type: "localImage" | "localFile";
  path: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
};

export type PromptDraftAttachment =
  | (DraftAttachmentBase & {
      hostId: string;
      sourceProjectId?: undefined;
    })
  | (DraftAttachmentBase & {
      sourceProjectId?: string;
      hostId?: undefined;
    });

function attachmentOwner(attachment: {
  sourceProjectId?: string;
  hostId?: string;
}) {
  if (attachment.hostId !== undefined) return { hostId: attachment.hostId };
  return attachment.sourceProjectId === undefined
    ? {}
    : { sourceProjectId: attachment.sourceProjectId };
}

export interface PromptDraftState {
  text: string;
  mentions: PromptTextMention[];
  attachments: PromptDraftAttachment[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parsePromptMentionResource(
  value: unknown,
): PromptMentionResource | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const normalized =
    value.kind === "folder" && typeof value.folderId === "string"
      ? { ...value, kind: "section", sectionId: value.folderId }
      : value;

  switch (normalized.kind) {
    case "thread":
      if (
        typeof normalized.threadId !== "string" ||
        typeof normalized.label !== "string" ||
        (normalized.projectId !== undefined &&
          typeof normalized.projectId !== "string")
      ) {
        return null;
      }
      return {
        kind: "thread",
        threadId: normalized.threadId,
        ...(normalized.projectId !== undefined
          ? { projectId: normalized.projectId }
          : {}),
        label: normalized.label,
      };
    case "project":
      if (
        typeof normalized.projectId !== "string" ||
        typeof normalized.label !== "string"
      ) {
        return null;
      }
      return {
        kind: "project",
        projectId: normalized.projectId,
        label: normalized.label,
      };
    case "section":
      if (
        typeof normalized.sectionId !== "string" ||
        typeof normalized.label !== "string"
      ) {
        return null;
      }
      return {
        kind: "section",
        sectionId: normalized.sectionId,
        label: normalized.label,
      };
    case "path":
      if (
        (normalized.source !== "workspace" &&
          normalized.source !== "thread-storage") ||
        (normalized.entryKind !== "file" &&
          normalized.entryKind !== "directory") ||
        typeof normalized.path !== "string" ||
        typeof normalized.label !== "string"
      ) {
        return null;
      }
      return {
        kind: "path",
        source: normalized.source,
        entryKind: normalized.entryKind,
        path: normalized.path,
        label: normalized.label,
      };
    case "command":
      if (
        (normalized.trigger !== "/" && normalized.trigger !== "$") ||
        typeof normalized.name !== "string" ||
        (normalized.source !== "skill" && normalized.source !== "command") ||
        (normalized.origin !== "builtin" &&
          normalized.origin !== "project" &&
          normalized.origin !== "user") ||
        typeof normalized.label !== "string" ||
        (normalized.argumentHint !== null &&
          typeof normalized.argumentHint !== "string")
      ) {
        return null;
      }
      return {
        kind: "command",
        trigger: normalized.trigger,
        name: normalized.name,
        source: normalized.source,
        origin: normalized.origin,
        label: normalized.label,
        argumentHint: normalized.argumentHint,
      };
    case "plugin":
      if (
        typeof normalized.pluginId !== "string" ||
        typeof normalized.itemId !== "string" ||
        typeof normalized.label !== "string" ||
        (normalized.icon !== undefined &&
          normalized.icon !== null &&
          typeof normalized.icon !== "string")
      ) {
        return null;
      }
      return {
        kind: "plugin",
        pluginId: normalized.pluginId,
        ...(normalized.icon !== undefined ? { icon: normalized.icon } : {}),
        itemId: normalized.itemId,
        label: normalized.label,
      };
    case "attachment":
      if (
        typeof normalized.path !== "string" ||
        typeof normalized.label !== "string"
      ) {
        return null;
      }
      return {
        kind: "attachment",
        path: normalized.path,
        label: normalized.label,
      };
    default:
      return null;
  }
}

function parsePromptTextMention(value: unknown): PromptTextMention | null {
  if (
    !isPlainObject(value) ||
    !isNonNegativeSafeInteger(value.start) ||
    !isNonNegativeSafeInteger(value.end)
  ) {
    return null;
  }
  const resource = parsePromptMentionResource(value.resource);
  if (resource === null) {
    return null;
  }
  return {
    start: value.start,
    end: value.end,
    resource,
  };
}

function parsePromptDraftAttachment(
  value: unknown,
): PromptDraftAttachment | null {
  if (!isPlainObject(value)) {
    return null;
  }
  if (
    (value.type !== "localImage" && value.type !== "localFile") ||
    typeof value.path !== "string" ||
    typeof value.name !== "string" ||
    (value.mimeType !== undefined && typeof value.mimeType !== "string")
  ) {
    return null;
  }
  let sizeBytes: number | undefined;
  if (value.sizeBytes !== undefined) {
    if (
      typeof value.sizeBytes !== "number" ||
      !Number.isFinite(value.sizeBytes) ||
      value.sizeBytes < 0
    ) {
      return null;
    }
    if (value.sizeBytes !== 0) {
      sizeBytes = value.sizeBytes;
    }
  }

  const base: DraftAttachmentBase = {
    type: value.type,
    path: value.path,
    name: value.name,
    ...(value.mimeType !== undefined ? { mimeType: value.mimeType } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };

  if (
    typeof value.hostId === "string" &&
    value.hostId.length > 0 &&
    value.sourceProjectId === undefined
  ) {
    return { ...base, hostId: value.hostId };
  }
  if (value.hostId === undefined) {
    if (value.sourceProjectId === undefined) {
      return base;
    }
    if (
      typeof value.sourceProjectId === "string" &&
      value.sourceProjectId.length > 0
    ) {
      return { ...base, sourceProjectId: value.sourceProjectId };
    }
  }
  return null;
}

function parsePromptDraftObject(value: unknown): PromptDraftState | null {
  if (!isPlainObject(value)) {
    return null;
  }
  let text = "";
  if (value.text !== undefined) {
    if (typeof value.text !== "string") {
      return null;
    }
    text = value.text;
  }
  const mentions: PromptTextMention[] = [];
  if (value.mentions !== undefined) {
    if (!Array.isArray(value.mentions)) {
      return null;
    }
    for (const item of value.mentions) {
      const parsed = parsePromptTextMention(item);
      if (parsed !== null) {
        mentions.push(parsed);
      }
    }
  }
  const attachments: PromptDraftAttachment[] = [];
  if (value.attachments !== undefined) {
    if (!Array.isArray(value.attachments)) {
      return null;
    }
    for (const item of value.attachments) {
      const parsed = parsePromptDraftAttachment(item);
      if (parsed !== null) {
        attachments.push(parsed);
      }
    }
  }
  return { text, mentions, attachments };
}

export function emptyPromptDraftState(): PromptDraftState {
  return {
    text: "",
    mentions: [],
    attachments: [],
  };
}

function appendMissingAttachments(
  existing: readonly PromptDraftAttachment[],
  additions: readonly PromptDraftAttachment[],
): PromptDraftAttachment[] {
  const existingAttachmentPaths = new Set(
    existing.map((attachment) => attachment.path),
  );
  const mergedAttachments = [...existing];
  for (const attachment of additions) {
    if (existingAttachmentPaths.has(attachment.path)) {
      continue;
    }
    existingAttachmentPaths.add(attachment.path);
    mergedAttachments.push(attachment);
  }
  return mergedAttachments;
}

const UNSENT_DRAFT_SEPARATOR = "\n\n";

export function mergeUnsentPromptDraft(
  unsent: PromptDraftState,
  current: PromptDraftState,
): PromptDraftState {
  if (
    isPromptDraftEmpty(unsent) ||
    arePromptDraftStatesEqual(unsent, current)
  ) {
    return current;
  }
  if (isPromptDraftEmpty(current)) {
    return unsent;
  }
  const separator =
    unsent.text.length > 0 && current.text.length > 0
      ? UNSENT_DRAFT_SEPARATOR
      : "";
  const offset = unsent.text.length + separator.length;
  return {
    text: `${unsent.text}${separator}${current.text}`,
    mentions: [
      ...unsent.mentions,
      ...current.mentions.map((mention) => ({
        ...mention,
        start: mention.start + offset,
        end: mention.end + offset,
      })),
    ],
    attachments: appendMissingAttachments(
      unsent.attachments,
      current.attachments,
    ),
  };
}

export function isPromptDraftEmpty(draft: PromptDraftState): boolean {
  return (
    draft.text.length === 0 &&
    draft.mentions.length === 0 &&
    draft.attachments.length === 0
  );
}

export function parsePromptDraftStorage(
  rawValue: string | null,
): PromptDraftState {
  if (!rawValue) return emptyPromptDraftState();

  try {
    const parsed: unknown = JSON.parse(rawValue);
    return parsePromptDraftObject(parsed) ?? emptyPromptDraftState();
  } catch {
    return emptyPromptDraftState();
  }
}

export function serializePromptDraftStorage(
  draft: PromptDraftState,
): string | null {
  const text = draft.text;
  const mentions = draft.mentions;
  const attachments = draft.attachments;
  if (isPromptDraftEmpty(draft)) {
    return null;
  }
  return JSON.stringify({
    text,
    ...(mentions.length > 0 ? { mentions } : {}),
    attachments,
  });
}

function sortObjectKeys(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  );
}

function canonicalPromptDraftJson(draft: PromptDraftState): string {
  return JSON.stringify(
    {
      text: draft.text,
      mentions: draft.mentions,
      attachments: draft.attachments,
    },
    sortObjectKeys,
  );
}

export function arePromptDraftStatesEqual(
  left: PromptDraftState,
  right: PromptDraftState,
): boolean {
  return canonicalPromptDraftJson(left) === canonicalPromptDraftJson(right);
}

function getFileNameFromPath(path: string): string {
  const trimmedPath = path.trim();
  if (trimmedPath.length === 0) {
    return "Attachment";
  }

  const segments = trimmedPath.split("/");
  const lastSegment = segments[segments.length - 1];
  return lastSegment && lastSegment.length > 0 ? lastSegment : trimmedPath;
}

export function normalizePromptTextMentions(
  mentions: readonly PromptTextMention[],
  textLength: number,
): PromptTextMention[] {
  return mentions
    .filter(
      (mention) =>
        mention.start >= 0 &&
        mention.end > mention.start &&
        mention.end <= textLength,
    )
    .sort((left, right) => left.start - right.start || left.end - right.end);
}

export function promptDraftToInput(draft: PromptDraftState): PromptInput[] {
  const input: PromptInput[] = [];

  const trimStartLength = draft.text.length - draft.text.trimStart().length;
  const trimEndIndex = draft.text.trimEnd().length;
  const text = draft.text.slice(trimStartLength, trimEndIndex);
  if (text.length > 0) {
    const attachedPaths = new Set(
      draft.attachments.map((attachment) => attachment.path),
    );
    const mentions = normalizePromptTextMentions(
      draft.mentions.flatMap((mention) => {
        if (
          mention.resource.kind === "attachment" &&
          !attachedPaths.has(mention.resource.path)
        ) {
          return [];
        }
        const visibleStart = Math.max(mention.start, trimStartLength);
        const visibleEnd = Math.min(mention.end, trimEndIndex);
        return visibleStart < visibleEnd
          ? [
              {
                ...mention,
                start: visibleStart - trimStartLength,
                end: visibleEnd - trimStartLength,
              },
            ]
          : [];
      }),
      text.length,
    );
    input.push({ type: "text", text, mentions });
  }

  for (const attachment of draft.attachments) {
    if (attachment.type === "localImage") {
      input.push({
        type: "localImage",
        path: attachment.path,
        ...attachmentOwner(attachment),
      });
      continue;
    }

    input.push({
      type: "localFile",
      path: attachment.path,
      ...attachmentOwner(attachment),
      name: attachment.name,
      ...(attachment.sizeBytes ? { sizeBytes: attachment.sizeBytes } : {}),
      ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
    });
  }

  return input;
}

export function promptInputToDraft(
  input: readonly PromptInput[],
): PromptDraftState {
  const textSegments: string[] = [];
  const mentions: PromptTextMention[] = [];
  const attachments: PromptDraftState["attachments"] = [];
  let textOffset = 0;

  for (const chunk of input) {
    if (chunk.type === "text") {
      if (chunk.text.trim().length > 0) {
        if (textSegments.length > 0) {
          textOffset += 2;
        }
        for (const mention of chunk.mentions) {
          if (
            mention.start >= 0 &&
            mention.end > mention.start &&
            mention.end <= chunk.text.length
          ) {
            mentions.push({
              ...mention,
              start: textOffset + mention.start,
              end: textOffset + mention.end,
            });
          }
        }
        textSegments.push(chunk.text);
        textOffset += chunk.text.length;
      }
      continue;
    }

    if (chunk.type === "localImage") {
      attachments.push({
        type: "localImage",
        path: chunk.path,
        ...attachmentOwner(chunk),
        name: getFileNameFromPath(chunk.path),
      });
      continue;
    }

    if (chunk.type === "localFile") {
      attachments.push({
        type: "localFile",
        path: chunk.path,
        ...attachmentOwner(chunk),
        name: chunk.name ?? getFileNameFromPath(chunk.path),
        ...(chunk.sizeBytes === undefined
          ? {}
          : { sizeBytes: chunk.sizeBytes }),
        ...(chunk.mimeType ? { mimeType: chunk.mimeType } : {}),
      });
    }
  }

  return {
    text: textSegments.join("\n\n"),
    mentions,
    attachments,
  };
}

export function getProjectStoredPromptAttachmentPaths(
  attachments: readonly PromptDraftAttachment[],
): string[] {
  return [
    ...new Set(
      attachments.flatMap((attachment) => {
        if (attachment.sourceProjectId !== undefined) return [];
        const path = attachment.path;
        const isRuntimeReadable =
          /^[\\/]/u.test(path) ||
          /^[a-zA-Z]:[\\/]/u.test(path) ||
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(path);
        return isRuntimeReadable ? [] : [path];
      }),
    ),
  ];
}
