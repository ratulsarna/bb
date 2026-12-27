import type {
  ComposerAttachment,
  ComposerDraftReplacement,
  ComposerDraftSnapshot,
  ComposerMention,
  PluginComposerApi,
} from "../app-contract.js";
import type { ComposerHandleTarget } from "./composer-handle.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function parseComposerMention(input: unknown): ComposerMention | null {
  if (!isRecord(input)) return null;
  const { from, to, label, kind } = input;
  if (
    !isNonNegativeInt(from) ||
    !isNonNegativeInt(to) ||
    typeof label !== "string"
  ) {
    return null;
  }
  switch (kind) {
    case "thread": {
      if (typeof input.threadId !== "string") return null;
      if (
        input.projectId !== undefined &&
        typeof input.projectId !== "string"
      ) {
        return null;
      }
      return input.projectId === undefined
        ? { from, to, label, kind, threadId: input.threadId }
        : {
            from,
            to,
            label,
            kind,
            threadId: input.threadId,
            projectId: input.projectId,
          };
    }
    case "project": {
      if (typeof input.projectId !== "string") return null;
      return { from, to, label, kind, projectId: input.projectId };
    }
    case "section": {
      if (typeof input.sectionId !== "string") return null;
      return { from, to, label, kind, sectionId: input.sectionId };
    }
    case "path": {
      if (
        typeof input.path !== "string" ||
        (input.source !== "workspace" && input.source !== "thread-storage") ||
        (input.entryKind !== "file" && input.entryKind !== "directory")
      ) {
        return null;
      }
      return {
        from,
        to,
        label,
        kind,
        path: input.path,
        source: input.source,
        entryKind: input.entryKind,
      };
    }
    case "command": {
      if (
        (input.trigger !== "/" && input.trigger !== "$") ||
        typeof input.name !== "string" ||
        (input.source !== "skill" && input.source !== "command") ||
        (input.origin !== "builtin" &&
          input.origin !== "project" &&
          input.origin !== "user") ||
        (input.argumentHint !== null && typeof input.argumentHint !== "string")
      ) {
        return null;
      }
      return {
        from,
        to,
        label,
        kind,
        trigger: input.trigger,
        name: input.name,
        source: input.source,
        origin: input.origin,
        argumentHint: input.argumentHint,
      };
    }
    case "attachment": {
      if (typeof input.path !== "string") return null;
      return { from, to, label, kind, path: input.path };
    }
    case "plugin": {
      if (
        typeof input.pluginId !== "string" ||
        typeof input.provider !== "string" ||
        input.provider.length === 0 ||
        input.provider.includes(":") ||
        typeof input.id !== "string" ||
        (input.icon !== undefined &&
          input.icon !== null &&
          typeof input.icon !== "string")
      ) {
        return null;
      }
      return input.icon === undefined
        ? {
            from,
            to,
            label,
            kind,
            pluginId: input.pluginId,
            provider: input.provider,
            id: input.id,
          }
        : {
            from,
            to,
            label,
            kind,
            pluginId: input.pluginId,
            provider: input.provider,
            id: input.id,
            icon: input.icon,
          };
    }
    default:
      return null;
  }
}

function parseComposerAttachment(input: unknown): ComposerAttachment | null {
  if (!isRecord(input)) return null;
  const { type, path, name, mimeType, sizeBytes, hostId, sourceProjectId } =
    input;
  if (
    (type !== "localImage" && type !== "localFile") ||
    typeof path !== "string" ||
    path.length === 0 ||
    typeof name !== "string" ||
    (mimeType !== undefined && typeof mimeType !== "string") ||
    (sizeBytes !== undefined &&
      (typeof sizeBytes !== "number" ||
        !Number.isFinite(sizeBytes) ||
        sizeBytes < 0))
  ) {
    return null;
  }
  const attachmentType: "localImage" | "localFile" = type;
  const base = {
    type: attachmentType,
    path,
    name,
    ...(mimeType !== undefined ? { mimeType } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
  if (hostId !== undefined) {
    if (
      typeof hostId !== "string" ||
      hostId.length === 0 ||
      sourceProjectId !== undefined
    ) {
      return null;
    }
    return { ...base, hostId };
  }
  if (sourceProjectId !== undefined) {
    if (typeof sourceProjectId !== "string" || sourceProjectId.length === 0) {
      return null;
    }
    return { ...base, sourceProjectId };
  }
  return base;
}

function parseComposerDraftReplacement(
  input: unknown,
): ComposerDraftReplacement | null {
  if (!isRecord(input)) return null;
  if (typeof input.text !== "string" || !Array.isArray(input.mentions)) {
    return null;
  }
  const mentions: ComposerMention[] = [];
  for (const item of input.mentions) {
    const parsed = parseComposerMention(item);
    if (parsed === null) return null;
    mentions.push(parsed);
  }
  let attachments: ComposerAttachment[] | undefined;
  if (input.attachments !== undefined) {
    if (!Array.isArray(input.attachments)) return null;
    attachments = [];
    for (const item of input.attachments) {
      const parsed = parseComposerAttachment(item);
      if (parsed === null) return null;
      attachments.push(parsed);
    }
  }
  let end = 0;
  for (const mention of [...mentions].sort((a, b) => a.from - b.from)) {
    if (
      mention.from < end ||
      mention.to <= mention.from ||
      mention.to > input.text.length
    ) {
      return null;
    }
    end = mention.to;
  }
  return attachments === undefined
    ? { text: input.text, mentions }
    : { text: input.text, mentions, attachments };
}

type DraftTarget = Pick<
  ComposerHandleTarget,
  "getDraft" | "setDraft" | "isAvailable" | "focus"
>;

export function createComposerDraftActions(
  target: () => DraftTarget,
): Pick<PluginComposerApi, "draft" | "replace" | "focus"> {
  let cached: {
    content: ComposerDraftSnapshot;
    snapshot: ComposerDraftSnapshot;
  } | null = null;
  const snapshotOf = (current: DraftTarget): ComposerDraftSnapshot => {
    const content = current.getDraft();
    if (cached?.content === content) return cached.snapshot;
    const snapshot = Object.freeze({
      text: content.text,
      mentions: Object.freeze(
        content.mentions.map((mention) => Object.freeze({ ...mention })),
      ),
      attachments: Object.freeze(
        content.attachments.map((attachment) =>
          Object.freeze({ ...attachment }),
        ),
      ),
    });
    cached = { content, snapshot };
    return snapshot;
  };
  const requireAvailable = (current: DraftTarget) => {
    if (!current.isAvailable())
      throw new Error("This composer is no longer available.");
  };
  return {
    get draft() {
      return snapshotOf(target());
    },
    replace(next) {
      const current = target();
      requireAvailable(current);
      const snapshot = snapshotOf(current);
      const result = typeof next === "function" ? next(snapshot) : next;
      requireAvailable(current);
      if (result === snapshot) return;
      const parsed = parseComposerDraftReplacement(result);
      if (parsed === null)
        throw new Error(
          "Invalid composer draft: text, mention ranges, or attachments are invalid.",
        );
      current.setDraft(parsed);
    },
    focus() {
      const current = target();
      requireAvailable(current);
      current.focus();
    },
  };
}
