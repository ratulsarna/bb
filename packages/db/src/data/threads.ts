import {
  prepareCachedQuery,
  prepareCachedQueryVariant,
} from "../connection.js";
import { markThreadPruningPolicyWork } from "./thread-pruning-work.js";
import { copyProjectAttachmentOwnership } from "./project-attachments.js";
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  placeholder,
  sql,
  type SQL,
} from "drizzle-orm";
import type {
  EnvironmentHostLifecycle,
  EnvironmentStatus,
  JsonObject,
  ReasoningLevel,
  ThreadChangeKind,
  ThreadFailureKind,
  ThreadOriginKind,
  ThreadParentNotifications,
  ThreadSearchSourceKind,
  ThreadStatus,
  ThreadVisibility,
} from "@bb/domain";
import {
  resolveEnvironmentHostLifecycle,
  threadSearchSourceKindSchema,
} from "@bb/domain";
import type { DbConnection, DbTransaction } from "../connection.js";
import type { DbQueryConnection } from "../connection.js";
import type { DbNotifier } from "../notifier.js";
import {
  environments,
  events,
  hosts,
  pendingInteractions,
  projects,
  terminalSessions,
  threadPurges,
  threadSearchSegments,
  threads,
} from "../schema.js";
import { createThreadId } from "../ids.js";
import { NON_TERMINAL_SESSION_STATUSES } from "./terminal-sessions.js";
import { createOrderKeyBetween } from "./order-keys.js";
import { insertThreadPluginMetadata } from "./thread-plugin-metadata.js";

type ThreadWriteConnection = DbConnection | DbTransaction;

export const THREAD_SEARCH_LIMIT_PER_GROUP_DEFAULT = 20;
export const THREAD_SEARCH_LIMIT_PER_GROUP_MAX = 50;

const THREAD_SEARCH_MESSAGE_MATCHES_PER_THREAD = 1;
export const THREAD_SEARCH_COUNTED_MATCHES_MAX = 100;
export const THREAD_SEARCH_RARE_SEGMENT_MAX = 1000;
const THREAD_SEARCH_QUERY_TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const THREAD_SEARCH_HIGHLIGHT_RANGE_LIMIT = 8;
const THREAD_SEARCH_SNIPPET_MAX_CHARS = 160;
const THREAD_SEARCH_SNIPPET_LEAD_CHARS = 40;
const THREAD_SEARCH_SNIPPET_ELLIPSIS = "…";

type ThreadWhere = SQL | undefined;

function nonDeletedThreads(...where: ThreadWhere[]): ThreadWhere {
  return and(...where, isNull(threads.deletedAt));
}

export const liveThread = and(
  isNull(threads.archivedAt),
  isNull(threads.deletedAt),
);

export const threadHoldsEnvironment = or(
  liveThread,
  inArray(threads.status, ["stopping", "active"]),
);

function liveThreads(...where: ThreadWhere[]): ThreadWhere {
  return and(...where, liveThread);
}

export interface ThreadSearchHighlightRange {
  start: number;
  end: number;
}

export interface ThreadSearchMatch {
  sourceKind: ThreadSearchSourceKind;
  text: string;
  highlightRanges: ThreadSearchHighlightRange[];
  sourceSeq: number | null;
}

export interface ThreadSearchResult {
  thread: ThreadWithPendingInteractionState;
  matches: ThreadSearchMatch[];
}

export interface ThreadSearchResultGroup {
  total: number;
  totalCapped: boolean;
  results: ThreadSearchResult[];
}

export interface ThreadSearchResults {
  active: ThreadSearchResultGroup;
  archived: ThreadSearchResultGroup;
}

export interface SearchThreadsWithPendingInteractionStateArgs {
  query: string;
  limitPerGroup: number;
}

export interface UpsertThreadTitleSearchSegmentsArgs {
  threadId: string;
  title: string | null;
  titleFallback: string | null;
  updatedAt?: number;
}

export interface UpsertThreadSearchSegmentInput {
  threadId: string;
  sourceKind: ThreadSearchSourceKind;
  sourceKey: string;
  sourceSeq: number | null;
  text: string;
}

export interface UpsertThreadSearchSegmentsArgs {
  segments: readonly UpsertThreadSearchSegmentInput[];
  updatedAt?: number;
}

interface UpsertThreadSearchSegmentArgs extends UpsertThreadSearchSegmentInput {
  id: string;
  updatedAt: number;
}

interface ListThreadSearchMatchRowsArgs {
  limitPerGroup: number;
  tokens: readonly string[];
}

interface ThreadSearchMatchRow {
  archived: number;
  segmentOrder: number;
  sourceKind: string;
  sourceSeq: number | null;
  text: string;
  threadId: string;
  threadOrder: number;
  total: number;
}

interface HydrateThreadSearchGroupArgs {
  rows: readonly ThreadSearchMatchRow[];
  tokens: readonly string[];
}

interface ThreadSearchSnippet {
  highlightRanges: ThreadSearchHighlightRange[];
  text: string;
}

function buildThreadSearchSegmentId(args: {
  threadId: string;
  sourceKind: ThreadSearchSourceKind;
  sourceKey: string;
}): string {
  return `${args.threadId}:${args.sourceKind}:${args.sourceKey}`;
}

const prepareDeleteThreadSearchSegmentById = (db: DbQueryConnection) =>
  db
    .delete(threadSearchSegments)
    .where(eq(threadSearchSegments.id, placeholder("id")))
    .prepare();

function deleteThreadSearchSegmentById(
  db: ThreadWriteConnection,
  id: string,
): void {
  prepareCachedQuery(db, prepareDeleteThreadSearchSegmentById).run({ id });
}

const prepareUpsertThreadSearchSegment = (db: DbQueryConnection) =>
  db
    .insert(threadSearchSegments)
    .values({
      id: placeholder("id"),
      threadId: placeholder("threadId"),
      sourceKind: placeholder("sourceKind"),
      sourceKey: placeholder("sourceKey"),
      sourceSeq: placeholder("sourceSeq"),
      text: placeholder("text"),
      createdAt: placeholder("updatedAt"),
      updatedAt: placeholder("updatedAt"),
    })
    .onConflictDoUpdate({
      target: threadSearchSegments.id,
      set: {
        sourceKind: sql`${placeholder("sourceKind")}`,
        sourceKey: sql`${placeholder("sourceKey")}`,
        sourceSeq: sql`${placeholder("sourceSeq")}`,
        text: sql`${placeholder("text")}`,
        updatedAt: sql`${placeholder("updatedAt")}`,
      },
    })
    .prepare();

function upsertThreadSearchSegment(
  db: ThreadWriteConnection,
  args: UpsertThreadSearchSegmentArgs,
): void {
  const searchableText = args.text.trim();
  if (searchableText.length === 0) {
    deleteThreadSearchSegmentById(db, args.id);
    return;
  }

  prepareCachedQuery(db, prepareUpsertThreadSearchSegment).run({
    ...args,
    text: searchableText,
  });
}

export function upsertThreadSearchSegments(
  db: ThreadWriteConnection,
  args: UpsertThreadSearchSegmentsArgs,
): void {
  const updatedAt = args.updatedAt ?? Date.now();
  for (const segment of args.segments) {
    upsertThreadSearchSegment(db, {
      ...segment,
      id: buildThreadSearchSegmentId(segment),
      updatedAt,
    });
  }
}

export function upsertThreadSearchSegmentBatch(
  db: ThreadWriteConnection,
  args: {
    segments: readonly UpsertThreadSearchSegmentInput[];
    updatedAt: number;
  },
): void {
  const segments = args.segments.flatMap((segment) => {
    const text = segment.text.trim();
    return text.length === 0
      ? []
      : [
          {
            id: buildThreadSearchSegmentId(segment),
            sourceKey: segment.sourceKey,
            sourceKind: segment.sourceKind,
            sourceSeq: segment.sourceSeq,
            text,
            threadId: segment.threadId,
          },
        ];
  });
  if (segments.length === 0) {
    return;
  }
  db.run(sql`INSERT INTO thread_search_segments
    (id, thread_id, source_kind, source_key, source_seq, text, created_at, updated_at)
    SELECT
      segment.value ->> '$.id',
      segment.value ->> '$.threadId',
      segment.value ->> '$.sourceKind',
      segment.value ->> '$.sourceKey',
      segment.value ->> '$.sourceSeq',
      segment.value ->> '$.text',
      ${args.updatedAt},
      ${args.updatedAt}
    FROM json_each(${JSON.stringify(segments)}) AS segment
    WHERE true
    ORDER BY segment.key
    ON CONFLICT (id) DO UPDATE SET
      source_kind = excluded.source_kind,
      source_key = excluded.source_key,
      source_seq = excluded.source_seq,
      text = excluded.text,
      updated_at = excluded.updated_at`);
}

function upsertThreadTitleSearchSegments(
  db: ThreadWriteConnection,
  args: UpsertThreadTitleSearchSegmentsArgs,
): void {
  upsertThreadSearchSegments(db, {
    updatedAt: args.updatedAt,
    segments: [
      {
        threadId: args.threadId,
        sourceKind: "title",
        sourceKey: "title",
        sourceSeq: null,
        text: args.title ?? "",
      },
      {
        threadId: args.threadId,
        sourceKind: "title_fallback",
        sourceKey: "title_fallback",
        sourceSeq: null,
        text: args.titleFallback ?? "",
      },
    ],
  });
}

export interface CreateThreadInput {
  projectId: string;
  createdByUserId: string;
  environmentId?: string | null;
  providerId: string;
  title?: string | null;
  titleFallback?: string | null;
  sectionId?: string | null;
  pinned?: boolean;
  status?: ThreadStatus;
  parentThreadId?: string | null;
  lifecycleOwnerThreadId?: string | null;
  sourceThreadId?: string | null;
  originKind?: ThreadOriginKind | null;
  originPluginId?: string | null;
  pluginMetadata?: { pluginId: string; metadata: JsonObject } | null;
  startupContext?: string;
  visibility?: ThreadVisibility;
  parentNotifications?: ThreadParentNotifications;
}

export class InvalidLifecycleOwnerError extends Error {
  constructor() {
    super("lifecycleOwnerThreadId must reference a live thread");
    this.name = "InvalidLifecycleOwnerError";
  }
}

export function createThread(
  db: DbConnection,
  notifier: DbNotifier,
  input: CreateThreadInput,
) {
  const visibility = input.visibility ?? "visible";
  const now = Date.now();
  const id = createThreadId();
  const originKind = input.originKind ?? null;
  const thread = db.transaction(
    (tx) => {
      if (input.lifecycleOwnerThreadId) {
        const owner = tx
          .select({ id: threads.id })
          .from(threads)
          .innerJoin(projects, eq(projects.id, threads.projectId))
          .where(
            and(
              eq(threads.id, input.lifecycleOwnerThreadId),
              liveThread,
              isNull(projects.deletedAt),
            ),
          )
          .get();
        if (!owner) {
          throw new InvalidLifecycleOwnerError();
        }
      }
      const createdThread = tx
        .insert(threads)
        .values({
          id,
          projectId: input.projectId,
          environmentId: input.environmentId ?? null,
          providerId: input.providerId,
          title: input.title ?? null,
          titleFallback: input.titleFallback ?? null,
          sectionId: input.sectionId ?? null,
          pinnedAt: input.pinned ? now : null,
          pinSortKey: input.pinned
            ? createOrderKeyBetween({
                previousKey: null,
                nextKey: getFirstPinnedThread(tx)?.pinSortKey ?? null,
              })
            : null,
          status: input.status ?? "starting",
          statusChangedAt: now,
          startupContext: input.startupContext ?? null,
          parentThreadId:
            originKind === null ? (input.parentThreadId ?? null) : null,
          sourceThreadId:
            input.sourceThreadId ??
            (originKind === null ? null : (input.parentThreadId ?? null)),
          lifecycleOwnerThreadId: input.lifecycleOwnerThreadId ?? null,
          originKind,
          originPluginId: input.originPluginId ?? null,
          createdByUserId: input.createdByUserId,
          visibility,
          parentNotifications: input.parentNotifications ?? "auto",
          lastReadAt: now,
          latestAttentionAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (
        createdThread.originKind === "fork" &&
        createdThread.sourceThreadId !== null
      ) {
        copyProjectAttachmentOwnership(
          tx,
          createdThread.sourceThreadId,
          createdThread.id,
        );
      }
      upsertThreadTitleSearchSegments(tx, {
        threadId: createdThread.id,
        title: createdThread.title,
        titleFallback: createdThread.titleFallback,
        updatedAt: now,
      });
      if (
        input.pluginMetadata !== undefined &&
        input.pluginMetadata !== null &&
        Object.keys(input.pluginMetadata.metadata).length > 0
      ) {
        insertThreadPluginMetadata(tx, {
          threadId: createdThread.id,
          pluginId: input.pluginMetadata.pluginId,
          metadata: input.pluginMetadata.metadata,
        });
      }
      return createdThread;
    },
    { behavior: "immediate" },
  );
  notifier.notifyThread(id, ["thread-created"], {
    projectId: input.projectId,
  });
  notifier.notifyProject(input.projectId, ["threads-changed"]);
  return thread;
}

const prepareGetThread = (db: DbQueryConnection) =>
  db
    .select()
    .from(threads)
    .where(eq(threads.id, placeholder("id")))
    .prepare();

export function getThread(db: ThreadWriteConnection, id: string) {
  return prepareCachedQuery(db, prepareGetThread).get({ id }) ?? null;
}

const prepareGetThreadFailureKind = (db: DbQueryConnection) =>
  db
    .select({ failureKind: threads.failureKind })
    .from(threads)
    .where(eq(threads.id, placeholder("id")))
    .prepare();

export function getThreadFailureKind(
  db: DbQueryConnection,
  id: string,
): ThreadFailureKind | null {
  return (
    prepareCachedQuery(db, prepareGetThreadFailureKind).get({ id })
      ?.failureKind ?? null
  );
}

export interface ThreadMentionRow {
  id: string;
  projectId: string;
  title: string | null;
  titleFallback: string | null;
}

export function listThreadMentionRowsByIds(
  db: DbQueryConnection,
  threadIds: readonly string[],
): ThreadMentionRow[] {
  if (threadIds.length === 0) {
    return [];
  }
  return db
    .select({
      id: threads.id,
      projectId: threads.projectId,
      title: threads.title,
      titleFallback: threads.titleFallback,
    })
    .from(threads)
    .innerJoin(projects, eq(projects.id, threads.projectId))
    .where(
      and(
        inArray(threads.id, [...threadIds]),
        isNull(threads.deletedAt),
        isNull(projects.deletedAt),
      ),
    )
    .all();
}

export interface ListThreadsOptions {
  projectId?: string;
  environmentId?: string;
  hostId?: string;
  archived?: boolean;
  sectionId?: string;
  unsectioned?: boolean;
  parentThreadId?: string;
  hasParent?: boolean;
  sourceThreadId?: string;
  originKind?: ThreadOriginKind;
  originPluginId?: string;
  threadIds?: readonly string[];
  limit?: number;
  offset?: number;
  includeHidden?: boolean;
}

type ThreadRow = typeof threads.$inferSelect;

export interface ListThreadsForProjectsOptions {
  projectIds: readonly string[];
  archived?: boolean;
}

export interface PinThreadArgs {
  pinnedAt?: number;
  threadId: string;
}

export interface UnpinThreadArgs {
  threadId: string;
}

export interface ReorderPinnedThreadArgs {
  db: DbConnection;
  nextThreadId: string | null;
  notifier: DbNotifier;
  previousThreadId: string | null;
  threadId: string;
}

interface ResolvePinnedThreadNeighborArgs {
  movedThreadId: string;
  neighborThreadId: string | null;
  pinnedThreads: readonly ThreadRow[];
}

interface PinThreadMutationResult {
  changed: boolean;
  thread: ThreadRow;
}

type PinnedThreadRootCandidate = Pick<ThreadRow, "id" | "parentThreadId">;

interface FilterVisiblePinnedThreadRootsArgs<
  TThread extends PinnedThreadRootCandidate,
> {
  pinnedThreads: readonly TThread[];
}

export interface ReorderPinnedThreadSuccess {
  kind: "reordered";
  threads: ThreadRow[];
}

export interface ReorderPinnedThreadUnchanged {
  kind: "unchanged";
  threads: ThreadRow[];
}

export interface ReorderPinnedThreadNotFound {
  kind: "not_found";
}

export interface ReorderPinnedThreadNotPinned {
  kind: "not_pinned";
}

export interface ReorderPinnedThreadStaleNeighbor {
  kind: "stale_neighbor";
}

export interface ReorderPinnedThreadInvalidNeighborOrder {
  kind: "invalid_neighbor_order";
}

export type ReorderPinnedThreadResult =
  | ReorderPinnedThreadSuccess
  | ReorderPinnedThreadUnchanged
  | ReorderPinnedThreadNotFound
  | ReorderPinnedThreadNotPinned
  | ReorderPinnedThreadStaleNeighbor
  | ReorderPinnedThreadInvalidNeighborOrder;

function pinnedThreadWhere() {
  return nonDeletedThreads(
    eq(threads.visibility, "visible"),
    isNotNull(threads.pinnedAt),
    isNotNull(threads.pinSortKey),
  );
}

function getFirstPinnedThread(db: DbQueryConnection): ThreadRow | null {
  return (
    db
      .select()
      .from(threads)
      .where(pinnedThreadWhere())
      .orderBy(asc(threads.pinSortKey), asc(threads.id))
      .limit(1)
      .get() ?? null
  );
}

function filterVisiblePinnedThreadRoots<
  TThread extends PinnedThreadRootCandidate,
>({ pinnedThreads }: FilterVisiblePinnedThreadRootsArgs<TThread>): TThread[] {
  const pinnedThreadIds = new Set(pinnedThreads.map((thread) => thread.id));
  return pinnedThreads.filter(
    (thread) =>
      thread.parentThreadId === null ||
      !pinnedThreadIds.has(thread.parentThreadId),
  );
}

export function listActiveVisiblePinnedThreadRoots(
  db: DbQueryConnection,
): ThreadRow[] {
  const pinnedThreads = db
    .select()
    .from(threads)
    .where(liveThreads(pinnedThreadWhere()))
    .orderBy(asc(threads.pinSortKey), asc(threads.id))
    .all();

  return filterVisiblePinnedThreadRoots({ pinnedThreads });
}

function threadWithPendingInteractionBaseQuery(db: DbQueryConnection) {
  return db
    .select({
      ...getTableColumns(threads),
      environmentBranchName: environments.branchName,
      environmentHostId: environments.hostId,
      environmentIsWorktree: environments.isWorktree,
      environmentName: environments.name,
      environmentPath: environments.path,
      environmentStatus: environments.status,
      environmentHostDestroyedAt: hosts.destroyedAt,
      environmentHostPhase: hosts.phase,
      environmentHostTeardownStatus: hosts.teardownStatus,
      environmentProviderId: environments.environmentProviderId,
      hasPendingInteraction: sql<number>`EXISTS (SELECT 1 FROM ${pendingInteractions} WHERE ${pendingInteractions.threadId} = ${threads.id} AND ${pendingInteractions.status} = 'pending')`,
    })
    .from(threads)
    .leftJoin(environments, eq(threads.environmentId, environments.id))
    .leftJoin(hosts, eq(environments.hostId, hosts.id));
}

export function listActiveVisiblePinnedThreadRootsWithPendingInteractionState(
  db: DbConnection,
): ThreadWithPendingInteractionState[] {
  const pinnedThreads = threadWithPendingInteractionBaseQuery(db)
    .where(liveThreads(pinnedThreadWhere()))
    .orderBy(asc(threads.pinSortKey), asc(threads.id))
    .all()
    .map(toThreadWithPendingInteractionState);

  return filterVisiblePinnedThreadRoots({ pinnedThreads });
}

function resolvePinnedThreadNeighbor(
  args: ResolvePinnedThreadNeighborArgs,
): ThreadRow | null | false {
  if (args.neighborThreadId === null) {
    return null;
  }
  if (args.neighborThreadId === args.movedThreadId) {
    return false;
  }

  return (
    args.pinnedThreads.find((thread) => thread.id === args.neighborThreadId) ??
    false
  );
}

export interface ThreadWithPendingInteractionState extends ThreadRow {
  environmentBranchName: string | null;
  environmentHostId: string | null;
  environmentIsWorktree: boolean | null;
  environmentName: string | null;
  environmentPath: string | null;
  environmentStatus: EnvironmentStatus | null;
  environmentHostLifecycle: EnvironmentHostLifecycle | null;
  environmentProviderId: string | null;
  hasPendingInteraction: boolean;
}

interface ThreadWithPendingInteractionStateRow extends ThreadRow {
  environmentBranchName: string | null;
  environmentHostId: string | null;
  environmentIsWorktree: boolean | null;
  environmentName: string | null;
  environmentPath: string | null;
  environmentStatus: EnvironmentStatus | null;
  environmentHostDestroyedAt: number | null;
  environmentHostPhase: string | null;
  environmentHostTeardownStatus: string | null;
  environmentProviderId: string | null;
  hasPendingInteraction: number;
}

export interface ListLiveThreadsInEnvironmentArgs {
  environmentId: string;
}

export interface CountNonDeletedAssignedChildThreadsArgs {
  parentThreadId: string;
}

export interface ListNonDeletedHiddenSourceThreadsArgs {
  sourceThreadId: string;
}

export interface ListUnarchivedAssignedChildThreadsArgs {
  parentThreadId: string;
}

export interface ListNonDeletedChildThreadsArgs {
  parentThreadId: string;
}

export interface MarkThreadDeletedArgs {
  deletedAt?: number;
  threadId: string;
}

export interface ListThreadEnvironmentAssignmentsOnHostArgs {
  hostId: string;
  threadIds: readonly string[];
}

export interface ListRuntimeHostThreadIdsArgs {
  hostId: string;
}

export interface ListActiveHostThreadsArgs {
  hostId: string;
}

export interface ThreadEnvironmentAssignmentRow {
  environmentId: string;
  threadId: string;
}

interface ListThreadsShape {
  archived: "any" | "archived" | "unarchived";
  hasEnvironmentId: boolean;
  hasHostId: boolean;
  hasLimit: boolean;
  hasOffset: boolean;
  hasOriginKind: boolean;
  hasOriginPluginId: boolean;
  hasParent: "any" | "yes" | "no";
  hasParentThreadId: boolean;
  hasProjectId: boolean;
  hasSectionId: boolean;
  hasSourceThreadId: boolean;
  hasThreadIds: boolean;
  includeHidden: boolean;
  unsectioned: boolean;
}

function listThreadsShape(options: ListThreadsOptions): ListThreadsShape {
  return {
    archived:
      options.archived === true
        ? "archived"
        : options.archived === false
          ? "unarchived"
          : "any",
    hasEnvironmentId: Boolean(options.environmentId),
    hasHostId: Boolean(options.hostId),
    hasLimit: options.limit !== undefined,
    hasOffset: options.offset !== undefined,
    hasOriginKind: Boolean(options.originKind),
    hasOriginPluginId: Boolean(options.originPluginId),
    hasParent:
      options.hasParent === true
        ? "yes"
        : options.hasParent === false
          ? "no"
          : "any",
    hasParentThreadId: Boolean(options.parentThreadId),
    hasProjectId: Boolean(options.projectId),
    hasSectionId: Boolean(options.sectionId),
    hasSourceThreadId: Boolean(options.sourceThreadId),
    hasThreadIds: options.threadIds !== undefined,
    includeHidden: options.includeHidden === true,
    unsectioned: options.unsectioned === true,
  };
}

function listThreadsShapeKey(shape: ListThreadsShape): string {
  return Object.entries(shape)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(":");
}

function buildListThreadsFilters(shape: ListThreadsShape) {
  return [
    shape.hasProjectId
      ? eq(threads.projectId, placeholder("projectId"))
      : undefined,
    shape.hasEnvironmentId
      ? eq(threads.environmentId, placeholder("environmentId"))
      : undefined,
    shape.hasHostId
      ? eq(environments.hostId, placeholder("hostId"))
      : undefined,
    shape.hasThreadIds
      ? sql`${threads.id} IN (SELECT value FROM json_each(${placeholder("threadIds")}))`
      : undefined,
    shape.hasSectionId
      ? eq(threads.sectionId, placeholder("sectionId"))
      : undefined,
    shape.unsectioned ? isNull(threads.sectionId) : undefined,
    nonDeletedThreads(),
    shape.includeHidden ? undefined : eq(threads.visibility, "visible"),
    shape.hasParentThreadId
      ? eq(threads.parentThreadId, placeholder("parentThreadId"))
      : undefined,
    shape.hasSourceThreadId
      ? eq(threads.sourceThreadId, placeholder("sourceThreadId"))
      : undefined,
    shape.hasOriginKind
      ? eq(threads.originKind, placeholder("originKind"))
      : undefined,
    shape.hasOriginPluginId
      ? eq(threads.originPluginId, placeholder("originPluginId"))
      : undefined,
    shape.archived === "archived"
      ? isNotNull(threads.archivedAt)
      : shape.archived === "unarchived"
        ? isNull(threads.archivedAt)
        : undefined,
    shape.hasParent === "yes"
      ? isNotNull(threads.parentThreadId)
      : shape.hasParent === "no"
        ? isNull(threads.parentThreadId)
        : undefined,
  ].filter((value) => value !== undefined);
}

function buildActiveProjectThreadOrderBy() {
  return [
    asc(threads.projectId),
    ...buildPinnedThreadOrderBy(),
    desc(threads.createdAt),
    desc(threads.id),
  ];
}

function buildPinnedThreadOrderBy() {
  return [
    asc(sql`CASE WHEN ${threads.pinnedAt} IS NOT NULL THEN 0 ELSE 1 END`),
    asc(
      sql`CASE WHEN ${threads.pinnedAt} IS NOT NULL THEN ${threads.pinSortKey} END`,
    ),
    asc(sql`CASE WHEN ${threads.pinnedAt} IS NOT NULL THEN ${threads.id} END`),
  ];
}

function buildListThreadsOrderBy(shape: ListThreadsShape) {
  if (shape.archived === "archived") {
    return [desc(threads.archivedAt), desc(threads.id)];
  }
  return buildActiveProjectThreadOrderBy();
}

function toThreadWithPendingInteractionState(
  row: ThreadWithPendingInteractionStateRow,
): ThreadWithPendingInteractionState {
  const {
    environmentBranchName,
    environmentHostId,
    environmentIsWorktree,
    environmentName,
    environmentPath,
    environmentStatus,
    environmentHostDestroyedAt,
    environmentHostPhase,
    environmentHostTeardownStatus,
    environmentProviderId,
    hasPendingInteraction,
    ...thread
  } = row;
  return {
    ...thread,
    environmentBranchName,
    environmentHostId,
    environmentIsWorktree,
    environmentName,
    environmentPath,
    environmentStatus,
    environmentHostLifecycle:
      environmentStatus === null
        ? null
        : resolveEnvironmentHostLifecycle(
            environmentHostPhase === null
              ? null
              : {
                  destroyedAt: environmentHostDestroyedAt,
                  phase: environmentHostPhase,
                  teardownStatus: environmentHostTeardownStatus,
                },
          ),
    environmentProviderId,
    hasPendingInteraction: hasPendingInteraction > 0,
  };
}

function listThreadSearchQueryTokens(query: string): string[] {
  const tokens: string[] = [];
  for (const match of query.matchAll(THREAD_SEARCH_QUERY_TOKEN_PATTERN)) {
    const token = match[0].trim();
    if (token.length > 0) {
      tokens.push(token);
    }
  }
  return tokens;
}

function quoteThreadSearchToken(token: string): string {
  return `"${token.replaceAll('"', '""')}"`;
}

function mergeHighlightRanges(
  ranges: readonly ThreadSearchHighlightRange[],
): ThreadSearchHighlightRange[] {
  const merged: ThreadSearchHighlightRange[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous === undefined || range.start > previous.end) {
      merged.push({ ...range });
      continue;
    }
    previous.end = Math.max(previous.end, range.end);
  }
  return merged.slice(0, THREAD_SEARCH_HIGHLIGHT_RANGE_LIMIT);
}

function findHighlightRanges(args: {
  text: string;
  tokens: readonly string[];
}): ThreadSearchHighlightRange[] {
  const ranges: ThreadSearchHighlightRange[] = [];
  const normalizedText = normalizeThreadSearchHighlightText(args.text);
  const uniqueTokens = [
    ...new Set(
      args.tokens
        .map((token) => normalizeThreadSearchText(token))
        .filter((token) => token.length > 0),
    ),
  ];

  for (const token of uniqueTokens) {
    let offset = 0;
    while (offset < normalizedText.text.length) {
      const start = normalizedText.text.indexOf(token, offset);
      if (start === -1) {
        break;
      }
      const end = start + token.length;
      ranges.push({
        start: normalizedText.originalStarts[start] ?? 0,
        end: normalizedText.originalEnds[end - 1] ?? args.text.length,
      });
      offset = start + token.length;
    }
  }

  return mergeHighlightRanges(
    ranges.sort(
      (left, right) => left.start - right.start || left.end - right.end,
    ),
  );
}

function normalizeThreadSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLocaleLowerCase();
}

function normalizeThreadSearchHighlightText(text: string): {
  originalEnds: number[];
  originalStarts: number[];
  text: string;
} {
  let normalizedText = "";
  const originalStarts: number[] = [];
  const originalEnds: number[] = [];

  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) {
      break;
    }
    const value = String.fromCodePoint(codePoint);
    const end = index + value.length;
    const normalizedValue = normalizeThreadSearchText(value);
    for (
      let normalizedIndex = 0;
      normalizedIndex < normalizedValue.length;
      normalizedIndex += 1
    ) {
      normalizedText += normalizedValue[normalizedIndex];
      originalStarts.push(index);
      originalEnds.push(end);
    }
    index = end;
  }

  return {
    originalEnds,
    originalStarts,
    text: normalizedText,
  };
}

function isThreadSearchTitleSourceKind(
  sourceKind: ThreadSearchSourceKind,
): boolean {
  return sourceKind === "title" || sourceKind === "title_fallback";
}

function isLowSurrogate(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdbff;
}

function buildThreadSearchSnippet(args: {
  text: string;
  tokens: readonly string[];
}): ThreadSearchSnippet {
  const highlightRanges = findHighlightRanges(args);
  const text = args.text;
  if (text.length <= THREAD_SEARCH_SNIPPET_MAX_CHARS) {
    return { highlightRanges, text };
  }

  const firstRange = highlightRanges[0];
  const anchorStart = firstRange?.start ?? 0;
  const anchorEnd = firstRange?.end ?? 0;
  let start = Math.min(
    Math.max(0, anchorStart - THREAD_SEARCH_SNIPPET_LEAD_CHARS),
    Math.max(0, text.length - THREAD_SEARCH_SNIPPET_MAX_CHARS),
  );
  let end = Math.min(text.length, start + THREAD_SEARCH_SNIPPET_MAX_CHARS);

  if (start > 0) {
    const boundary = text.slice(start, anchorStart).search(/\s/u);
    if (boundary !== -1) {
      start += boundary + 1;
    }
  }
  if (end < text.length) {
    const tailStart = Math.max(anchorEnd, start);
    const boundary = text.slice(tailStart, end).search(/\s\S*$/u);
    if (
      boundary > 0 &&
      end - (tailStart + boundary) <= THREAD_SEARCH_SNIPPET_LEAD_CHARS
    ) {
      end = tailStart + boundary;
    }
  }
  if (start > 0 && start < text.length && isLowSurrogate(text, start)) {
    start += 1;
  }
  if (end > start && end < text.length && isHighSurrogate(text, end - 1)) {
    end -= 1;
  }

  const prefix = start > 0 ? THREAD_SEARCH_SNIPPET_ELLIPSIS : "";
  const suffix = end < text.length ? THREAD_SEARCH_SNIPPET_ELLIPSIS : "";
  const rebasedRanges: ThreadSearchHighlightRange[] = [];
  for (const range of highlightRanges) {
    const rangeStart = Math.max(range.start, start) - start + prefix.length;
    const rangeEnd = Math.min(range.end, end) - start + prefix.length;
    if (rangeEnd > rangeStart) {
      rebasedRanges.push({ start: rangeStart, end: rangeEnd });
    }
  }

  return {
    highlightRanges: rebasedRanges,
    text: `${prefix}${text.slice(start, end)}${suffix}`,
  };
}

const ASCII_SEARCH_TOKEN_PATTERN = /^[a-z0-9]+$/i;
const NON_ASCII_SEARCH_TEXT_PATTERN = /[^\x00-\x7f]/;
const THREAD_SEARCH_FAST_CANDIDATE_THREADS_MAX = 250;
const THREAD_SEARCH_COMMON_TOKEN_PROBE_MAX = 4_000;
const THREAD_SEARCH_NATIVE_AND_SEGMENT_MAX = 4_000;
const THREAD_SEARCH_MAX_BITMASK_TOKENS = 30;
const THREAD_SEARCH_TITLE_BATCH_SIZE = 500;

interface VisibleSearchThreadRow {
  archived: number;
  id: string;
  title: string | null;
  updatedAt: number;
}

interface SearchSegmentRow {
  id: string;
  sourceKind: string;
  sourceSeq: number | null;
  text: string;
}

interface SearchTitleSegmentRow {
  id: string;
  sourceKind: string;
  text: string;
  threadId: string;
}

interface RankedSearchPageThread extends VisibleSearchThreadRow {
  threadOrder: number;
  titleMatch: number;
  total: number;
}

function compareBinaryDesc(left: string, right: string): number {
  if (left === right) return 0;
  return left > right ? -1 : 1;
}

function compareBinaryAsc(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function buildAsciiTokenMatchers(tokens: readonly string[]): RegExp[] | null {
  if (
    tokens.length === 0 ||
    tokens.length > THREAD_SEARCH_MAX_BITMASK_TOKENS
  ) {
    return null;
  }
  const matchers: RegExp[] = [];
  for (const token of tokens) {
    if (!ASCII_SEARCH_TOKEN_PATTERN.test(token)) {
      return null;
    }
    matchers.push(new RegExp(`(?:^|[^a-z0-9])${token}`, "i"));
  }
  return matchers;
}

function computeSegmentTokenMask(
  text: string,
  matchers: readonly RegExp[],
): number {
  let mask = 0;
  for (let index = 0; index < matchers.length; index += 1) {
    if (matchers[index]!.test(text)) {
      mask |= 1 << index;
    }
  }
  return mask;
}

const prepareThreadSearchSegmentsByThreadId = (db: DbQueryConnection) =>
  db
    .select({
      id: threadSearchSegments.id,
      sourceKind: threadSearchSegments.sourceKind,
      sourceSeq: threadSearchSegments.sourceSeq,
      text: threadSearchSegments.text,
    })
    .from(threadSearchSegments)
    .where(eq(threadSearchSegments.threadId, placeholder("threadId")))
    .prepare();

const prepareThreadSearchTitleSegmentsByThreadIds = (db: DbQueryConnection) =>
  db
    .select({
      id: threadSearchSegments.id,
      sourceKind: threadSearchSegments.sourceKind,
      text: threadSearchSegments.text,
      threadId: threadSearchSegments.threadId,
    })
    .from(sql`json_each(${placeholder("threadIds")}) AS requested`)
    .innerJoin(
      threadSearchSegments,
      and(
        eq(threadSearchSegments.threadId, sql`requested.value`),
        inArray(threadSearchSegments.sourceKind, ["title", "title_fallback"]),
      ),
    )
    .prepare();

const prepareVisibleThreadsOrderedForSearch = (db: DbQueryConnection) =>
  db
    .select({
      archived: sql<number>`(${threads.archivedAt} IS NOT NULL)`.as(
        "archived",
      ),
      id: threads.id,
      title: threads.title,
      updatedAt: threads.updatedAt,
    })
    .from(threads)
    .where(and(isNull(threads.deletedAt), eq(threads.visibility, "visible")))
    .orderBy(desc(threads.updatedAt), desc(threads.id))
    .prepare();

const prepareVisibleThreadsByIdsForSearch = (db: DbQueryConnection) =>
  db
    .select({
      archived: sql<number>`(${threads.archivedAt} IS NOT NULL)`.as(
        "archived",
      ),
      id: threads.id,
      title: threads.title,
      updatedAt: threads.updatedAt,
    })
    .from(sql`json_each(${placeholder("threadIds")}) AS requested`)
    .innerJoin(
      threads,
      and(
        eq(threads.id, sql`requested.value`),
        isNull(threads.deletedAt),
        eq(threads.visibility, "visible"),
      ),
    )
    .prepare();

const prepareNativeFtsAndSegmentRowIds = (db: DbQueryConnection) =>
  db
    .select({ rowid: sql<number>`hits.rowid`.as("rowid") })
    .from(sql`thread_search_segments_fts AS hits`)
    .where(sql`thread_search_segments_fts MATCH ${placeholder("matchQuery")}`)
    .limit(THREAD_SEARCH_NATIVE_AND_SEGMENT_MAX + 1)
    .prepare();

const prepareNativeFtsAndThreadSummary = (db: DbQueryConnection) =>
  db
    .select({
      archived: sql<number>`(${threads.archivedAt} IS NOT NULL)`.as(
        "archived",
      ),
      id: threads.id,
      title: threads.title,
      titleMatch: sql<number>`MAX(
        CASE
          WHEN ${threadSearchSegments.sourceKind} = 'title'
            OR (${threadSearchSegments.sourceKind} = 'title_fallback'
              AND COALESCE(${threads.title}, '') = '')
          THEN 1
          ELSE 0
        END
      )`.as("titleMatch"),
      updatedAt: threads.updatedAt,
    })
    .from(sql`json_each(${placeholder("rowids")}) AS requested`)
    .innerJoin(
      threadSearchSegments,
      sql`${threadSearchSegments}.rowid = requested.value`,
    )
    .innerJoin(
      threads,
      and(
        eq(threads.id, threadSearchSegments.threadId),
        isNull(threads.deletedAt),
        eq(threads.visibility, "visible"),
      ),
    )
    .groupBy(threads.id)
    .prepare();

const prepareDistinctCandidateThreadsForMatchQuery = (
  db: DbQueryConnection,
) =>
  db
    .selectDistinct({
      archived: sql<number>`(${threads.archivedAt} IS NOT NULL)`.as(
        "archived",
      ),
      id: threads.id,
      title: threads.title,
      updatedAt: threads.updatedAt,
    })
    .from(sql`thread_search_segments_fts AS hits`)
    .innerJoin(
      threadSearchSegments,
      sql`${threadSearchSegments}.rowid = hits.rowid`,
    )
    .innerJoin(
      threads,
      and(
        eq(threads.id, threadSearchSegments.threadId),
        isNull(threads.deletedAt),
        eq(threads.visibility, "visible"),
      ),
    )
    .where(sql`thread_search_segments_fts MATCH ${placeholder("matchQuery")}`)
    .prepare();

const prepareCommonTokenSegmentCounts = (db: DbQueryConnection) =>
  db
    .select({
      matchQuery: sql<string>`word.value || '*'`,
      segmentCount: sql<number>`CASE WHEN EXISTS (
        SELECT 1 FROM thread_search_segments_fts
        WHERE thread_search_segments_fts MATCH word.value
        LIMIT 1 OFFSET ${THREAD_SEARCH_COMMON_TOKEN_PROBE_MAX}
      ) THEN ${THREAD_SEARCH_COMMON_TOKEN_PROBE_MAX + 1} ELSE (
        SELECT count(*) FROM (
          SELECT 1 FROM thread_search_segments_fts
          WHERE thread_search_segments_fts MATCH (word.value || '*')
          LIMIT ${THREAD_SEARCH_COMMON_TOKEN_PROBE_MAX + 1}
        )
      ) END`.as("segmentCount"),
    })
    .from(sql`json_each(${placeholder("words")}) AS word`)
    .orderBy(sql`segmentCount`, sql`word.key`)
    .prepare();

const prepareRarestThreadSearchToken = (db: DbQueryConnection) =>
  db
    .select({
      matchQuery: sql<string>`word.value || '*'`,
      segmentCount: sql<number>`CASE WHEN EXISTS (
        SELECT 1 FROM thread_search_segments_fts
        WHERE thread_search_segments_fts MATCH word.value
        LIMIT 1 OFFSET ${THREAD_SEARCH_RARE_SEGMENT_MAX}
      ) THEN ${THREAD_SEARCH_RARE_SEGMENT_MAX + 1} ELSE (
        SELECT count(*) FROM (
          SELECT 1 FROM thread_search_segments_fts
          WHERE thread_search_segments_fts MATCH (word.value || '*')
          LIMIT ${THREAD_SEARCH_RARE_SEGMENT_MAX + 1}
        )
      ) END`.as("segmentCount"),
    })
    .from(sql`json_each(${placeholder("words")}) AS word`)
    .orderBy(sql`segmentCount`, sql`word.key`)
    .limit(1)
    .prepare();

function checkAsciiThreadMatchesFast(
  segments: Iterable<Pick<SearchSegmentRow, "text">>,
  matchers: readonly RegExp[],
): "match" | "miss" | "non-ascii" {
  const fullMask = (1 << matchers.length) - 1;
  let remaining = fullMask;
  let sawNonAscii = false;
  for (const segment of segments) {
    if (NON_ASCII_SEARCH_TEXT_PATTERN.test(segment.text)) {
      sawNonAscii = true;
      continue;
    }
    for (let index = 0; index < matchers.length; index += 1) {
      const bit = 1 << index;
      if ((remaining & bit) !== 0 && matchers[index]!.test(segment.text)) {
        remaining &= ~bit;
        if (remaining === 0) return "match";
      }
    }
  }
  return sawNonAscii ? "non-ascii" : "miss";
}

function evaluateAsciiThreadSegments(
  thread: VisibleSearchThreadRow,
  segments: readonly SearchSegmentRow[],
  matchers: readonly RegExp[],
): {
  isTitleMatch: boolean;
  matched: boolean;
  nonAscii: boolean;
  segmentMasks: number[];
} {
  const fullMask = (1 << matchers.length) - 1;
  const allowFallbackTitle = (thread.title ?? "") === "";
  const segmentMasks: number[] = [];
  let threadMask = 0;
  let isTitleMatch = false;
  for (const segment of segments) {
    if (NON_ASCII_SEARCH_TEXT_PATTERN.test(segment.text)) {
      return {
        isTitleMatch: false,
        matched: false,
        nonAscii: true,
        segmentMasks: [],
      };
    }
    const mask = computeSegmentTokenMask(segment.text, matchers);
    segmentMasks.push(mask);
    threadMask |= mask;
    if (
      mask === fullMask &&
      (segment.sourceKind === "title" ||
        (segment.sourceKind === "title_fallback" && allowFallbackTitle))
    ) {
      isTitleMatch = true;
    }
  }
  return {
    isTitleMatch,
    matched: threadMask === fullMask,
    nonAscii: false,
    segmentMasks,
  };
}

function buildSearchMatchRowsForPageThread(
  pageThread: RankedSearchPageThread,
  segments: readonly SearchSegmentRow[],
  segmentMasks: readonly number[],
  fullMask: number,
): ThreadSearchMatchRow[] {
  const titleEntries: Array<{ allTokens: number; segment: SearchSegmentRow }> =
    [];
  const maskBySourceSeq = new Map<number, number>();
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const mask = segmentMasks[index]!;
    if (
      mask !== 0 &&
      (segment.sourceKind === "title" ||
        segment.sourceKind === "title_fallback")
    ) {
      titleEntries.push({
        allTokens: mask === fullMask ? 1 : 0,
        segment,
      });
    }
    if (segment.sourceSeq !== null && mask !== 0) {
      maskBySourceSeq.set(
        segment.sourceSeq,
        (maskBySourceSeq.get(segment.sourceSeq) ?? 0) | mask,
      );
    }
  }
  titleEntries.sort(
    (left, right) =>
      right.allTokens - left.allTokens ||
      (left.segment.sourceSeq ?? -1) - (right.segment.sourceSeq ?? -1) ||
      compareBinaryAsc(left.segment.id, right.segment.id),
  );

  const rows: ThreadSearchMatchRow[] = [];
  for (let index = 0; index < titleEntries.length; index += 1) {
    const segment = titleEntries[index]!.segment;
    rows.push({
      archived: pageThread.archived,
      segmentOrder: index + 1,
      sourceKind: segment.sourceKind,
      sourceSeq: segment.sourceSeq,
      text: segment.text,
      threadId: pageThread.id,
      threadOrder: pageThread.threadOrder,
      total: pageThread.total,
    });
  }

  let bestFullSeq: number | null = null;
  let bestAnySeq: number | null = null;
  for (const [sourceSeq, mask] of maskBySourceSeq) {
    if (mask === fullMask && (bestFullSeq === null || sourceSeq < bestFullSeq)) {
      bestFullSeq = sourceSeq;
    }
    if (bestAnySeq === null || sourceSeq < bestAnySeq) {
      bestAnySeq = sourceSeq;
    }
  }
  const chosenSeq = bestFullSeq ?? bestAnySeq;
  if (chosenSeq !== null) {
    const messageSegments = segments
      .filter((segment) => segment.sourceSeq === chosenSeq)
      .sort((left, right) => compareBinaryAsc(left.id, right.id))
      .slice(0, THREAD_SEARCH_MESSAGE_MATCHES_PER_THREAD);
    for (let index = 0; index < messageSegments.length; index += 1) {
      const segment = messageSegments[index]!;
      rows.push({
        archived: pageThread.archived,
        segmentOrder: index + 1,
        sourceKind: segment.sourceKind,
        sourceSeq: segment.sourceSeq,
        text: segment.text,
        threadId: pageThread.id,
        threadOrder: pageThread.threadOrder,
        total: pageThread.total,
      });
    }
  }
  return rows;
}

function rankGroupMatchedThreads(
  matched: ReadonlyArray<VisibleSearchThreadRow & { titleMatch: number }>,
  limitPerGroup: number,
): RankedSearchPageThread[] {
  const ranked: RankedSearchPageThread[] = [];
  for (const archived of [0, 1]) {
    const inGroup = matched.filter((thread) => thread.archived === archived);
    if (inGroup.length === 0) continue;
    inGroup.sort(
      (left, right) =>
        right.titleMatch - left.titleMatch ||
        right.updatedAt - left.updatedAt ||
        compareBinaryDesc(left.id, right.id),
    );
    const total = Math.min(
      inGroup.length,
      THREAD_SEARCH_COUNTED_MATCHES_MAX + 1,
    );
    const page = inGroup.slice(0, limitPerGroup);
    for (let index = 0; index < page.length; index += 1) {
      ranked.push({
        ...page[index]!,
        threadOrder: index + 1,
        total,
      });
    }
  }
  return ranked;
}

function hydrateAsciiPageThreads(
  db: DbConnection,
  pageThreads: readonly RankedSearchPageThread[],
  matchers: readonly RegExp[],
): ThreadSearchMatchRow[] | null {
  if (pageThreads.length === 0) return [];
  const fullMask = (1 << matchers.length) - 1;
  const selectSegments = prepareCachedQuery(
    db,
    prepareThreadSearchSegmentsByThreadId,
  );
  const rows: ThreadSearchMatchRow[] = [];
  for (const pageThread of pageThreads) {
    const segments = selectSegments.all({ threadId: pageThread.id });
    const evaluated = evaluateAsciiThreadSegments(
      pageThread,
      segments,
      matchers,
    );
    if (evaluated.nonAscii) return null;
    rows.push(
      ...buildSearchMatchRowsForPageThread(
        pageThread,
        segments,
        evaluated.segmentMasks,
        fullMask,
      ),
    );
  }
  return rows;
}

function evaluateAsciiCandidateThreads(
  db: DbConnection,
  candidateThreads: readonly VisibleSearchThreadRow[],
  matchers: readonly RegExp[],
  limitPerGroup: number,
): ThreadSearchMatchRow[] | null {
  if (candidateThreads.length === 0) return [];
  const fullMask = (1 << matchers.length) - 1;
  const selectSegments = prepareCachedQuery(
    db,
    prepareThreadSearchSegmentsByThreadId,
  );
  const matched: Array<VisibleSearchThreadRow & { titleMatch: number }> = [];
  const cachedByThreadId = new Map<
    string,
    { segmentMasks: number[]; segments: SearchSegmentRow[] }
  >();
  for (const thread of candidateThreads) {
    const segments = selectSegments.all({ threadId: thread.id });
    const status = checkAsciiThreadMatchesFast(segments, matchers);
    if (status === "non-ascii") return null;
    if (status === "miss") continue;
    const evaluated = evaluateAsciiThreadSegments(thread, segments, matchers);
    if (evaluated.nonAscii) return null;
    if (!evaluated.matched) continue;
    matched.push({
      ...thread,
      titleMatch: evaluated.isTitleMatch ? 1 : 0,
    });
    cachedByThreadId.set(thread.id, {
      segmentMasks: evaluated.segmentMasks,
      segments,
    });
  }
  const pageThreads = rankGroupMatchedThreads(matched, limitPerGroup);
  const rows: ThreadSearchMatchRow[] = [];
  for (const pageThread of pageThreads) {
    const entry = cachedByThreadId.get(pageThread.id)!;
    rows.push(
      ...buildSearchMatchRowsForPageThread(
        pageThread,
        entry.segments,
        entry.segmentMasks,
        fullMask,
      ),
    );
  }
  return rows;
}

function evaluateAsciiBroadWalkSearch(
  db: DbConnection,
  matchers: readonly RegExp[],
  limitPerGroup: number,
): ThreadSearchMatchRow[] | null {
  const fullMask = (1 << matchers.length) - 1;
  const visibleThreads = prepareCachedQuery(
    db,
    prepareVisibleThreadsOrderedForSearch,
  ).all();
  if (visibleThreads.length === 0) return [];

  const titleMatchedIds = new Set<string>();
  const titleMatchesByGroup: [
    VisibleSearchThreadRow[],
    VisibleSearchThreadRow[],
  ] = [[], []];
  const selectTitleSegments = prepareCachedQuery(
    db,
    prepareThreadSearchTitleSegmentsByThreadIds,
  );
  const threadById = new Map<string, VisibleSearchThreadRow>();
  for (const thread of visibleThreads) {
    threadById.set(thread.id, thread);
  }

  for (
    let offset = 0;
    offset < visibleThreads.length &&
    (titleMatchesByGroup[0].length < limitPerGroup ||
      titleMatchesByGroup[1].length < limitPerGroup);
    offset += THREAD_SEARCH_TITLE_BATCH_SIZE
  ) {
    const batch = visibleThreads.slice(
      offset,
      offset + THREAD_SEARCH_TITLE_BATCH_SIZE,
    );
    const titleRows = selectTitleSegments.all({
      threadIds: JSON.stringify(batch.map((thread) => thread.id)),
    });
    const rowsByThreadId = new Map<string, SearchTitleSegmentRow[]>();
    for (const row of titleRows) {
      if (NON_ASCII_SEARCH_TEXT_PATTERN.test(row.text)) {
        return null;
      }
      const list = rowsByThreadId.get(row.threadId);
      if (list === undefined) {
        rowsByThreadId.set(row.threadId, [row]);
      } else {
        list.push(row);
      }
    }
    for (const thread of batch) {
      const group = thread.archived === 0 ? 0 : 1;
      if (titleMatchesByGroup[group].length >= limitPerGroup) continue;
      const rows = rowsByThreadId.get(thread.id);
      if (rows === undefined) continue;
      const allowFallbackTitle = (thread.title ?? "") === "";
      const isTitleMatch = rows.some(
        (row) =>
          (row.sourceKind === "title" ||
            (row.sourceKind === "title_fallback" && allowFallbackTitle)) &&
          computeSegmentTokenMask(row.text, matchers) === fullMask,
      );
      if (isTitleMatch) {
        titleMatchedIds.add(thread.id);
        titleMatchesByGroup[group].push(thread);
      }
    }
  }

  const selectSegments = prepareCachedQuery(
    db,
    prepareThreadSearchSegmentsByThreadId,
  );
  const bodyMatchesByGroup: [
    VisibleSearchThreadRow[],
    VisibleSearchThreadRow[],
  ] = [[], []];
  const totals: [number, number] = [0, 0];
  const cachedByThreadId = new Map<
    string,
    { segmentMasks: number[]; segments: SearchSegmentRow[] }
  >();
  const neededBody = [
    Math.max(0, limitPerGroup - titleMatchesByGroup[0].length),
    Math.max(0, limitPerGroup - titleMatchesByGroup[1].length),
  ];
  const countCap = THREAD_SEARCH_COUNTED_MATCHES_MAX + 1;

  for (const thread of visibleThreads) {
    const group = thread.archived === 0 ? 0 : 1;
    const needCount = totals[group] < countCap;
    const needBody = bodyMatchesByGroup[group].length < neededBody[group]!;
    if (!needCount && !needBody) {
      if (
        totals[0] >= countCap &&
        totals[1] >= countCap &&
        bodyMatchesByGroup[0].length >= neededBody[0]! &&
        bodyMatchesByGroup[1].length >= neededBody[1]!
      ) {
        break;
      }
      continue;
    }
    if (titleMatchedIds.has(thread.id)) {
      if (needCount) totals[group] += 1;
      continue;
    }
    if (!needBody) {
      const status = checkAsciiThreadMatchesFast(
        selectSegments.all({ threadId: thread.id }),
        matchers,
      );
      if (status === "non-ascii") return null;
      if (status === "match") totals[group] += 1;
      continue;
    }
    const segments = selectSegments.all({ threadId: thread.id });
    const evaluated = evaluateAsciiThreadSegments(thread, segments, matchers);
    if (evaluated.nonAscii) return null;
    if (!evaluated.matched) continue;
    if (needCount) totals[group] += 1;
    bodyMatchesByGroup[group].push(thread);
    cachedByThreadId.set(thread.id, {
      segmentMasks: evaluated.segmentMasks,
      segments,
    });
  }

  const pageThreads: RankedSearchPageThread[] = [];
  for (const archived of [0, 1] as const) {
    const combined = [
      ...titleMatchesByGroup[archived].map((thread) => ({
        ...thread,
        titleMatch: 1,
      })),
      ...bodyMatchesByGroup[archived].map((thread) => ({
        ...thread,
        titleMatch: 0,
      })),
    ].slice(0, limitPerGroup);
    const total = Math.min(totals[archived], countCap);
    for (let index = 0; index < combined.length; index += 1) {
      pageThreads.push({
        ...combined[index]!,
        threadOrder: index + 1,
        total,
      });
    }
  }

  const rows: ThreadSearchMatchRow[] = [];
  for (const pageThread of pageThreads) {
    let cached = cachedByThreadId.get(pageThread.id);
    if (cached === undefined) {
      const segments = selectSegments.all({ threadId: pageThread.id });
      const evaluated = evaluateAsciiThreadSegments(
        pageThread,
        segments,
        matchers,
      );
      if (evaluated.nonAscii) return null;
      cached = { segmentMasks: evaluated.segmentMasks, segments };
    }
    rows.push(
      ...buildSearchMatchRowsForPageThread(
        pageThread,
        cached.segments,
        cached.segmentMasks,
        fullMask,
      ),
    );
  }
  return rows;
}

function intersectThreadIdsByMatchQueries(
  db: DbConnection,
  matchQueries: readonly string[],
): string[] {
  const branches = matchQueries.map(
    (matchQuery) => sql`
      SELECT segment.thread_id AS threadId
      FROM thread_search_segments_fts AS hits
      CROSS JOIN thread_search_segments AS segment ON segment.rowid = hits.rowid
      WHERE thread_search_segments_fts MATCH ${matchQuery}
    `,
  );
  return db
    .all<{ threadId: string }>(sql.join(branches, sql` INTERSECT `))
    .map((row) => row.threadId);
}

function listThreadSearchMatchRows(
  db: DbConnection,
  args: ListThreadSearchMatchRowsArgs,
): ThreadSearchMatchRow[] {
  const probeWords = args.tokens
    .filter((word) => !/^[a-z0-9]$/i.test(word))
    .map(quoteThreadSearchToken);
  const rarest = prepareCachedQuery(db, prepareRarestThreadSearchToken).get({
    words: JSON.stringify(probeWords),
  });
  if (rarest?.segmentCount === 0) return [];
  const useCandidates =
    rarest !== undefined &&
    rarest.segmentCount <= THREAD_SEARCH_RARE_SEGMENT_MAX;
  const asciiMatchers = buildAsciiTokenMatchers(args.tokens);

  let candidateSource:
    | { kind: "none" }
    | { kind: "matchQuery"; matchQuery: string }
    | { kind: "threadIds"; threadIds: readonly string[] } = { kind: "none" };

  if (useCandidates) {
    if (args.tokens.length >= 2 && asciiMatchers !== null) {
      const candidateThreads = prepareCachedQuery(
        db,
        prepareDistinctCandidateThreadsForMatchQuery,
      ).all({ matchQuery: rarest.matchQuery });
      if (candidateThreads.length === 0) return [];
      if (candidateThreads.length <= THREAD_SEARCH_FAST_CANDIDATE_THREADS_MAX) {
        const fastRows = evaluateAsciiCandidateThreads(
          db,
          candidateThreads,
          asciiMatchers,
          args.limitPerGroup,
        );
        if (fastRows !== null) return fastRows;
      }
    }
    candidateSource = {
      kind: "matchQuery",
      matchQuery: rarest.matchQuery,
    };
  } else if (
    args.tokens.length >= 2 &&
    probeWords.length === args.tokens.length
  ) {
    const nativeAndQuery = probeWords.map((word) => `${word}*`).join(" AND ");
    const andRowIds = prepareCachedQuery(
      db,
      prepareNativeFtsAndSegmentRowIds,
    ).all({ matchQuery: nativeAndQuery });

    if (andRowIds.length > THREAD_SEARCH_NATIVE_AND_SEGMENT_MAX) {
      if (asciiMatchers !== null) {
        const broadRows = evaluateAsciiBroadWalkSearch(
          db,
          asciiMatchers,
          args.limitPerGroup,
        );
        if (broadRows !== null) return broadRows;
      }
    } else {
      const andSummary =
        andRowIds.length === 0
          ? []
          : prepareCachedQuery(db, prepareNativeFtsAndThreadSummary).all({
              rowids: JSON.stringify(andRowIds.map((row) => row.rowid)),
            });

      const titleMatchIds = new Set<string>();
      const titleCountByGroup: [number, number] = [0, 0];
      const singleSegCountByGroup: [number, number] = [0, 0];
      for (const row of andSummary) {
        const group = row.archived === 0 ? 0 : 1;
        singleSegCountByGroup[group] += 1;
        if (row.titleMatch > 0) {
          titleMatchIds.add(row.id);
          titleCountByGroup[group] += 1;
        }
      }

      const countCap = THREAD_SEARCH_COUNTED_MATCHES_MAX + 1;
      if (
        titleCountByGroup[0] >= args.limitPerGroup &&
        titleCountByGroup[1] >= args.limitPerGroup &&
        singleSegCountByGroup[0] >= countCap &&
        singleSegCountByGroup[1] >= countCap
      ) {
        const pageThreads = rankGroupMatchedThreads(
          andSummary,
          args.limitPerGroup,
        );
        if (asciiMatchers !== null) {
          const fastRows = hydrateAsciiPageThreads(
            db,
            pageThreads,
            asciiMatchers,
          );
          if (fastRows !== null) return fastRows;
        }
        candidateSource = {
          kind: "threadIds",
          threadIds: andSummary.map((row) => row.id),
        };
      } else {
        const tokenCounts = prepareCachedQuery(
          db,
          prepareCommonTokenSegmentCounts,
        ).all({ words: JSON.stringify(probeWords) });
        const rarestCommon = tokenCounts[0];
        if (
          rarestCommon !== undefined &&
          rarestCommon.segmentCount <= THREAD_SEARCH_COMMON_TOKEN_PROBE_MAX &&
          asciiMatchers !== null
        ) {
          const candidateThreads = prepareCachedQuery(
            db,
            prepareDistinctCandidateThreadsForMatchQuery,
          ).all({ matchQuery: rarestCommon.matchQuery });
          if (candidateThreads.length === 0) return [];
          if (
            candidateThreads.length <= THREAD_SEARCH_FAST_CANDIDATE_THREADS_MAX
          ) {
            const fastRows = evaluateAsciiCandidateThreads(
              db,
              candidateThreads,
              asciiMatchers,
              args.limitPerGroup,
            );
            if (fastRows !== null) return fastRows;
          }
        }

        const orderedQueries =
          tokenCounts.length === args.tokens.length
            ? tokenCounts.map((entry) => entry.matchQuery)
            : probeWords.map((word) => `${word}*`);
        const matchedThreadIds = intersectThreadIdsByMatchQueries(
          db,
          orderedQueries,
        );
        if (matchedThreadIds.length === 0) return [];

        const visibleMatched = prepareCachedQuery(
          db,
          prepareVisibleThreadsByIdsForSearch,
        ).all({ threadIds: JSON.stringify(matchedThreadIds) });
        if (visibleMatched.length === 0) return [];

        const pageThreads = rankGroupMatchedThreads(
          visibleMatched.map((thread) => ({
            ...thread,
            titleMatch: titleMatchIds.has(thread.id) ? 1 : 0,
          })),
          args.limitPerGroup,
        );
        if (asciiMatchers !== null) {
          const fastRows = hydrateAsciiPageThreads(
            db,
            pageThreads,
            asciiMatchers,
          );
          if (fastRows !== null) return fastRows;
        }
        candidateSource = {
          kind: "threadIds",
          threadIds: matchedThreadIds,
        };
      }
    }
  }

  const hasCandidates = candidateSource.kind !== "none";
  const candidates =
    candidateSource.kind === "matchQuery"
      ? sql`
    candidate_threads AS MATERIALIZED (
      SELECT DISTINCT segment.thread_id AS threadId
      FROM thread_search_segments_fts AS hits
      CROSS JOIN thread_search_segments AS segment ON segment.rowid = hits.rowid
      WHERE thread_search_segments_fts MATCH ${candidateSource.matchQuery}
    ),`
      : candidateSource.kind === "threadIds"
        ? sql`
    candidate_threads AS MATERIALIZED (
      SELECT value AS threadId
      FROM json_each(${JSON.stringify(candidateSource.threadIds)})
    ),`
        : sql``;
  const threadSource = hasCandidates
    ? sql`candidate_threads CROSS JOIN threads AS t ON t.id = candidate_threads.threadId`
    : sql`threads AS t`;
  const tokenCount = sql.raw(String(args.tokens.length));
  const tokens = args.tokens.map((_, index) => sql.raw(String(index)));
  const everyTokenMatches = sql.join(
    tokens.map(
      (token) => sql`EXISTS (
        SELECT 1 FROM segment_tokens AS thread_token
        WHERE thread_token.threadId = t.id AND +thread_token.token = ${token}
      )`,
    ),
    sql` AND `,
  );
  const titleMatches = sql`EXISTS (
    SELECT 1 FROM segment_tokens AS title_token
    WHERE title_token.threadId = t.id
      AND title_token.sourceKind IN ('title', 'title_fallback')
      AND (
        title_token.sourceKind = 'title'
        OR COALESCE(t.title, '') = ''
      )
    GROUP BY title_token.segmentRowid
    HAVING count(*) = ${tokenCount}
  )`;
  const groupPages = [0, 1].map((archived) => {
    const inGroup = sql`t.deleted_at IS NULL
      AND t.visibility = 'visible'
      AND (t.archived_at IS NOT NULL) = ${sql.raw(String(archived))}`;
    const walk = (walkArgs: {
      columns: SQL;
      limit: number;
      matches: SQL;
      ordered: boolean;
    }) => {
      const orderBy = walkArgs.ordered
        ? sql`ORDER BY t.updated_at DESC, t.id DESC`
        : sql``;
      return sql`
        SELECT * FROM (
          SELECT ${walkArgs.columns}
          FROM ${threadSource}
          WHERE ${inGroup}
            AND ${walkArgs.matches}
          ${orderBy}
          LIMIT ${walkArgs.limit}
        )
      `;
    };
    const pageColumns = (titleMatch: number) =>
      sql`t.id AS threadId, t.updated_at AS updatedAt, ${sql.raw(String(titleMatch))} AS titleMatch`;
    return sql`
      SELECT threadId, ${sql.raw(String(archived))} AS archived, threadOrder,
        (
          SELECT count(*) FROM (
            ${walk({
              columns: sql`1`,
              limit: THREAD_SEARCH_COUNTED_MATCHES_MAX + 1,
              matches: everyTokenMatches,
              ordered: false,
            })}
          )
        ) AS total
      FROM (
        SELECT threadId, ROW_NUMBER() OVER (
          ORDER BY titleMatch DESC, updatedAt DESC, threadId DESC
        ) AS threadOrder
        FROM (
          ${walk({
            columns: pageColumns(1),
            limit: args.limitPerGroup,
            matches: titleMatches,
            ordered: true,
          })}
          UNION ALL
          ${walk({
            columns: pageColumns(0),
            limit: args.limitPerGroup,
            matches: sql`${everyTokenMatches} AND NOT ${titleMatches}`,
            ordered: true,
          })}
        )
      )
      WHERE threadOrder <= ${args.limitPerGroup}
    `;
  });
  const firstMessageSeqWithToken = (token: SQL) => sql`(
    SELECT message_token.sourceSeq FROM segment_tokens AS message_token
    WHERE message_token.threadId = page_threads.threadId
      AND +message_token.token = ${token}
      AND message_token.sourceSeq IS NOT NULL
    ORDER BY message_token.sourceSeq ASC
    LIMIT 1
  )`;
  const [firstToken = sql.raw("0"), ...otherTokens] = tokens;
  const messageSeq =
    otherTokens.length === 0
      ? firstMessageSeqWithToken(firstToken)
      : sql`COALESCE(
          (
            SELECT message_token.sourceSeq FROM segment_tokens AS message_token
            WHERE message_token.threadId = page_threads.threadId
              AND +message_token.token = ${firstToken}
              AND message_token.sourceSeq IS NOT NULL
              AND ${sql.join(
                otherTokens.map(
                  (token) => sql`EXISTS (
                    SELECT 1 FROM segment_tokens AS other_token
                    WHERE other_token.threadId = page_threads.threadId
                      AND other_token.sourceSeq = message_token.sourceSeq
                      AND +other_token.token = ${token}
                  )`,
                ),
                sql` AND `,
              )}
            ORDER BY message_token.sourceSeq ASC
            LIMIT 1
          ),
          (
            SELECT min(sourceSeq) FROM (
              ${sql.join(
                tokens.map(
                  (token) =>
                    sql`SELECT ${firstMessageSeqWithToken(token)} AS sourceSeq`,
                ),
                sql` UNION ALL `,
              )}
            )
          )
        )`;

  return db.all<ThreadSearchMatchRow>(sql`
    WITH query_tokens(token, matchQuery) AS MATERIALIZED (
      VALUES ${sql.join(
        args.tokens.map(
          (word, index) =>
            sql`(${tokens[index]}, ${quoteThreadSearchToken(word)} || '*')`,
        ),
        sql`, `,
      )}
    ),
    ${candidates}
    token_segment_keys AS NOT MATERIALIZED (
      SELECT hits.rowid * ${tokenCount} + query_tokens.token
      FROM query_tokens
      CROSS JOIN thread_search_segments_fts AS hits
      WHERE thread_search_segments_fts MATCH query_tokens.matchQuery
    ),
    segment_tokens AS (
      SELECT
        segment.rowid AS segmentRowid,
        segment.thread_id AS threadId,
        segment.source_kind AS sourceKind,
        segment.source_seq AS sourceSeq,
        query_tokens.token AS token
      FROM query_tokens
      JOIN thread_search_segments AS segment
      WHERE segment.rowid * ${tokenCount} + query_tokens.token
        IN token_segment_keys
    ),
    page_threads AS MATERIALIZED (
      ${sql.join(groupPages, sql` UNION ALL `)}
    ),
    page_segments AS (
      SELECT
        page_threads.archived AS archived,
        page_threads.threadOrder AS threadOrder,
        page_threads.total AS total,
        title_token.segmentRowid AS segmentRowid,
        1 AS isTitle,
        count(*) = ${tokenCount} AS allTokens
      FROM page_threads
      CROSS JOIN segment_tokens AS title_token
      WHERE title_token.threadId = page_threads.threadId
        AND title_token.sourceKind IN ('title', 'title_fallback')
      GROUP BY page_threads.threadId, title_token.segmentRowid
      UNION ALL
      SELECT
        page_messages.archived,
        page_messages.threadOrder,
        page_messages.total,
        segment.rowid,
        0 AS isTitle,
        1 AS allTokens
      FROM (
        SELECT
          page_threads.archived AS archived,
          page_threads.threadOrder AS threadOrder,
          page_threads.total AS total,
          page_threads.threadId AS threadId,
          ${messageSeq} AS sourceSeq
        FROM page_threads
      ) AS page_messages
      CROSS JOIN thread_search_segments AS segment
        ON segment.thread_id = page_messages.threadId
        AND segment.source_seq = page_messages.sourceSeq
    ),
    ranked_segments AS (
      SELECT
        page_segments.archived AS archived,
        page_segments.threadOrder AS threadOrder,
        page_segments.total AS total,
        page_segments.isTitle AS isTitle,
        ROW_NUMBER() OVER (
          PARTITION BY segment.thread_id, page_segments.isTitle
          ORDER BY
            page_segments.allTokens DESC,
            COALESCE(segment.source_seq, -1) ASC,
            segment.id ASC
        ) AS segmentOrder,
        segment.source_kind AS sourceKind,
        segment.source_seq AS sourceSeq,
        segment.text AS text,
        segment.thread_id AS threadId
      FROM page_segments
      CROSS JOIN thread_search_segments AS segment
        ON segment.rowid = page_segments.segmentRowid
    )
    SELECT
      archived,
      threadOrder,
      total,
      segmentOrder,
      sourceKind,
      sourceSeq,
      text,
      threadId
    FROM ranked_segments
    WHERE isTitle = 1
      OR segmentOrder <= ${THREAD_SEARCH_MESSAGE_MATCHES_PER_THREAD}
    ORDER BY archived ASC, threadOrder ASC, isTitle DESC, segmentOrder ASC
  `);
}

function hydrateThreadSearchGroup(
  db: DbConnection,
  args: HydrateThreadSearchGroupArgs,
): ThreadSearchResultGroup {
  const firstRow = args.rows[0];
  if (firstRow === undefined) {
    return { total: 0, totalCapped: false, results: [] };
  }

  const threadIds: string[] = [];
  const seenThreadIds = new Set<string>();
  const matchesByThreadId = new Map<string, ThreadSearchMatch[]>();
  for (const row of args.rows) {
    if (!seenThreadIds.has(row.threadId)) {
      seenThreadIds.add(row.threadId);
      threadIds.push(row.threadId);
    }
    const matches = matchesByThreadId.get(row.threadId) ?? [];
    const sourceKind = threadSearchSourceKindSchema.parse(row.sourceKind);
    const snippet = isThreadSearchTitleSourceKind(sourceKind)
      ? {
          text: row.text,
          highlightRanges: findHighlightRanges({
            text: row.text,
            tokens: args.tokens,
          }),
        }
      : buildThreadSearchSnippet({ text: row.text, tokens: args.tokens });
    matches.push({
      sourceKind,
      text: snippet.text,
      highlightRanges: snippet.highlightRanges,
      sourceSeq: row.sourceSeq,
    });
    matchesByThreadId.set(row.threadId, matches);
  }

  const threadsById = new Map(
    threadWithPendingInteractionBaseQuery(db)
      .where(nonDeletedThreads(inArray(threads.id, threadIds)))
      .all()
      .map(toThreadWithPendingInteractionState)
      .map((thread) => [thread.id, thread]),
  );

  const results: ThreadSearchResult[] = [];
  for (const threadId of threadIds) {
    const thread = threadsById.get(threadId);
    const matches = matchesByThreadId.get(threadId);
    if (thread === undefined || matches === undefined) {
      continue;
    }
    results.push({ thread, matches });
  }

  return {
    total: Math.min(firstRow.total, THREAD_SEARCH_COUNTED_MATCHES_MAX),
    totalCapped: firstRow.total > THREAD_SEARCH_COUNTED_MATCHES_MAX,
    results,
  };
}

export function searchThreadsWithPendingInteractionState(
  db: DbConnection,
  args: SearchThreadsWithPendingInteractionStateArgs,
): ThreadSearchResults {
  const tokens = [...new Set(listThreadSearchQueryTokens(args.query))];
  if (tokens.length === 0) {
    return {
      active: { total: 0, totalCapped: false, results: [] },
      archived: { total: 0, totalCapped: false, results: [] },
    };
  }
  const limitPerGroup = Math.min(
    Math.max(args.limitPerGroup, 1),
    THREAD_SEARCH_LIMIT_PER_GROUP_MAX,
  );

  const rows = listThreadSearchMatchRows(db, {
    limitPerGroup,
    tokens,
  });

  return {
    active: hydrateThreadSearchGroup(db, {
      tokens,
      rows: rows.filter((row) => row.archived === 0),
    }),
    archived: hydrateThreadSearchGroup(db, {
      tokens,
      rows: rows.filter((row) => row.archived === 1),
    }),
  };
}

/** How `countThreads` buckets its result; omitted asks for the total only. */
export type CountThreadsGroupBy = "host" | "provider" | "project";

export interface CountThreadsOptions {
  status?: ThreadStatus;
  hostId?: string;
  providerId?: string;
  projectId?: string;
  /**
   * `{ kind: "root" }` counts threads with no parent, `{ kind: "id" }` counts
   * one parent's children, and omitting the option does not filter on
   * parentage. Three states, three shapes — a nullable string would have made
   * "no parent" and "no filter" the same value.
   */
  parent?: { kind: "root" } | { kind: "id"; parentThreadId: string };
  groupBy?: CountThreadsGroupBy;
  /** Archived rows are excluded unless this is true; deleted rows always are. */
  includeArchived?: boolean;
  /** Hidden rows are excluded unless this is true. */
  includeHidden?: boolean;
}

export interface ThreadCountGroupRow {
  /** The host/provider/project id, or null for threads that have none. */
  key: string | null;
  count: number;
}

export interface CountThreadsResult {
  total: number;
  /** Present exactly when `groupBy` was asked for. */
  groups?: ThreadCountGroupRow[];
}

interface CountThreadsShape {
  groupBy: CountThreadsGroupBy | "none";
  hasHostId: boolean;
  hasProjectId: boolean;
  hasProviderId: boolean;
  hasStatus: boolean;
  includeArchived: boolean;
  includeHidden: boolean;
  parent: "any" | "root" | "id";
}

function countThreadsShapeKey(shape: CountThreadsShape): string {
  return [
    shape.groupBy,
    shape.hasHostId,
    shape.hasProjectId,
    shape.hasProviderId,
    shape.hasStatus,
    shape.includeArchived,
    shape.includeHidden,
    shape.parent,
  ].join(":");
}

function countThreadsFilters(shape: CountThreadsShape) {
  return and(
    nonDeletedThreads(),
    shape.includeArchived ? undefined : isNull(threads.archivedAt),
    shape.includeHidden ? undefined : eq(threads.visibility, "visible"),
    shape.hasStatus ? eq(threads.status, placeholder("status")) : undefined,
    shape.hasProviderId
      ? eq(threads.providerId, placeholder("providerId"))
      : undefined,
    shape.hasProjectId
      ? eq(threads.projectId, placeholder("projectId"))
      : undefined,
    shape.parent === "root"
      ? isNull(threads.parentThreadId)
      : shape.parent === "id"
        ? eq(threads.parentThreadId, placeholder("parentThreadId"))
        : undefined,
    shape.hasHostId
      ? eq(environments.hostId, placeholder("hostId"))
      : undefined,
  );
}

function prepareCountThreadsTotal(
  db: DbQueryConnection,
  shape: CountThreadsShape,
) {
  const base = db.select({ value: count() }).from(threads).$dynamic();
  const joined = shape.hasHostId
    ? base.leftJoin(environments, eq(environments.id, threads.environmentId))
    : base;
  return joined.where(countThreadsFilters(shape)).prepare();
}

function prepareCountThreadsGroups(
  db: DbQueryConnection,
  shape: CountThreadsShape,
  groupBy: CountThreadsGroupBy,
) {
  const groupColumn =
    groupBy === "host"
      ? environments.hostId
      : groupBy === "provider"
        ? threads.providerId
        : threads.projectId;
  const base = db
    .select({ key: groupColumn, value: count() })
    .from(threads)
    .$dynamic();
  const joined =
    shape.hasHostId || groupBy === "host"
      ? base.leftJoin(environments, eq(environments.id, threads.environmentId))
      : base;
  return joined
    .where(countThreadsFilters(shape))
    .groupBy(groupColumn)
    .prepare();
}

/**
 * `SELECT count(*)` over threads, optionally grouped. Backs `bb thread count`,
 * which answers "how many" in the database instead of paging threads into
 * memory to count them. The host filter and the `host` grouping both need the
 * environment row, so they join it; every other shape reads `threads` alone.
 * (Limiters do not use this: reconciling several pools needs the rows, which
 * is `listRunningThreads`' job.)
 */
export function countThreads(
  db: DbQueryConnection,
  options: CountThreadsOptions,
): CountThreadsResult {
  const shape: CountThreadsShape = {
    groupBy: options.groupBy ?? "none",
    hasHostId: options.hostId !== undefined,
    hasProjectId: options.projectId !== undefined,
    hasProviderId: options.providerId !== undefined,
    hasStatus: options.status !== undefined,
    includeArchived: options.includeArchived === true,
    includeHidden: options.includeHidden === true,
    parent: options.parent?.kind ?? "any",
  };
  const values = {
    hostId: options.hostId,
    parentThreadId:
      options.parent?.kind === "id" ? options.parent.parentThreadId : undefined,
    projectId: options.projectId,
    providerId: options.providerId,
    status: options.status,
  };
  const key = countThreadsShapeKey(shape);
  const groupBy = options.groupBy;

  if (groupBy === undefined) {
    const row = prepareCachedQueryVariant(
      db,
      `threads.countTotal:${key}`,
      (connection) => prepareCountThreadsTotal(connection, shape),
    ).get(values);
    return { total: row?.value ?? 0 };
  }

  const rows = prepareCachedQueryVariant(
    db,
    `threads.countGroups:${key}`,
    (connection) => prepareCountThreadsGroups(connection, shape, groupBy),
  ).all(values);
  const groups = rows.map((row) => ({
    key: row.key ?? null,
    count: row.value,
  }));
  return {
    total: groups.reduce((sum, group) => sum + group.count, 0),
    groups,
  };
}

/**
 * The statuses that occupy capacity. A `starting` thread is provisioning or
 * cold-starting and a `active` one is executing a turn; both hold a real slot
 * on a real machine. `idle` deliberately does not — an idle thread has a
 * session but is consuming nothing — and `pending`, `stopping` and `error` are
 * not running work either.
 */
const OCCUPYING_THREAD_STATUSES: readonly ThreadStatus[] = [
  "starting",
  "active",
];

export const DISPATCH_OCCUPYING_THREAD_STATUSES: readonly ThreadStatus[] = [
  ...OCCUPYING_THREAD_STATUSES,
  "stopping",
];

/**
 * One thread currently occupying capacity: its id, and the machine that id is
 * occupying.
 */
export interface RunningThreadRow {
  id: string;
  /** The machine it runs on, or null while no environment has been chosen. */
  hostId: string | null;
}

/**
 * Every thread currently occupying capacity.
 *
 * `countThreads` answers "how many", which holds one pool but cannot say which
 * threads make it up — so a limiter over several pools (all hosts, one host)
 * had to issue a count per pool and could not reconcile them. The rows answer
 * every such question at once, and the set is bounded by what is actually
 * running: a handful of rows, not a page of threads.
 *
 * The row is deliberately just `{ id, hostId }`. `hostId` is here because a
 * per-host pool cannot be derived from an id without a query per row; anything
 * else a caller needs it fetches by id, which keeps this from accreting a
 * projection of the threads table.
 *
 * Archived and deleted rows are excluded because neither runs: archival stops
 * a thread once its undo grace expires, and a soft-deleted row is gone. Hidden threads are NOT excluded —
 * visibility is a UI fact and a hidden thread burns a slot like any other, so
 * hiding it here would under-report real occupancy.
 *
 * `threads_archived_status_idx` (archived_at, status) serves this directly:
 * `archived_at IS NULL` is the leading equality and the status set is the
 * range that follows.
 */
const prepareRunningThreads = (db: DbQueryConnection) =>
  db
    .select({
      id: threads.id,
      hostId: environments.hostId,
    })
    .from(threads)
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        liveThreads(),
        inArray(threads.status, [...OCCUPYING_THREAD_STATUSES]),
      ),
    )
    .orderBy(asc(threads.id))
    .prepare();

export function listRunningThreads(db: DbQueryConnection): RunningThreadRow[] {
  return prepareCachedQuery(db, prepareRunningThreads)
    .all()
    .map((row) => ({ ...row, hostId: row.hostId ?? null }));
}

const ARCHIVED_TEARDOWN_THREAD_STATUSES: readonly ThreadStatus[] = [
  "pending",
  "starting",
  "active",
  "stopping",
];

export interface ArchivedTeardownThreadRow {
  archivedAt: number | null;
  environmentId: string | null;
  id: string;
  status: ThreadStatus;
}

export function listArchivedThreadsPendingTeardown(
  db: DbQueryConnection,
): ArchivedTeardownThreadRow[] {
  const selection = {
    archivedAt: threads.archivedAt,
    environmentId: threads.environmentId,
    id: threads.id,
    status: threads.status,
  };
  const archived = and(
    isNotNull(threads.archivedAt),
    isNull(threads.deletedAt),
  );
  return db
    .select(selection)
    .from(threads)
    .where(
      and(
        archived,
        inArray(threads.status, [...ARCHIVED_TEARDOWN_THREAD_STATUSES]),
      ),
    )
    .union(
      db
        .select(selection)
        .from(threads)
        .where(
          and(
            archived,
            inArray(
              threads.id,
              db
                .select({ threadId: terminalSessions.threadId })
                .from(terminalSessions)
                .where(
                  inArray(
                    terminalSessions.status,
                    NON_TERMINAL_SESSION_STATUSES,
                  ),
                ),
            ),
          ),
        ),
    )
    .all();
}

function prepareThreadsWithPendingInteractionState(
  db: DbQueryConnection,
  shape: ListThreadsShape,
) {
  let query = threadWithPendingInteractionBaseQuery(db)
    .where(and(...buildListThreadsFilters(shape)))
    .orderBy(...buildListThreadsOrderBy(shape))
    .$dynamic();
  if (shape.hasLimit) {
    query = query.limit(placeholder("limit"));
  }
  if (shape.hasOffset) {
    query = query.offset(placeholder("offset"));
  }
  return query.prepare();
}

export function listThreadsWithPendingInteractionState(
  db: DbConnection,
  options: ListThreadsOptions,
): ThreadWithPendingInteractionState[] {
  if (options.threadIds?.length === 0) return [];
  const shape = listThreadsShape(options);
  const rows = prepareCachedQueryVariant(
    db,
    `threads.listWithPendingInteractionState:${listThreadsShapeKey(shape)}`,
    (connection) =>
      prepareThreadsWithPendingInteractionState(connection, shape),
  ).all({
    environmentId: options.environmentId,
    hostId: options.hostId,
    limit: options.limit,
    offset: options.offset,
    originKind: options.originKind,
    originPluginId: options.originPluginId,
    parentThreadId: options.parentThreadId,
    projectId: options.projectId,
    sectionId: options.sectionId,
    sourceThreadId: options.sourceThreadId,
    threadIds:
      options.threadIds === undefined
        ? undefined
        : JSON.stringify(options.threadIds),
  });

  return rows.map(toThreadWithPendingInteractionState);
}

export function hasActiveThreadAttention(db: DbConnection): boolean {
  const unreadThread = or(
    isNull(threads.lastReadAt),
    lt(threads.lastReadAt, threads.latestAttentionAt),
  );

  const row = db
    .select({ id: threads.id })
    .from(threads)
    .leftJoin(
      pendingInteractions,
      and(
        eq(pendingInteractions.threadId, threads.id),
        eq(pendingInteractions.status, "pending"),
      ),
    )
    .where(
      liveThreads(
        eq(threads.visibility, "visible"),
        or(unreadThread, isNotNull(pendingInteractions.id)),
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

export function listThreadsWithPendingInteractionStateForProjects(
  db: DbConnection,
  options: ListThreadsForProjectsOptions,
): ThreadWithPendingInteractionState[] {
  if (options.projectIds.length === 0) {
    return [];
  }

  const rows = threadWithPendingInteractionBaseQuery(db)
    .where(
      and(
        inArray(threads.projectId, [...options.projectIds]),
        ...buildListThreadsFilters(listThreadsShape(options)),
      ),
    )
    .orderBy(...buildListThreadsOrderBy(listThreadsShape(options)))
    .all();

  return rows.map(toThreadWithPendingInteractionState);
}


export interface SidebarThreadCursor {
  inactive: number;
  attentionAt: number;
  createdAt: number;
  id: string;
}

interface SidebarThreadPageOptions {
  cursor: SidebarThreadCursor | null;
  limit: number;
  sectionId?: string | null;
}

interface SidebarThreadPage {
  threads: ThreadWithPendingInteractionState[];
  nextCursor: SidebarThreadCursor | null;
}

const visibleSidebarThreads = sql`
  SELECT t.id, t.parent_thread_id, t.section_id, t.status, t.pinned_at,
    t.latest_attention_at, t.created_at, t.last_read_at
  FROM threads t JOIN projects p ON p.id = t.project_id
  WHERE t.archived_at IS NULL AND t.deleted_at IS NULL AND t.visibility = 'visible'
    AND p.deleted_at IS NULL AND p.kind IN ('standard', 'personal')
`;

export function getSidebarAttentionSummary(db: DbConnection) {
  return db.get<{ hasUnread: number; pendingCount: number }>(sql`
    WITH visible AS NOT MATERIALIZED (${visibleSidebarThreads})
    SELECT
      EXISTS(SELECT 1 FROM visible t
        WHERE COALESCE(t.last_read_at, 0) < t.latest_attention_at) AS hasUnread,
      (SELECT COUNT(DISTINCT i.thread_id) FROM pending_interactions i
        JOIN visible t ON t.id = i.thread_id WHERE i.status = 'pending') AS pendingCount
  `);
}

export function listSidebarAttentionThreadIds(db: DbConnection) {
  const rows = db.all<{ id: string; pending: 0 | 1 }>(sql`
    WITH visible AS NOT MATERIALIZED (${visibleSidebarThreads}),
      pending AS (
        SELECT DISTINCT i.thread_id AS id FROM pending_interactions i
        JOIN visible t ON t.id = i.thread_id WHERE i.status = 'pending'
      )
    SELECT id, 1 AS pending FROM pending
    UNION ALL
    SELECT t.id, 0 AS pending FROM visible t
      WHERE COALESCE(t.last_read_at, 0) < t.latest_attention_at
        AND t.id NOT IN (SELECT id FROM pending)
  `);
  const pendingThreadIds: string[] = [];
  const unreadThreadIds: string[] = [];
  for (const row of rows) {
    (row.pending === 1 ? pendingThreadIds : unreadThreadIds).push(row.id);
  }
  return { pendingThreadIds, unreadThreadIds };
}

const pinnedSidebarTree = sql`
  SELECT t.id FROM threads t JOIN projects p ON p.id = t.project_id
  WHERE t.pinned_at IS NOT NULL AND t.archived_at IS NULL
    AND t.deleted_at IS NULL AND t.visibility = 'visible'
    AND p.deleted_at IS NULL AND p.kind IN ('standard', 'personal')
  UNION
  SELECT child.id FROM pinned_tree parent
  CROSS JOIN threads child ON child.parent_thread_id = parent.id
  JOIN projects p ON p.id = child.project_id
  WHERE child.archived_at IS NULL AND child.deleted_at IS NULL AND child.visibility = 'visible'
    AND p.deleted_at IS NULL AND p.kind IN ('standard', 'personal')
`;

export function listPinnedSidebarThreads(
  db: DbConnection,
): ThreadWithPendingInteractionState[] {
  const ids = db.all<{ id: string }>(sql`
    WITH RECURSIVE pinned_tree(id) AS (${pinnedSidebarTree})
    SELECT id FROM pinned_tree
  `);
  return listThreadsWithPendingInteractionState(db, {
    threadIds: ids.map(({ id }) => id),
    archived: false,
  });
}

export function listSidebarThreadPage(
  db: DbConnection,
  { cursor, limit, sectionId }: SidebarThreadPageOptions,
): SidebarThreadPage {
  const sectionFilter =
    sectionId === undefined
      ? sql``
      : sectionId === null
        ? sql`AND t.section_id IS NULL`
        : sql`AND t.section_id = ${sectionId}`;
  const after = cursor === null
    ? sql``
    : sql`WHERE inactive > ${cursor.inactive}
      OR (inactive = ${cursor.inactive} AND (
        attentionAt < ${cursor.attentionAt}
        OR (attentionAt = ${cursor.attentionAt} AND (
          createdAt < ${cursor.createdAt}
          OR (createdAt = ${cursor.createdAt} AND id > ${cursor.id})
        ))
      ))`;
  const roots = db.all<SidebarThreadCursor>(sql`
    WITH visible AS NOT MATERIALIZED (${visibleSidebarThreads}),
      roots AS (
        SELECT t.id, t.status <> 'active' AS inactive,
          CASE WHEN t.status = 'active' THEN 0 ELSE t.latest_attention_at END AS attentionAt,
          t.created_at AS createdAt
        FROM visible t
        WHERE t.pinned_at IS NULL
          AND (t.parent_thread_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM visible p WHERE p.id = t.parent_thread_id))
          ${sectionFilter}
      )
    SELECT id, inactive, attentionAt, createdAt FROM roots
    ${after}
    ORDER BY inactive ASC, attentionAt DESC, createdAt DESC, id ASC
    LIMIT ${limit + 1}
  `);
  const pageRoots = roots.slice(0, limit);
  if (pageRoots.length === 0) return { threads: [], nextCursor: null };
  const rows = db.all<{ id: string }>(sql`
    WITH RECURSIVE
      visible AS NOT MATERIALIZED (${visibleSidebarThreads}),
      page_tree(id) AS (
        SELECT value FROM json_each(${JSON.stringify(pageRoots.map(({ id }) => id))})
        UNION
        SELECT child.id FROM page_tree parent
        CROSS JOIN visible child ON child.parent_thread_id = parent.id
        WHERE child.pinned_at IS NULL
      )
    SELECT id FROM page_tree
  `);
  return {
    threads: listThreadsWithPendingInteractionState(db, {
      threadIds: rows.map(({ id }) => id),
      archived: false,
    }),
    nextCursor: roots.length > limit ? (pageRoots.at(-1) ?? null) : null,
  };
}

export function listLiveThreadsInEnvironment(
  db: ThreadWriteConnection,
  args: ListLiveThreadsInEnvironmentArgs,
): ThreadRow[] {
  return db
    .select()
    .from(threads)
    .where(liveThreads(eq(threads.environmentId, args.environmentId)))
    .orderBy(desc(threads.createdAt))
    .all();
}

const prepareCountNonDeletedChildThreads = (db: DbQueryConnection) =>
  db
    .select({ count: count() })
    .from(threads)
    .where(
      nonDeletedThreads(
        eq(threads.parentThreadId, placeholder("parentThreadId")),
      ),
    )
    .prepare();

export function countNonDeletedAssignedChildThreads(
  db: DbConnection,
  args: CountNonDeletedAssignedChildThreadsArgs,
): number {
  return (
    prepareCachedQuery(db, prepareCountNonDeletedChildThreads).get({
      parentThreadId: args.parentThreadId,
    })?.count ?? 0
  );
}

const prepareUnarchivedChildThreads = (db: DbQueryConnection) =>
  db
    .select()
    .from(threads)
    .where(
      liveThreads(eq(threads.parentThreadId, placeholder("parentThreadId"))),
    )
    .prepare();

export function listUnarchivedAssignedChildThreads(
  db: ThreadWriteConnection,
  args: ListUnarchivedAssignedChildThreadsArgs,
): ThreadRow[] {
  return prepareCachedQuery(db, prepareUnarchivedChildThreads).all({
    parentThreadId: args.parentThreadId,
  });
}

const prepareNonDeletedHiddenSourceThreads = (db: DbQueryConnection) =>
  db
    .select()
    .from(threads)
    .where(
      nonDeletedThreads(
        eq(threads.sourceThreadId, placeholder("sourceThreadId")),
        eq(threads.visibility, "hidden"),
      ),
    )
    .prepare();

export function listNonDeletedHiddenSourceThreads(
  db: ThreadWriteConnection,
  args: ListNonDeletedHiddenSourceThreadsArgs,
): ThreadRow[] {
  return prepareCachedQuery(db, prepareNonDeletedHiddenSourceThreads).all({
    sourceThreadId: args.sourceThreadId,
  });
}

const prepareNonDeletedChildThreads = (db: DbQueryConnection) =>
  db
    .select()
    .from(threads)
    .where(
      nonDeletedThreads(
        eq(threads.parentThreadId, placeholder("parentThreadId")),
      ),
    )
    .prepare();

export function listNonDeletedChildThreads(
  db: ThreadWriteConnection,
  args: ListNonDeletedChildThreadsArgs,
): ThreadRow[] {
  return prepareCachedQuery(db, prepareNonDeletedChildThreads).all({
    parentThreadId: args.parentThreadId,
  });
}

export function listThreadEnvironmentAssignmentsOnHost(
  db: DbConnection,
  args: ListThreadEnvironmentAssignmentsOnHostArgs,
): ThreadEnvironmentAssignmentRow[] {
  if (args.threadIds.length === 0) {
    return [];
  }

  return db
    .select({
      threadId: threads.id,
      environmentId: environments.id,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        inArray(threads.id, [...args.threadIds]),
        sql`+${environments.hostId} = ${args.hostId}`,
      ),
    )
    .all();
}

export function listExistingThreadIds(
  db: DbQueryConnection,
  threadIds: string[],
): string[] {
  if (threadIds.length === 0) {
    return [];
  }
  return db
    .select({ id: threads.id })
    .from(threads)
    .where(inArray(threads.id, threadIds))
    .all()
    .map((row) => row.id);
}

export function listRuntimeHostThreadIds(
  db: DbQueryConnection,
  args: ListRuntimeHostThreadIdsArgs,
): string[] {
  const hostThreadIdsWhere = (where: ThreadWhere) =>
    db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(environments, eq(threads.environmentId, environments.id))
      .where(and(eq(environments.hostId, args.hostId), where))
      .all()
      .map((row) => row.id);
  return [
    ...new Set([
      ...hostThreadIdsWhere(liveThread),
      ...hostThreadIdsWhere(
        nonDeletedThreads(inArray(threads.status, ["active", "stopping"])),
      ),
    ]),
  ].sort();
}

const prepareListActiveHostThreads = (db: DbQueryConnection) =>
  db
    .select(getTableColumns(threads))
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      nonDeletedThreads(
        eq(environments.hostId, placeholder("hostId")),
        eq(threads.status, "active"),
      ),
    )
    .prepare();

export function listActiveHostThreads(
  db: DbConnection,
  args: ListActiveHostThreadsArgs,
): ThreadRow[] {
  return prepareCachedQuery(db, prepareListActiveHostThreads).all({
    hostId: args.hostId,
  });
}

export function pinThread(
  db: ThreadWriteConnection,
  notifier: DbNotifier,
  args: PinThreadArgs,
) {
  const result = db.transaction(
    (tx): PinThreadMutationResult | null => {
      const existing =
        tx.select().from(threads).where(eq(threads.id, args.threadId)).get() ??
        null;
      if (!existing || existing.deletedAt !== null) {
        return null;
      }
      if (existing.pinnedAt !== null && existing.pinSortKey !== null) {
        return { changed: false, thread: existing };
      }

      const firstPinnedThread = getFirstPinnedThread(tx);
      const pinSortKey = createOrderKeyBetween({
        previousKey: null,
        nextKey: firstPinnedThread?.pinSortKey ?? null,
      });
      const now = Date.now();
      const updated = tx
        .update(threads)
        .set({
          pinnedAt: args.pinnedAt ?? now,
          pinSortKey,
          updatedAt: now,
        })
        .where(nonDeletedThreads(eq(threads.id, args.threadId)))
        .returning()
        .get();
      return updated ? { changed: true, thread: updated } : null;
    },
    { behavior: "immediate" },
  );

  if (result?.changed) {
    notifier.notifyThread(args.threadId, ["pin-state-changed"], {
      projectId: result.thread.projectId,
    });
  }
  return result?.thread ?? null;
}

export function unpinThread(
  db: ThreadWriteConnection,
  notifier: DbNotifier,
  args: UnpinThreadArgs,
) {
  const result = db.transaction(
    (tx): PinThreadMutationResult | null => {
      const existing =
        tx.select().from(threads).where(eq(threads.id, args.threadId)).get() ??
        null;
      if (!existing || existing.deletedAt !== null) {
        return null;
      }
      if (existing.pinnedAt === null && existing.pinSortKey === null) {
        return { changed: false, thread: existing };
      }

      const updated = tx
        .update(threads)
        .set({
          pinnedAt: null,
          pinSortKey: null,
          updatedAt: Date.now(),
        })
        .where(nonDeletedThreads(eq(threads.id, args.threadId)))
        .returning()
        .get();
      return updated ? { changed: true, thread: updated } : null;
    },
    { behavior: "immediate" },
  );

  if (result?.changed) {
    notifier.notifyThread(args.threadId, ["pin-state-changed"], {
      projectId: result.thread.projectId,
    });
  }
  return result?.thread ?? null;
}

export function reorderPinnedThread({
  db,
  nextThreadId,
  notifier,
  previousThreadId,
  threadId,
}: ReorderPinnedThreadArgs): ReorderPinnedThreadResult {
  const result = db.transaction(
    (tx): ReorderPinnedThreadResult => {
      const movedThread =
        tx.select().from(threads).where(eq(threads.id, threadId)).get() ?? null;
      if (!movedThread || movedThread.deletedAt !== null) {
        return { kind: "not_found" };
      }
      if (movedThread.pinnedAt === null || movedThread.pinSortKey === null) {
        return { kind: "not_pinned" };
      }

      const currentThreads = listActiveVisiblePinnedThreadRoots(tx);
      const currentIndex = currentThreads.findIndex(
        (thread) => thread.id === threadId,
      );
      if (currentIndex === -1) {
        return { kind: "stale_neighbor" };
      }
      const previousThread = resolvePinnedThreadNeighbor({
        movedThreadId: threadId,
        neighborThreadId: previousThreadId,
        pinnedThreads: currentThreads,
      });
      const nextThread = resolvePinnedThreadNeighbor({
        movedThreadId: threadId,
        neighborThreadId: nextThreadId,
        pinnedThreads: currentThreads,
      });
      if (previousThread === false || nextThread === false) {
        return { kind: "stale_neighbor" };
      }
      if (
        previousThread?.pinSortKey === null ||
        nextThread?.pinSortKey === null
      ) {
        return { kind: "stale_neighbor" };
      }
      if (
        previousThread !== null &&
        nextThread !== null &&
        previousThread.pinSortKey >= nextThread.pinSortKey
      ) {
        return { kind: "invalid_neighbor_order" };
      }

      const currentPreviousThreadId =
        currentThreads[currentIndex - 1]?.id ?? null;
      const currentNextThreadId = currentThreads[currentIndex + 1]?.id ?? null;
      if (
        currentPreviousThreadId === previousThreadId &&
        currentNextThreadId === nextThreadId
      ) {
        return {
          kind: "unchanged",
          threads: currentThreads,
        };
      }

      const pinSortKey = createOrderKeyBetween({
        previousKey: previousThread?.pinSortKey ?? null,
        nextKey: nextThread?.pinSortKey ?? null,
      });
      const updated = tx
        .update(threads)
        .set({ pinSortKey, updatedAt: Date.now() })
        .where(and(eq(threads.id, threadId), pinnedThreadWhere()))
        .returning({ id: threads.id })
        .get();
      if (!updated) {
        return { kind: "stale_neighbor" };
      }

      return {
        kind: "reordered",
        threads: listActiveVisiblePinnedThreadRoots(tx),
      };
    },
    { behavior: "immediate" },
  );

  if (result.kind === "reordered") {
    const reorderedThread = result.threads.find(
      (thread) => thread.id === threadId,
    );
    if (reorderedThread) {
      notifier.notifyThread(threadId, ["pin-state-changed"], {
        projectId: reorderedThread.projectId,
      });
    }
  }
  return result;
}

export interface UpdateThreadInput {
  environmentId?: string | null;
  sectionId?: string | null;
  lastReadAt?: number | null;
  parentThreadId?: string | null;
  title?: string | null;
  visibility?: ThreadVisibility;
  parentNotifications?: ThreadParentNotifications;
}

export function updateThread(
  db: ThreadWriteConnection,
  notifier: DbNotifier,
  id: string,
  input: UpdateThreadInput,
) {
  const now = Date.now();
  const existing = db.select().from(threads).where(eq(threads.id, id)).get();
  if (!existing) {
    return null;
  }
  const changes: ThreadChangeKind[] = [];
  if ("title" in input || "sectionId" in input) changes.push("title-changed");
  if ("lastReadAt" in input) changes.push("read-state-changed");
  if ("visibility" in input && input.visibility !== existing.visibility) {
    changes.push("title-changed");
  }
  if (
    "parentNotifications" in input &&
    input.parentNotifications !== existing.parentNotifications
  ) {
    changes.push("title-changed");
  }
  if (
    "parentThreadId" in input &&
    input.parentThreadId !== existing.parentThreadId
  ) {
    changes.push("parent-changed");
  }
  if (
    "environmentId" in input &&
    input.environmentId !== existing.environmentId
  ) {
    changes.push("environment-changed");
  }

  const set: Partial<typeof threads.$inferInsert> = { updatedAt: now };
  if ("title" in input) set.title = input.title;
  if ("sectionId" in input) {
    set.sectionId = input.sectionId;
  }
  if ("environmentId" in input) set.environmentId = input.environmentId;
  if ("lastReadAt" in input) {
    set.lastReadAt = input.lastReadAt;
  }
  if ("parentThreadId" in input) set.parentThreadId = input.parentThreadId;
  if ("visibility" in input) set.visibility = input.visibility;
  if ("parentNotifications" in input) {
    set.parentNotifications = input.parentNotifications;
  }

  const updated = db
    .update(threads)
    .set(set)
    .where(eq(threads.id, id))
    .returning()
    .get();
  if (updated && "title" in input) {
    upsertThreadTitleSearchSegments(db, {
      threadId: updated.id,
      title: updated.title,
      titleFallback: updated.titleFallback,
      updatedAt: now,
    });
  }
  if (updated && changes.length > 0) {
    notifier.notifyThread(id, changes, {
      projectId: existing.projectId,
    });
  }
  return updated ?? null;
}

export interface ThreadExecutionOverride {
  modelOverride: string | null;
  reasoningLevelOverride: ReasoningLevel | null;
}

export function getThreadExecutionOverride(
  db: ThreadWriteConnection,
  id: string,
): ThreadExecutionOverride | null {
  const row = db
    .select({
      modelOverride: threads.modelOverride,
      reasoningLevelOverride: threads.reasoningLevelOverride,
    })
    .from(threads)
    .where(eq(threads.id, id))
    .get();
  return row ?? null;
}

export interface SetThreadExecutionOverrideInput {
  threadId: string;
  modelOverride?: string | null;
  reasoningLevelOverride?: ReasoningLevel | null;
}

export function setThreadExecutionOverride(
  db: ThreadWriteConnection,
  input: SetThreadExecutionOverrideInput,
) {
  const set: Partial<typeof threads.$inferInsert> = { updatedAt: Date.now() };
  if ("modelOverride" in input) {
    set.modelOverride = input.modelOverride;
  }
  if ("reasoningLevelOverride" in input) {
    set.reasoningLevelOverride = input.reasoningLevelOverride;
  }
  const updated = db
    .update(threads)
    .set(set)
    .where(eq(threads.id, input.threadId))
    .returning()
    .get();
  return updated ?? null;
}

export interface SetThreadStartupContextInput {
  threadId: string;
  startupContext: string | null;
}

export function setThreadStartupContext(
  db: ThreadWriteConnection,
  input: SetThreadStartupContextInput,
) {
  return (
    db
      .update(threads)
      .set({
        startupContext: input.startupContext,
        updatedAt: Date.now(),
      })
      .where(eq(threads.id, input.threadId))
      .returning()
      .get() ?? null
  );
}

const prepareGetThreadStartupContext = (db: DbQueryConnection) =>
  db
    .select({ startupContext: threads.startupContext })
    .from(threads)
    .where(eq(threads.id, placeholder("threadId")))
    .prepare();

export function getThreadStartupContext(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  return (
    prepareCachedQuery(db, prepareGetThreadStartupContext).get({ threadId })
      ?.startupContext ?? null
  );
}

export function deleteThread(
  db: ThreadWriteConnection,
  notifier: DbNotifier,
  id: string,
) {
  const existing = db.select().from(threads).where(eq(threads.id, id)).get();
  if (!existing) return false;
  if (
    db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.lifecycleOwnerThreadId, id))
      .limit(1)
      .get()
  )
    return false;
  db.delete(threads).where(eq(threads.id, id)).run();
  notifier.notifyThread(id, ["thread-deleted"], {
    projectId: existing.projectId,
  });
  notifier.notifyProject(existing.projectId, ["threads-changed"]);
  return true;
}

export function listThreadAncestors(
  db: DbQueryConnection,
  threadIds: readonly string[],
): Array<{ threadId: string; ancestorIds: string[] }> {
  if (threadIds.length === 0) return [];
  const rows = db.all<{ id: string; parentId: string | null }>(sql`
    WITH RECURSIVE chain(id, parent_id) AS (
      SELECT id, parent_thread_id FROM threads WHERE ${inArray(threads.id, [...threadIds])}
      UNION
      SELECT t.id, t.parent_thread_id FROM threads t JOIN chain c ON t.id = c.parent_id
    )
    SELECT id, parent_id AS parentId FROM chain
  `);
  const parentById = new Map(rows.map((row) => [row.id, row.parentId]));
  const result: Array<{ threadId: string; ancestorIds: string[] }> = [];
  for (const threadId of new Set(threadIds)) {
    if (!parentById.has(threadId)) continue;
    const ancestorIds: string[] = [];
    let parentId = parentById.get(threadId) ?? null;
    while (
      parentId !== null &&
      parentById.has(parentId) &&
      parentId !== threadId &&
      !ancestorIds.includes(parentId)
    ) {
      ancestorIds.push(parentId);
      parentId = parentById.get(parentId) ?? null;
    }
    result.push({ threadId, ancestorIds });
  }
  return result;
}

export interface ListThreadDescendantsOptions {
  includeArchived: boolean;
  includeHidden: boolean;
}

export function listThreadDescendants(
  db: DbQueryConnection,
  threadIds: readonly string[],
  options: ListThreadDescendantsOptions,
): Array<{ threadId: string; descendantIds: string[] }> {
  if (threadIds.length === 0) return [];
  const rows = db.all<{
    id: string;
    parentId: string | null;
    archived: number;
    hidden: number;
  }>(sql`
    WITH RECURSIVE tree(id, parent_id, archived, hidden) AS (
      SELECT id, parent_thread_id, archived_at IS NOT NULL, visibility = 'hidden' FROM threads
      WHERE ${inArray(threads.id, [...threadIds])} AND deleted_at IS NULL
      UNION
      SELECT t.id, t.parent_thread_id, t.archived_at IS NOT NULL, t.visibility = 'hidden'
      FROM threads t JOIN tree ON t.parent_thread_id = tree.id
      WHERE t.deleted_at IS NULL
    )
    SELECT id, parent_id AS parentId, archived, hidden FROM tree
  `);
  const omittedIds = new Set(
    rows
      .filter(
        (row) =>
          (!options.includeArchived && row.archived === 1) ||
          (!options.includeHidden && row.hidden === 1),
      )
      .map((row) => row.id),
  );
  const childIdsByParent = new Map<string, string[]>();
  for (const row of rows) {
    if (row.parentId === null) continue;
    const siblings = childIdsByParent.get(row.parentId);
    if (siblings === undefined) childIdsByParent.set(row.parentId, [row.id]);
    else if (!siblings.includes(row.id)) siblings.push(row.id);
  }
  const knownIds = new Set(rows.map((row) => row.id));
  const result: Array<{ threadId: string; descendantIds: string[] }> = [];
  for (const threadId of new Set(threadIds)) {
    if (!knownIds.has(threadId)) continue;
    const visited = new Set([threadId]);
    const descendantIds: string[] = [];
    for (let index = -1; index < descendantIds.length; index += 1) {
      const parentId = index < 0 ? threadId : descendantIds[index]!;
      for (const childId of childIdsByParent.get(parentId) ?? []) {
        if (visited.has(childId)) continue;
        visited.add(childId);
        descendantIds.push(childId);
      }
    }
    result.push({
      threadId,
      descendantIds: descendantIds.filter((id) => !omittedIds.has(id)),
    });
  }
  return result;
}

function lifecycleThreadTreeIds(seed: SQL): SQL {
  return sql`(WITH RECURSIVE owned(id) AS (
    ${seed} UNION SELECT t.id FROM threads t JOIN owned ON t.lifecycle_owner_thread_id = owned.id
  ) SELECT id FROM owned)`;
}

function lifecycleThreadTreeIdsForThread(threadId: string): SQL {
  return lifecycleThreadTreeIds(sql`SELECT ${threadId}`);
}

function deletionThreadTreeIds(seed: SQL): SQL {
  return sql`(WITH RECURSIVE descendants(id) AS (
    ${seed} UNION SELECT t.id FROM threads t JOIN descendants
      ON t.lifecycle_owner_thread_id = descendants.id OR t.parent_thread_id = descendants.id
  ) SELECT id FROM descendants)`;
}

function deletionThreadTreeIdsForThread(threadId: string): SQL {
  return deletionThreadTreeIds(sql`SELECT ${threadId}`);
}

function deletionThreadTreeIdsForProject(projectId: string): SQL {
  return deletionThreadTreeIds(
    sql`SELECT id FROM threads WHERE project_id = ${projectId}`,
  );
}

const prepareLifecycleThreadDependents = (db: DbQueryConnection) =>
  db
    .select()
    .from(threads)
    .where(eq(threads.lifecycleOwnerThreadId, placeholder("id")))
    .prepare();

export function listLifecycleThreadDependents(
  db: DbQueryConnection,
  id: string,
) {
  return prepareCachedQuery(db, prepareLifecycleThreadDependents).all({ id });
}

export function listThreadDeletionTree(db: DbQueryConnection, id: string) {
  return db
    .select()
    .from(threads)
    .where(inArray(threads.id, deletionThreadTreeIdsForThread(id)))
    .all();
}

export function markThreadDeleted(
  db: ThreadWriteConnection,
  notifier: DbNotifier,
  args: MarkThreadDeletedArgs,
) {
  const updated = db
    .update(threads)
    .set({
      deletedAt: args.deletedAt ?? Date.now(),
      updatedAt: Date.now(),
    })
    .where(
      and(
        inArray(threads.id, deletionThreadTreeIdsForThread(args.threadId)),
        isNull(threads.deletedAt),
      ),
    )
    .returning()
    .all();
  for (const thread of updated) {
    notifier.notifyThread(thread.id, ["thread-deleted"], {
      projectId: thread.projectId,
    });
    notifier.notifyProject(thread.projectId, ["threads-changed"]);
  }
  return (
    updated.find((thread) => thread.id === args.threadId) ??
    getThread(db, args.threadId)
  );
}

export function markThreadStorageDeleted(
  db: ThreadWriteConnection,
  args: { threadId: string },
) {
  return (
    db
      .update(threads)
      .set({ storageDeletedAt: Date.now() })
      .where(eq(threads.id, args.threadId))
      .returning()
      .get() ?? null
  );
}

export function archiveThread(
  db: ThreadWriteConnection,
  notifier: DbNotifier,
  id: string,
) {
  const now = Date.now();
  const updated = db.transaction((tx) => {
    const archived = tx
      .update(threads)
      .set({ archivedAt: now, updatedAt: now })
      .where(
        and(
          inArray(threads.id, lifecycleThreadTreeIdsForThread(id)),
          liveThread,
        ),
      )
      .returning()
      .all();
    markThreadPruningPolicyWork(
      tx,
      archived.map((thread) => thread.id),
      "rate-limits",
    );
    return archived;
  });
  for (const thread of updated) {
    notifier.notifyThread(thread.id, ["archived-changed"], {
      projectId: thread.projectId,
    });
  }
  const root = updated.find((thread) => thread.id === id) ?? getThread(db, id);
  return root?.deletedAt === null ? root : null;
}

export function unarchiveThread(
  db: DbConnection,
  notifier: DbNotifier,
  id: string,
) {
  const updated = db.transaction(
    (tx) => {
      const current = getThread(tx, id);
      if (current?.deletedAt !== null) return null;
      if (current.lifecycleOwnerThreadId) {
        const owner = getThread(tx, current.lifecycleOwnerThreadId);
        if (!owner || owner.archivedAt !== null || owner.deletedAt !== null)
          return null;
      }
      const now = Date.now();
      const unarchived = tx
        .update(threads)
        .set({ archivedAt: null, updatedAt: now })
        .where(and(eq(threads.id, id), isNotNull(threads.archivedAt)))
        .returning()
        .get();
      if (unarchived)
        markThreadPruningPolicyWork(tx, [unarchived.id], "rate-limits");
      return unarchived;
    },
    { behavior: "immediate" },
  );
  if (updated) {
    notifier.notifyThread(id, ["archived-changed"], {
      projectId: updated.projectId,
    });
  }
  return updated ?? null;
}

export interface TurnStartDeadlineCandidate {
  environmentId: string;
  hostId: string;
  threadId: string;
}

function awaitingTurnStartPastDeadline(deadline: number) {
  return and(
    eq(threads.status, "active"),
    isNull(threads.deletedAt),
    lte(threads.statusChangedAt, deadline),
    sql`COALESCE((
      SELECT latest.created_at
      FROM ${events} AS latest INDEXED BY events_thread_type_sequence_idx
      WHERE latest.thread_id = ${threads.id}
        AND latest.type = 'turn/completed'
      ORDER BY latest.sequence DESC
      LIMIT 1
    ), ${deadline}) <= ${deadline}`,
  );
}

export function listTurnStartDeadlineCandidates(
  db: DbQueryConnection,
  args: { deadline: number },
): TurnStartDeadlineCandidate[] {
  return db
    .select({
      environmentId: environments.id,
      hostId: environments.hostId,
      threadId: threads.id,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(awaitingTurnStartPastDeadline(args.deadline))
    .all();
}

export function isThreadAwaitingTurnStartPastDeadline(
  db: DbQueryConnection,
  args: { deadline: number; threadId: string },
): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.id, args.threadId),
          awaitingTurnStartPastDeadline(args.deadline),
        ),
      )
      .get() !== undefined
  );
}

export const FORK_HISTORY_COPY_MARK = "copying";

const prepareGetThreadStatus = (db: DbQueryConnection) =>
  db
    .select({ status: threads.status })
    .from(threads)
    .where(eq(threads.id, placeholder("threadId")))
    .prepare();

export function getThreadStatus(
  db: DbQueryConnection,
  threadId: string,
): ThreadStatus | null {
  return (
    prepareCachedQuery(db, prepareGetThreadStatus).get({ threadId })?.status ??
    null
  );
}

export function setProvisioningThreadStartupContext(
  db: DbQueryConnection,
  args: {
    provisioningId: string;
    replace: boolean;
    startupContext: string;
    threadId: string;
  },
): boolean {
  return (
    db
      .update(threads)
      .set({ startupContext: args.startupContext })
      .where(
        and(
          eq(threads.id, args.threadId),
          inArray(threads.status, ["starting", "stopping"]),
          args.replace
            ? undefined
            : or(
                isNull(threads.startupContext),
                sql`json_extract(${threads.startupContext}, '$.kind') = 'provisioning' AND json_extract(${threads.startupContext}, '$.state.provisioningId') = ${args.provisioningId}`,
              ),
        ),
      )
      .run().changes > 0
  );
}

export function markThreadProvisioningStartupContextDispatched(
  db: DbQueryConnection,
  args: { provisioningId: string; threadId: string },
): void {
  db.update(threads)
    .set({
      startupContext: sql`json_set(${threads.startupContext}, '$.kind', 'dispatched')`,
    })
    .where(
      and(
        eq(threads.id, args.threadId),
        sql`json_extract(${threads.startupContext}, '$.state.provisioningId') = ${args.provisioningId}`,
      ),
    )
    .run();
}

export function clearThreadForkHistoryCopyMark(
  db: DbQueryConnection,
  threadId: string,
): void {
  db.update(threads)
    .set({
      startupContext: sql`json_remove(${threads.startupContext}, '$.historyCopy')`,
    })
    .where(eq(threads.id, threadId))
    .run();
}

export function listThreadIdsCopyingForkHistory(
  db: DbQueryConnection,
): string[] {
  return db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        isNull(threads.deletedAt),
        sql`(CASE WHEN json_valid(${threads.startupContext}) THEN json_extract(${threads.startupContext}, '$.historyCopy') END) = ${FORK_HISTORY_COPY_MARK}`,
      ),
    )
    .all()
    .map((row) => row.id);
}

const prepareIsThreadCopyingForkHistory = (db: DbQueryConnection) =>
  db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.id, placeholder("threadId")),
        isNull(threads.deletedAt),
        sql`json_extract(${threads.startupContext}, '$.historyCopy') = ${FORK_HISTORY_COPY_MARK}`,
      ),
    )
    .prepare();

export function isThreadCopyingForkHistory(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    prepareCachedQuery(db, prepareIsThreadCopyingForkHistory).get({
      threadId,
    }) !== undefined
  );
}

export function hasLiveChildThread(
  db: DbQueryConnection,
  parentThreadId: string,
): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .where(and(eq(threads.parentThreadId, parentThreadId), liveThread))
      .limit(1)
      .get() !== undefined
  );
}

export function listStartingThreadIds(db: DbQueryConnection): string[] {
  return db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.status, "starting"), isNull(threads.deletedAt)))
    .all()
    .map((row) => row.id);
}

export function listActiveThreadIdsOnHost(
  db: DbQueryConnection,
  args: { hostId: string; includeStopping: boolean },
): string[] {
  return db
    .select({ threadId: threads.id })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        inArray(
          threads.status,
          args.includeStopping ? ["active", "stopping"] : ["active"],
        ),
        isNull(threads.deletedAt),
      ),
    )
    .all()
    .map((row) => row.threadId);
}

export interface ThreadIdStatusRow {
  id: string;
  status: ThreadStatus;
}

export function listNonDeletedThreadStatusesOnHost(
  db: DbQueryConnection,
  args: { hostId: string; statuses: readonly ThreadStatus[] },
): ThreadIdStatusRow[] {
  return db
    .select({ id: threads.id, status: threads.status })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        isNull(threads.deletedAt),
        inArray(threads.status, [...args.statuses]),
      ),
    )
    .all();
}

export function listNonDeletedThreadIdsForProviderInStatuses(
  db: DbQueryConnection,
  args: { providerId: string; statuses: readonly ThreadStatus[] },
): string[] {
  return db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        inArray(threads.status, [...args.statuses]),
        eq(threads.providerId, args.providerId),
        isNull(threads.deletedAt),
      ),
    )
    .all()
    .map((row) => row.id);
}

export function listLiveThreadStatusesOnHost(
  db: DbQueryConnection,
  args: { hostId: string; statuses: readonly ThreadStatus[] },
): ThreadIdStatusRow[] {
  return db
    .select({ id: threads.id, status: threads.status })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        inArray(threads.status, [...args.statuses]),
        liveThread,
      ),
    )
    .all();
}

export interface DeletedThreadAwaitingPurgeRow {
  environmentId: string | null;
  id: string;
  storageDeletedAt: number | null;
}

export function listDeletedThreadsAwaitingPurge(
  db: DbQueryConnection,
): DeletedThreadAwaitingPurgeRow[] {
  return db
    .select({
      environmentId: threads.environmentId,
      id: threads.id,
      storageDeletedAt: threads.storageDeletedAt,
    })
    .from(threads)
    .where(
      and(
        isNotNull(threads.deletedAt),
        notExists(
          db
            .select({ threadId: threadPurges.threadId })
            .from(threadPurges)
            .where(eq(threadPurges.threadId, threads.id)),
        ),
      ),
    )
    .all();
}

export interface DeletedThreadAwaitingPurgeOnHostRow {
  environmentId: string;
  id: string;
  storageDeletedAt: number | null;
}

export function listDeletedThreadsAwaitingPurgeOnHost(
  db: DbQueryConnection,
  args: { hostId: string },
): DeletedThreadAwaitingPurgeOnHostRow[] {
  return db
    .select({
      environmentId: environments.id,
      id: threads.id,
      storageDeletedAt: threads.storageDeletedAt,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        isNotNull(threads.deletedAt),
        notExists(
          db
            .select({ threadId: threadPurges.threadId })
            .from(threadPurges)
            .where(eq(threadPurges.threadId, threads.id)),
        ),
      ),
    )
    .all();
}

export interface ProjectDeletionThreadRow {
  deletedAt: number | null;
  environmentId: string | null;
  id: string;
  purgeRequestedAt: number | null;
  status: ThreadStatus;
  storageDeletedAt: number | null;
}

export function listProjectDeletionThreads(
  db: DbQueryConnection,
  args: { projectId: string },
): ProjectDeletionThreadRow[] {
  return db
    .select({
      deletedAt: threads.deletedAt,
      environmentId: threads.environmentId,
      id: threads.id,
      purgeRequestedAt: threadPurges.requestedAt,
      status: threads.status,
      storageDeletedAt: threads.storageDeletedAt,
    })
    .from(threads)
    .leftJoin(threadPurges, eq(threadPurges.threadId, threads.id))
    .where(inArray(threads.id, deletionThreadTreeIdsForProject(args.projectId)))
    .all();
}

export function hasProjectThreads(
  db: DbQueryConnection,
  projectId: string,
): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.projectId, projectId))
      .get() !== undefined
  );
}
