import { useMemo } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { isRawThreadId } from "@bb/domain/thread-ids";
import type { PromptMentionResource, PromptTextMention } from "@bb/domain";
import type { PromptDraftState } from "@bb/client-core";
import {
  resolveSerializedPromptMentions,
  useSidebarThreadTitleMentionResources,
} from "@/components/thread/ThreadTitleMentions";
import { sdk } from "@/lib/sdk";
import { resolveThreadMentionsInBatches } from "@/lib/thread-links";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";

export type InitialPromptSeed =
  | string
  | { text: string; mentions: PromptTextMention[] };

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

function parsePromptMentionResource(
  input: unknown,
): PromptMentionResource | null {
  if (!isRecord(input)) return null;
  const record =
    input.kind === "folder" && typeof input.folderId === "string"
      ? { ...input, kind: "section", sectionId: input.folderId }
      : input;
  if (typeof record.label !== "string") return null;
  switch (record.kind) {
    case "thread": {
      if (typeof record.threadId !== "string") return null;
      if (
        record.projectId !== undefined &&
        typeof record.projectId !== "string"
      ) {
        return null;
      }
      return record.projectId === undefined
        ? { kind: "thread", threadId: record.threadId, label: record.label }
        : {
            kind: "thread",
            threadId: record.threadId,
            projectId: record.projectId,
            label: record.label,
          };
    }
    case "project": {
      if (typeof record.projectId !== "string") return null;
      return {
        kind: "project",
        projectId: record.projectId,
        label: record.label,
      };
    }
    case "section": {
      if (typeof record.sectionId !== "string") return null;
      return {
        kind: "section",
        sectionId: record.sectionId,
        label: record.label,
      };
    }
    case "path": {
      if (
        (record.source !== "workspace" && record.source !== "thread-storage") ||
        (record.entryKind !== "file" && record.entryKind !== "directory") ||
        typeof record.path !== "string"
      ) {
        return null;
      }
      return {
        kind: "path",
        source: record.source,
        entryKind: record.entryKind,
        path: record.path,
        label: record.label,
      };
    }
    case "command": {
      if (
        (record.trigger !== "/" && record.trigger !== "$") ||
        typeof record.name !== "string" ||
        (record.source !== "skill" && record.source !== "command") ||
        (record.origin !== "builtin" &&
          record.origin !== "project" &&
          record.origin !== "user") ||
        (record.argumentHint !== null &&
          typeof record.argumentHint !== "string")
      ) {
        return null;
      }
      return {
        kind: "command",
        trigger: record.trigger,
        name: record.name,
        source: record.source,
        origin: record.origin,
        label: record.label,
        argumentHint: record.argumentHint,
      };
    }
    case "plugin": {
      if (
        typeof record.pluginId !== "string" ||
        typeof record.itemId !== "string" ||
        (record.icon !== undefined &&
          record.icon !== null &&
          typeof record.icon !== "string")
      ) {
        return null;
      }
      return record.icon === undefined
        ? {
            kind: "plugin",
            pluginId: record.pluginId,
            itemId: record.itemId,
            label: record.label,
          }
        : {
            kind: "plugin",
            pluginId: record.pluginId,
            icon: record.icon,
            itemId: record.itemId,
            label: record.label,
          };
    }
    case "attachment": {
      if (typeof record.path !== "string") return null;
      return {
        kind: "attachment",
        path: record.path,
        label: record.label,
      };
    }
    default:
      return null;
  }
}

function parsePromptTextMention(input: unknown): PromptTextMention | null {
  if (!isRecord(input)) return null;
  if (!isNonNegativeInt(input.start) || !isNonNegativeInt(input.end)) {
    return null;
  }
  const resource = parsePromptMentionResource(input.resource);
  if (resource === null) return null;
  return { start: input.start, end: input.end, resource };
}

function parseInitialPromptSeed(input: unknown): InitialPromptSeed | null {
  if (typeof input === "string") {
    return input.length > 0 ? input : null;
  }
  if (!isRecord(input)) return null;
  if (
    typeof input.text !== "string" ||
    input.text.length === 0 ||
    !Array.isArray(input.mentions)
  ) {
    return null;
  }
  const mentions: PromptTextMention[] = [];
  for (const item of input.mentions) {
    const parsed = parsePromptTextMention(item);
    if (parsed === null) return null;
    mentions.push(parsed);
  }
  return { text: input.text, mentions };
}

export const initialPromptSeedSchema = {
  safeParse(
    input: unknown,
  ): { success: true; data: InitialPromptSeed } | { success: false } {
    const data = parseInitialPromptSeed(input);
    return data === null ? { success: false } : { success: true, data };
  },
};

export async function resolveInitialPromptDraft(
  draft: PromptDraftState,
  resolveMentions: typeof sdk.threads.resolveMentions,
  signal: AbortSignal,
): Promise<PromptDraftState> {
  const threadIds = [
    ...new Set(
      draft.mentions.flatMap(({ resource }) =>
        resource.kind === "thread" &&
        resource.projectId === undefined &&
        isRawThreadId(resource.threadId)
          ? [resource.threadId]
          : [],
      ),
    ),
  ];
  if (threadIds.length === 0) return draft;
  const resolvedById = new Map<string, { projectId: string; label: string }>();
  const unavailableIds = new Set<string>();
  await resolveThreadMentionsInBatches(
    threadIds,
    (batch) => resolveMentions({ threadIds: batch, signal }),
    signal,
    ({ threadIds: batch, threads }) => {
      for (const thread of threads) resolvedById.set(thread.threadId, thread);
      for (const id of batch) if (!resolvedById.has(id)) unavailableIds.add(id);
    },
  );
  if (signal.aborted) return draft;
  return {
    ...draft,
    mentions: draft.mentions.map((mention) => {
      const { resource } = mention;
      if (resource.kind !== "thread") return mention;
      const resolved = resolvedById.get(resource.threadId);
      if (resolved !== undefined) {
        return {
          ...mention,
          resource: {
            ...resource,
            projectId: resolved.projectId,
            label: resolved.label,
          },
        };
      }
      return unavailableIds.has(resource.threadId)
        ? { ...mention, resource: { ...resource, label: "Unavailable thread" } }
        : mention;
    }),
  };
}

interface InitialPromptDraftQueryOptionsArgs {
  seed: InitialPromptSeed | null;
  navigationPending: boolean;
  draft: PromptDraftState;
  resolveMentions: typeof sdk.threads.resolveMentions;
}

export function initialPromptDraftQueryOptions({
  seed,
  navigationPending,
  draft,
  resolveMentions,
}: InitialPromptDraftQueryOptionsArgs) {
  const serialized = typeof seed === "string";
  return queryOptions({
    queryKey: ["initial-prompt-draft", serialized, draft],
    queryFn: ({ signal }) =>
      serialized
        ? resolveInitialPromptDraft(draft, resolveMentions, signal)
        : draft,
    enabled: seed !== null && (!serialized || !navigationPending),
    staleTime: Infinity,
  });
}

export function useInitialPromptDraft(
  seed: InitialPromptSeed | null,
): PromptDraftState | undefined {
  const text = typeof seed === "string" ? seed : null;
  const navigation = useSidebarNavigation({ enabled: text !== null });
  const resources = useSidebarThreadTitleMentionResources(navigation.data);
  const draft = useMemo<PromptDraftState>(
    () =>
      seed === null || typeof seed === "string"
        ? {
            text: seed ?? "",
            mentions: resolveSerializedPromptMentions(seed ?? "", resources),
            attachments: [],
          }
        : { text: seed.text, mentions: seed.mentions, attachments: [] },
    [resources, seed],
  );
  return useQuery(
    initialPromptDraftQueryOptions({
      seed,
      navigationPending: navigation.isPending,
      draft,
      resolveMentions: (args) => sdk.threads.resolveMentions(args),
    }),
  ).data;
}
