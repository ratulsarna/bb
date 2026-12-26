import { sql } from "drizzle-orm";
import type { DbConnection } from "../connection.js";
import { listActiveBackgroundTaskCountsByThreadIds } from "./events.js";
import {
  listThreadsWithPendingInteractionState,
  type SidebarThreadCursor,
  type ThreadWithPendingInteractionState,
} from "./threads.js";

interface SidebarTopologyRow {
  id: string;
  parentThreadId: string | null;
  sectionId: string | null;
  status: string;
  isPinned: 0 | 1;
  latestAttentionAt: number;
  createdAt: number;
}

interface SidebarTopologyGraph {
  rows: SidebarTopologyRow[];
  byId: Map<string, SidebarTopologyRow>;
  childrenByParent: Map<string, SidebarTopologyRow[]>;
  effectivePinnedIds: Set<string>;
  descendantCount(id: string): number;
}

export interface SidebarSummaryThreadsResult {
  threads: ThreadWithPendingInteractionState[];
  childCounts: Record<string, number>;
}

export interface SidebarCompactSummaryPageOptions {
  cursor: SidebarThreadCursor | null;
  limit: number;
  sectionId?: string | null;
  includePinnedRoots?: boolean;
  expandedThreadIds?: readonly string[];
  includeThreadIds?: readonly string[];
}

export interface SidebarCompactSummaryPageResult extends SidebarSummaryThreadsResult {
  nextCursor: SidebarThreadCursor | null;
}

export interface SidebarThreadSubtreeResult {
  rootThreadId: string;
  threads: ThreadWithPendingInteractionState[];
}

function listVisibleSidebarTopology(db: DbConnection): SidebarTopologyRow[] {
  return db.all<SidebarTopologyRow>(sql`
    SELECT
      t.id AS id,
      t.parent_thread_id AS parentThreadId,
      t.section_id AS sectionId,
      t.status AS status,
      CASE WHEN t.pinned_at IS NOT NULL THEN 1 ELSE 0 END AS isPinned,
      t.latest_attention_at AS latestAttentionAt,
      t.created_at AS createdAt
    FROM threads t
    JOIN projects p ON p.id = t.project_id
    WHERE t.archived_at IS NULL
      AND t.deleted_at IS NULL
      AND t.visibility = 'visible'
      AND p.deleted_at IS NULL
      AND p.kind IN ('standard', 'personal')
  `);
}

function listAttentionChildThreadIds(db: DbConnection): Set<string> {
  const result = new Set<string>();
  const pendingRows = db.all<{ threadId: string }>(sql`
    SELECT DISTINCT i.thread_id AS threadId
    FROM pending_interactions i
    JOIN threads t ON t.id = i.thread_id
    WHERE i.status = 'pending'
      AND t.archived_at IS NULL
      AND t.deleted_at IS NULL
      AND t.visibility = 'visible'
      AND t.parent_thread_id IS NOT NULL
  `);
  for (const row of pendingRows) {
    result.add(row.threadId);
  }
  const bgCandidateRows = db.all<{ threadId: string }>(sql`
    SELECT DISTINCT e.thread_id AS threadId
    FROM events e INDEXED BY events_background_task_thread_type_item_sequence_idx
    JOIN threads t ON t.id = e.thread_id
    WHERE e.item_kind = 'backgroundTask'
      AND t.archived_at IS NULL
      AND t.deleted_at IS NULL
      AND t.visibility = 'visible'
      AND t.parent_thread_id IS NOT NULL
  `);
  if (bgCandidateRows.length > 0) {
    const counts = listActiveBackgroundTaskCountsByThreadIds(db, {
      threadIds: bgCandidateRows.map((row) => row.threadId),
    });
    for (const row of counts) {
      if (
        row.activeWorkflowCount > 0 ||
        row.activeBackgroundAgentCount > 0 ||
        row.activeBackgroundCommandCount > 0
      ) {
        result.add(row.threadId);
      }
    }
  }
  return result;
}

function buildSidebarTopologyGraph(
  rows: SidebarTopologyRow[],
): SidebarTopologyGraph {
  const byId = new Map<string, SidebarTopologyRow>();
  for (const row of rows) {
    byId.set(row.id, row);
  }
  const childrenByParent = new Map<string, SidebarTopologyRow[]>();
  for (const row of rows) {
    if (row.parentThreadId === null || !byId.has(row.parentThreadId)) continue;
    const bucket = childrenByParent.get(row.parentThreadId);
    if (bucket === undefined) {
      childrenByParent.set(row.parentThreadId, [row]);
    } else {
      bucket.push(row);
    }
  }

  const effectivePinnedIds = new Set<string>();
  const pinnedStack: string[] = [];
  for (const row of rows) {
    if (row.isPinned === 1 && !effectivePinnedIds.has(row.id)) {
      effectivePinnedIds.add(row.id);
      pinnedStack.push(row.id);
    }
  }
  while (pinnedStack.length > 0) {
    const currentId = pinnedStack.pop()!;
    for (const child of childrenByParent.get(currentId) ?? []) {
      if (effectivePinnedIds.has(child.id)) continue;
      effectivePinnedIds.add(child.id);
      pinnedStack.push(child.id);
    }
  }

  const memoCounts = new Map<string, number>();
  const visiting = new Set<string>();
  function descendantCount(id: string): number {
    const cached = memoCounts.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const inPinned = effectivePinnedIds.has(id);
    let total = 0;
    for (const child of childrenByParent.get(id) ?? []) {
      if (!inPinned && effectivePinnedIds.has(child.id)) continue;
      if (visiting.has(child.id)) continue;
      total += 1 + descendantCount(child.id);
    }
    visiting.delete(id);
    memoCounts.set(id, total);
    return total;
  }

  return {
    rows,
    byId,
    childrenByParent,
    effectivePinnedIds,
    descendantCount,
  };
}

function isLiveChildStatus(status: string): boolean {
  return status !== "idle" && status !== "error";
}

function resolveSectionRootId(
  graph: SidebarTopologyGraph,
  threadId: string,
): string {
  const inPinned = graph.effectivePinnedIds.has(threadId);
  const visited = new Set<string>();
  let currentId = threadId;
  while (true) {
    if (visited.has(currentId)) return currentId;
    visited.add(currentId);
    const current = graph.byId.get(currentId);
    if (current === undefined || current.parentThreadId === null) {
      return currentId;
    }
    const parent = graph.byId.get(current.parentThreadId);
    if (parent === undefined) return currentId;
    if (inPinned && !graph.effectivePinnedIds.has(parent.id)) {
      return currentId;
    }
    currentId = parent.id;
  }
}

function addAncestorChainWithinSection(
  graph: SidebarTopologyGraph,
  threadId: string,
  target: Set<string>,
): void {
  const inPinned = graph.effectivePinnedIds.has(threadId);
  const visited = new Set<string>();
  let currentId: string | null = threadId;
  while (currentId !== null && !visited.has(currentId)) {
    visited.add(currentId);
    const row = graph.byId.get(currentId);
    if (row === undefined) break;
    target.add(row.id);
    if (row.parentThreadId === null) break;
    const parent = graph.byId.get(row.parentThreadId);
    if (parent === undefined) break;
    if (inPinned && !graph.effectivePinnedIds.has(parent.id)) break;
    currentId = parent.id;
  }
}

function addDescendantsWithinSection(
  graph: SidebarTopologyGraph,
  rootId: string,
  target: Set<string>,
): void {
  const inPinned = graph.effectivePinnedIds.has(rootId);
  const stack = [rootId];
  const visited = new Set<string>([rootId]);
  target.add(rootId);
  while (stack.length > 0) {
    const currentId = stack.pop()!;
    for (const child of graph.childrenByParent.get(currentId) ?? []) {
      if (!inPinned && graph.effectivePinnedIds.has(child.id)) continue;
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      target.add(child.id);
      stack.push(child.id);
    }
  }
}

function buildChildCountsForIncluded(
  graph: SidebarTopologyGraph,
  includedIds: ReadonlySet<string>,
): Record<string, number> {
  const childCounts: Record<string, number> = {};
  for (const id of includedIds) {
    const count = graph.descendantCount(id);
    if (count > 0) {
      childCounts[id] = count;
    }
  }
  return childCounts;
}

export function listSidebarBootstrapSummaryThreads(
  db: DbConnection,
  options: {
    expandedThreadIds?: readonly string[];
    includeThreadIds?: readonly string[];
  } = {},
): SidebarSummaryThreadsResult {
  const rows = listVisibleSidebarTopology(db);
  if (rows.length === 0) {
    return { threads: [], childCounts: {} };
  }
  const graph = buildSidebarTopologyGraph(rows);
  const attentionChildIds = listAttentionChildThreadIds(db);
  const includedIds = new Set<string>();

  for (const row of rows) {
    const isRoot =
      row.parentThreadId === null || !graph.byId.has(row.parentThreadId);
    if (isRoot || row.isPinned === 1) {
      includedIds.add(row.id);
    }
    if (
      !isRoot &&
      (isLiveChildStatus(row.status) || attentionChildIds.has(row.id))
    ) {
      addAncestorChainWithinSection(graph, row.id, includedIds);
    }
  }

  for (const includedId of options.includeThreadIds ?? []) {
    if (!graph.byId.has(includedId)) continue;
    addAncestorChainWithinSection(graph, includedId, includedIds);
  }

  for (const expandedId of options.expandedThreadIds ?? []) {
    if (!graph.byId.has(expandedId)) continue;
    addAncestorChainWithinSection(graph, expandedId, includedIds);
    addDescendantsWithinSection(graph, expandedId, includedIds);
  }

  return {
    threads: listThreadsWithPendingInteractionState(db, {
      threadIds: [...includedIds],
      archived: false,
    }),
    childCounts: buildChildCountsForIncluded(graph, includedIds),
  };
}

function compareCompactCursor(
  left: SidebarThreadCursor,
  right: SidebarThreadCursor,
): number {
  if (left.inactive !== right.inactive) return left.inactive - right.inactive;
  if (left.attentionAt !== right.attentionAt) {
    return right.attentionAt - left.attentionAt;
  }
  if (left.createdAt !== right.createdAt) {
    return right.createdAt - left.createdAt;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function isAfterCursor(
  candidate: SidebarThreadCursor,
  cursor: SidebarThreadCursor,
): boolean {
  return compareCompactCursor(candidate, cursor) > 0;
}

export function listSidebarCompactSummaryPage(
  db: DbConnection,
  {
    cursor,
    limit,
    sectionId,
    includePinnedRoots = false,
    expandedThreadIds = [],
    includeThreadIds = [],
  }: SidebarCompactSummaryPageOptions,
): SidebarCompactSummaryPageResult {
  const rows = listVisibleSidebarTopology(db);
  if (rows.length === 0) {
    return { threads: [], childCounts: {}, nextCursor: null };
  }
  const graph = buildSidebarTopologyGraph(rows);

  const rootCandidates: SidebarThreadCursor[] = [];
  for (const row of rows) {
    if (row.isPinned === 1) continue;
    const isRoot =
      row.parentThreadId === null || !graph.byId.has(row.parentThreadId);
    if (!isRoot) continue;
    if (sectionId !== undefined && row.sectionId !== sectionId) continue;
    const entry: SidebarThreadCursor = {
      id: row.id,
      inactive: row.status === "active" ? 0 : 1,
      attentionAt: row.status === "active" ? 0 : row.latestAttentionAt,
      createdAt: row.createdAt,
    };
    if (cursor === null || isAfterCursor(entry, cursor)) {
      rootCandidates.push(entry);
    }
  }
  rootCandidates.sort(compareCompactCursor);

  const pageRoots = rootCandidates.slice(0, limit);
  const nextCursor =
    rootCandidates.length > limit ? (pageRoots.at(-1) ?? null) : null;

  const allowedRootIds = new Set<string>(pageRoots.map((root) => root.id));
  const includedIds = new Set<string>(allowedRootIds);

  if (includePinnedRoots) {
    for (const row of rows) {
      if (row.isPinned !== 1) continue;
      const pinnedRootId = resolveSectionRootId(graph, row.id);
      allowedRootIds.add(pinnedRootId);
      addAncestorChainWithinSection(graph, row.id, includedIds);
    }
  }

  if (allowedRootIds.size === 0) {
    return { threads: [], childCounts: {}, nextCursor: null };
  }

  const attentionChildIds = listAttentionChildThreadIds(db);
  for (const row of rows) {
    if (!isLiveChildStatus(row.status) && !attentionChildIds.has(row.id)) {
      continue;
    }
    const sectionRootId = resolveSectionRootId(graph, row.id);
    if (!allowedRootIds.has(sectionRootId)) continue;
    addAncestorChainWithinSection(graph, row.id, includedIds);
  }

  for (const includedId of includeThreadIds) {
    if (!graph.byId.has(includedId)) continue;
    const sectionRootId = resolveSectionRootId(graph, includedId);
    if (!allowedRootIds.has(sectionRootId)) continue;
    addAncestorChainWithinSection(graph, includedId, includedIds);
  }

  for (const expandedId of expandedThreadIds) {
    if (!graph.byId.has(expandedId)) continue;
    const sectionRootId = resolveSectionRootId(graph, expandedId);
    if (!allowedRootIds.has(sectionRootId)) continue;
    addAncestorChainWithinSection(graph, expandedId, includedIds);
    addDescendantsWithinSection(graph, expandedId, includedIds);
  }

  return {
    threads: listThreadsWithPendingInteractionState(db, {
      threadIds: [...includedIds],
      archived: false,
    }),
    childCounts: buildChildCountsForIncluded(graph, includedIds),
    nextCursor,
  };
}

export function listSidebarThreadSubtree(
  db: DbConnection,
  options: { threadId: string; includeAncestors?: boolean },
): SidebarThreadSubtreeResult | null {
  const target = db.get<{
    id: string;
    parentThreadId: string | null;
    archivedAt: number | null;
    visibility: string;
    isPinned: 0 | 1;
  }>(sql`
    SELECT
      t.id AS id,
      t.parent_thread_id AS parentThreadId,
      t.archived_at AS archivedAt,
      t.visibility AS visibility,
      CASE WHEN t.pinned_at IS NOT NULL THEN 1 ELSE 0 END AS isPinned
    FROM threads t
    JOIN projects p ON p.id = t.project_id
    WHERE t.id = ${options.threadId}
      AND t.deleted_at IS NULL
      AND p.deleted_at IS NULL
      AND p.kind IN ('standard', 'personal')
  `);
  if (target === undefined) {
    return null;
  }
  if (target.archivedAt !== null || target.visibility !== "visible") {
    return { rootThreadId: target.id, threads: [] };
  }

  let rootThreadId = target.id;
  let rootIsPinned = target.isPinned === 1;

  if (options.includeAncestors === true) {
    const chain = db.all<{
      id: string;
      parentThreadId: string | null;
      isPinned: 0 | 1;
    }>(sql`
      WITH RECURSIVE ancestors(id, parent_thread_id, is_pinned) AS (
        SELECT t.id, t.parent_thread_id, CASE WHEN t.pinned_at IS NOT NULL THEN 1 ELSE 0 END
        FROM threads t
        JOIN projects p ON p.id = t.project_id
        WHERE t.id = ${target.id}
          AND t.archived_at IS NULL
          AND t.deleted_at IS NULL
          AND t.visibility = 'visible'
          AND p.deleted_at IS NULL
          AND p.kind IN ('standard', 'personal')
        UNION
        SELECT parent.id, parent.parent_thread_id, CASE WHEN parent.pinned_at IS NOT NULL THEN 1 ELSE 0 END
        FROM ancestors child
        JOIN threads parent ON parent.id = child.parent_thread_id
        JOIN projects p ON p.id = parent.project_id
        WHERE parent.archived_at IS NULL
          AND parent.deleted_at IS NULL
          AND parent.visibility = 'visible'
          AND p.deleted_at IS NULL
          AND p.kind IN ('standard', 'personal')
      )
      SELECT id, parent_thread_id AS parentThreadId, is_pinned AS isPinned FROM ancestors
    `);
    const chainById = new Map(chain.map((row) => [row.id, row]));
    const visited = new Set<string>();
    let current = chainById.get(target.id);
    let highestPinnedId: string | null = null;
    while (current !== undefined && !visited.has(current.id)) {
      visited.add(current.id);
      if (current.isPinned === 1) {
        highestPinnedId = current.id;
      }
      rootThreadId = current.id;
      rootIsPinned = current.isPinned === 1;
      current =
        current.parentThreadId === null
          ? undefined
          : chainById.get(current.parentThreadId);
    }
    if (highestPinnedId !== null) {
      rootThreadId = highestPinnedId;
      rootIsPinned = true;
    }
  }

  const pinnedClause = rootIsPinned ? sql`` : sql`AND child.pinned_at IS NULL`;
  const subtreeIds = db.all<{ id: string }>(sql`
    WITH RECURSIVE subtree(id) AS (
      SELECT ${rootThreadId}
      UNION
      SELECT child.id
      FROM subtree parent
      CROSS JOIN threads child ON child.parent_thread_id = parent.id
      JOIN projects p ON p.id = child.project_id
      WHERE child.archived_at IS NULL
        AND child.deleted_at IS NULL
        AND child.visibility = 'visible'
        AND p.deleted_at IS NULL
        AND p.kind IN ('standard', 'personal')
        ${pinnedClause}
    )
    SELECT id FROM subtree
  `);

  return {
    rootThreadId,
    threads: listThreadsWithPendingInteractionState(db, {
      threadIds: subtreeIds.map((row) => row.id),
      archived: false,
    }),
  };
}
