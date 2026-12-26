import { and, asc, eq, inArray, isNotNull, isNull, ne, or, placeholder, sql } from "drizzle-orm";
import type {
  EnvironmentHolder,
  EnvironmentProviderSelection,
  EnvironmentStatus,
  JsonValue,
} from "@bb/domain";
import { areHostPathsEqual, environmentHolderPluginId, environmentHolderThreadId, threadEnvironmentHolder } from "@bb/domain";
import {
  prepareCachedQuery,
  prepareCachedQueryVariant,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
} from "../connection.js";
import type { DbNotifier } from "../notifier.js";
import { environments, hosts, threadEnvironmentLinks, threads } from "../schema.js";
import { createEnvironmentId } from "../ids.js";
import { hostPathContains, hostPathEquals } from "./host-path-sql.js";
import { liveThread, threadHoldsEnvironment } from "./threads.js";
import { environmentHasLiveThreadLink } from "./thread-environment-links.js";

import { getEnvironment } from "./environment-lifecycle.js";

export {
  getEnvironment,
  recordEnvironmentCurrentBranch,
  updateEnvironmentMetadata,
} from "./environment-lifecycle.js";
export type {
  RecordEnvironmentCurrentBranchInput,
  UpdateEnvironmentMetadataInput,
} from "./environment-lifecycle.js";

type EnvironmentReadConnection = DbConnection | DbTransaction;
type EnvironmentWriteConnection = DbConnection | DbTransaction;
export type EnvironmentRow = typeof environments.$inferSelect;

export interface CreateEnvironmentInput {
  name?: string | null;
  projectId: string;
  hostId: string;
  path?: string | null;
  isGitRepo?: boolean;
  branchName?: string | null;
  baseBranch?: string | null;
  defaultBranch?: string | null;
  mergeBaseBranch?: string | null;
  status?: EnvironmentStatus;
  providerOwnsPath: boolean;
  environmentProvider?: {
    environmentProviderId: string;
    pluginId?: string;
    instanceKey: string | null;
    selection: EnvironmentProviderSelection;
  } | null;
}

export function createEnvironment(
  db: EnvironmentWriteConnection,
  notifier: DbNotifier,
  input: CreateEnvironmentInput,
) {
  const now = Date.now();
  const id = createEnvironmentId();
  const row = db
    .insert(environments)
    .values({
      id,
      name: input.name ?? null,
      projectId: input.projectId,
      hostId: input.hostId,
      path: input.path ?? null,
      isGitRepo: input.isGitRepo ?? false,
      branchName: input.branchName ?? null,
      baseBranch: input.baseBranch ?? null,
      defaultBranch: input.defaultBranch ?? null,
      mergeBaseBranch: input.mergeBaseBranch ?? null,
      environmentProviderId:
        input.environmentProvider?.environmentProviderId ?? null,
      environmentProviderPluginId: input.environmentProvider?.pluginId ?? null,
      environmentProviderSelection:
        input.environmentProvider?.selection ?? null,
      environmentProviderInstanceKey:
        input.environmentProvider?.instanceKey ?? null,
      providerOwnsPath: input.providerOwnsPath,
      status: input.status ?? "provisioning",
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  notifier.notifyEnvironment(id, ["environment-created"]);
  return row;
}

export function findProjectEnvironmentByHostPath(
  db: DbConnection,
  projectId: string,
  hostId: string,
  path: string,
) {
  return (
    db
      .select()
      .from(environments)
      .where(
        and(
          eq(environments.projectId, projectId),
          eq(environments.hostId, hostId),
          hostPathEquals(environments.path, path),
        ),
      )
      .get() ?? null
  );
}

export interface FindForeignManagedEnvironmentAtHostPathArgs {
  hostId: string;
  path: string;
  projectId: string;
}

export function findProviderEnvironmentContainingPath(
  db: DbConnection,
  path: string,
) {
  return (
    db
      .select()
      .from(environments)
      .where(
        and(
          hostPathContains(environments.path, path),
          eq(environments.providerOwnsPath, true),
          ne(environments.status, "destroyed"),
        ),
      )
      .get() ?? null
  );
}

export function findForeignManagedEnvironmentAtHostPath(
  db: DbConnection,
  args: FindForeignManagedEnvironmentAtHostPathArgs,
) {
  return (
    db
      .select()
      .from(environments)
      .where(
        and(
          eq(environments.hostId, args.hostId),
          hostPathContains(environments.path, args.path),
          eq(environments.providerOwnsPath, true),
          ne(environments.projectId, args.projectId),
          ne(environments.status, "destroyed"),
        ),
      )
      .get() ?? null
  );
}

export interface ListEnvironmentsFilters {
  environmentProviderId?: string;
  heldBy?: EnvironmentHolder;
  hostId?: string;
  instanceKey?: string;
  limit?: number;
  offset?: number;
  path?: string;
  projectId?: string;
  statuses?: readonly EnvironmentStatus[];
}

const ENVIRONMENT_LIST_COLUMNS = {
  id: environments.id,
  name: environments.name,
  projectId: environments.projectId,
  hostId: environments.hostId,
  path: environments.path,
  additionalPaths: environments.additionalPaths,
  isGitRepo: environments.isGitRepo,
  isWorktree: environments.isWorktree,
  branchName: environments.branchName,
  baseBranch: environments.baseBranch,
  defaultBranch: environments.defaultBranch,
  mergeBaseBranch: environments.mergeBaseBranch,
  environmentProviderId: environments.environmentProviderId,
  providerOwnsPath: environments.providerOwnsPath,
  environmentProviderSelection: environments.environmentProviderSelection,
  environmentProviderInstanceKey: environments.environmentProviderInstanceKey,
  retireAt: environments.retireAt,
  teardownAttempt: environments.teardownAttempt,
  teardownStatus: environments.teardownStatus,
  teardownMessage: environments.teardownMessage,
  heldBy: environments.heldBy,
  statusMessage: environments.statusMessage,
  status: environments.status,
  createdAt: environments.createdAt,
  updatedAt: environments.updatedAt,
} as const;

export type EnvironmentListRow = Pick<
  EnvironmentRow,
  keyof typeof ENVIRONMENT_LIST_COLUMNS
>;

function buildListEnvironmentsDynamicConditions(
  filters: ListEnvironmentsFilters,
) {
  return [
    filters.projectId === undefined
      ? undefined
      : eq(environments.projectId, filters.projectId),
    filters.hostId === undefined
      ? undefined
      : eq(environments.hostId, filters.hostId),
    filters.environmentProviderId === undefined
      ? undefined
      : eq(environments.environmentProviderId, filters.environmentProviderId),
    filters.heldBy === undefined
      ? undefined
      : eq(environments.heldBy, filters.heldBy),
    filters.instanceKey === undefined
      ? undefined
      : eq(environments.environmentProviderInstanceKey, filters.instanceKey),
    filters.path === undefined
      ? undefined
      : hostPathEquals(environments.path, filters.path),
    filters.statuses === undefined
      ? undefined
      : inArray(environments.status, [...filters.statuses]),
  ].filter((condition) => condition !== undefined);
}

function buildCachedListEnvironmentsPlan(
  prefix: "full" | "list",
  filters: ListEnvironmentsFilters,
) {
  const statusCount = filters.statuses?.length ?? -1;
  const params: Record<string, string | number> = {};
  const flags: string[] = [prefix];
  if (filters.projectId !== undefined) {
    flags.push("p");
    params.projectId = filters.projectId;
  }
  if (filters.hostId !== undefined) {
    flags.push("h");
    params.hostId = filters.hostId;
  }
  if (filters.environmentProviderId !== undefined) {
    flags.push("ep");
    params.environmentProviderId = filters.environmentProviderId;
  }
  if (filters.heldBy !== undefined) {
    flags.push("hb");
    params.heldBy = filters.heldBy;
  }
  if (filters.instanceKey !== undefined) {
    flags.push("ik");
    params.instanceKey = filters.instanceKey;
  }
  if (statusCount >= 0) {
    flags.push(`s${statusCount}`);
    filters.statuses!.forEach((status, index) => {
      params[`status${index}`] = status;
    });
  }
  if (filters.limit !== undefined) {
    flags.push("l");
    params.limit = filters.limit;
  }
  if (filters.offset !== undefined) {
    flags.push("o");
    params.offset = filters.offset;
  }
  return {
    key: `environments.list:${flags.join(":")}`,
    params,
    statusCount,
  };
}

function buildPlaceholderListConditions(
  filters: ListEnvironmentsFilters,
  statusCount: number,
) {
  const conditions = [
    filters.projectId === undefined
      ? undefined
      : eq(environments.projectId, placeholder("projectId")),
    filters.hostId === undefined
      ? undefined
      : eq(environments.hostId, placeholder("hostId")),
    filters.environmentProviderId === undefined
      ? undefined
      : eq(
          environments.environmentProviderId,
          placeholder("environmentProviderId"),
        ),
    filters.heldBy === undefined
      ? undefined
      : eq(environments.heldBy, placeholder("heldBy")),
    filters.instanceKey === undefined
      ? undefined
      : eq(
          environments.environmentProviderInstanceKey,
          placeholder("instanceKey"),
        ),
    statusCount <= 0
      ? undefined
      : statusCount === 1
        ? eq(environments.status, placeholder("status0"))
        : inArray(
            environments.status,
            Array.from({ length: statusCount }, (_, index) =>
              placeholder(`status${index}`),
            ),
          ),
  ].filter((condition) => condition !== undefined);
  return conditions.length === 0 ? undefined : and(...conditions);
}

export function listEnvironments(
  db: DbConnection,
  filters: ListEnvironmentsFilters = {},
): EnvironmentRow[] {
  if (
    (filters.statuses !== undefined && filters.statuses.length === 0) ||
    filters.limit === 0
  ) {
    return [];
  }
  if (filters.path !== undefined) {
    const conditions = buildListEnvironmentsDynamicConditions(filters);
    const query = db
      .select()
      .from(environments)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(asc(environments.createdAt), asc(environments.id))
      .$dynamic();
    const limited =
      filters.limit === undefined ? query : query.limit(filters.limit);
    const paged =
      filters.offset === undefined ? limited : limited.offset(filters.offset);
    return paged.all();
  }
  const plan = buildCachedListEnvironmentsPlan("full", filters);
  const prepared = prepareCachedQueryVariant(db, plan.key, (connection) => {
    const query = connection
      .select()
      .from(environments)
      .where(buildPlaceholderListConditions(filters, plan.statusCount))
      .orderBy(asc(environments.createdAt), asc(environments.id))
      .$dynamic();
    const limited =
      filters.limit === undefined ? query : query.limit(placeholder("limit"));
    const paged =
      filters.offset === undefined
        ? limited
        : limited.offset(placeholder("offset"));
    return paged.prepare();
  });
  return prepared.all(plan.params);
}

export function listEnvironmentListRows(
  db: DbConnection,
  filters: ListEnvironmentsFilters = {},
): EnvironmentListRow[] {
  if (
    (filters.statuses !== undefined && filters.statuses.length === 0) ||
    filters.limit === 0
  ) {
    return [];
  }
  if (filters.path !== undefined) {
    const conditions = buildListEnvironmentsDynamicConditions(filters);
    const query = db
      .select(ENVIRONMENT_LIST_COLUMNS)
      .from(environments)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(asc(environments.createdAt), asc(environments.id))
      .$dynamic();
    const limited =
      filters.limit === undefined ? query : query.limit(filters.limit);
    const paged =
      filters.offset === undefined ? limited : limited.offset(filters.offset);
    return paged.all();
  }
  const plan = buildCachedListEnvironmentsPlan("list", filters);
  const prepared = prepareCachedQueryVariant(db, plan.key, (connection) => {
    const query = connection
      .select(ENVIRONMENT_LIST_COLUMNS)
      .from(environments)
      .where(buildPlaceholderListConditions(filters, plan.statusCount))
      .orderBy(asc(environments.createdAt), asc(environments.id))
      .$dynamic();
    const limited =
      filters.limit === undefined ? query : query.limit(placeholder("limit"));
    const paged =
      filters.offset === undefined
        ? limited
        : limited.offset(placeholder("offset"));
    return paged.prepare();
  });
  return prepared.all(plan.params);
}

export function markHostEnvironmentsDestroyed(
  db: EnvironmentWriteConnection,
  notifier: DbNotifier,
  hostId: string,
): EnvironmentRow[] {
  const updated = db
    .update(environments)
    .set({
      path: null,
      resource: null,
      retireAt: null,
      status: "destroyed",
      teardownMessage: null,
      teardownStatus: "removed",
      updatedAt: Date.now(),
    })
    .where(eq(environments.hostId, hostId))
    .returning()
    .all();
  for (const environment of updated) {
    notifier.notifyEnvironment(environment.id, [
      "metadata-changed",
      "status-changed",
    ]);
  }
  return updated;
}

export interface ListRetiredLoadedEnvironmentIdsOnHostArgs {
  environmentIds: readonly string[];
  hostId: string;
}

export function listRetiredLoadedEnvironmentIdsOnHost(
  db: EnvironmentReadConnection,
  args: ListRetiredLoadedEnvironmentIdsOnHostArgs,
): string[] {
  const environmentIds = [...new Set(args.environmentIds)];
  if (environmentIds.length === 0) {
    return [];
  }

  const retainedRows = db
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        inArray(environments.id, environmentIds),
        eq(environments.hostId, args.hostId),
        ne(environments.status, "destroyed"),
      ),
    )
    .all();
  const retainedEnvironmentIds = new Set(
    retainedRows.map((environment) => environment.id),
  );

  return environmentIds.filter(
    (environmentId) => !retainedEnvironmentIds.has(environmentId),
  );
}

export function getPreparingEnvironment(db: EnvironmentWriteConnection, threadId: string) {
  return db.select().from(environments).where(eq(environments.ownerThreadId, threadId)).get() ?? null;
}

type EnvironmentReservation = Omit<typeof environments.$inferInsert, "id" | "createdAt" | "updatedAt" | "environmentProviderInstanceKey"> & {
  environmentProviderInstanceKey?: (environmentId: string) => string;
};

export function reserveEnvironment(db: EnvironmentWriteConnection, input: EnvironmentReservation) {
  return db.transaction((tx) => {
    if (input.ownerThreadId == null) throw new Error("Missing environment preparation owner");
    const existing = getPreparingEnvironment(tx, input.ownerThreadId);
    const now = Date.now();
    if (existing !== null) {
      if (existing.teardownStatus !== "removed") throw new Error("Previous environment cleanup is incomplete");
      return tx.update(environments).set({ ...input, environmentProviderInstanceKey: input.environmentProviderInstanceKey?.(existing.id) ?? null, path: null, resource: null, claimPath: input.claimPath ?? null, teardownStatus: null, teardownMessage: null, teardownAttempt: 0, retireAt: null, pendingLog: "", updatedAt: now }).where(eq(environments.id, existing.id)).returning().get()!;
    }
    const id = createEnvironmentId();
    return tx.insert(environments).values({ ...input, id, environmentProviderInstanceKey: input.environmentProviderInstanceKey?.(id) ?? null, createdAt: now, updatedAt: now }).returning().get();
  });
}

export function insertHeldEnvironment(db: EnvironmentWriteConnection, input: Omit<EnvironmentReservation, "ownerThreadId" | "heldBy" | "environmentProviderInstanceKey"> & { heldBy: EnvironmentHolder; environmentProviderInstanceKey: (environmentId: string) => string }) {
  return db.transaction((tx) => {
    const now = Date.now();
    const id = createEnvironmentId();
    const row = tx.insert(environments).values({ ...input, id, ownerThreadId: null, environmentProviderInstanceKey: input.environmentProviderInstanceKey(id), createdAt: now, updatedAt: now }).returning().get();
    const threadId = environmentHolderThreadId(input.heldBy);
    if (threadId !== null) tx.insert(threadEnvironmentLinks).values({ threadId, environmentId: id, origin: "made", createdAt: now }).run();
    return row;
  });
}

export function updatePreparingEnvironment(db: EnvironmentWriteConnection, row: EnvironmentRow): boolean {
  return db.update(environments).set({ ...row, updatedAt: Date.now() }).where(and(eq(environments.id, row.id), row.ownerThreadId === null ? isNull(environments.ownerThreadId) : eq(environments.ownerThreadId, row.ownerThreadId), eq(environments.attempt, row.attempt))).run().changes > 0;
}

const prepareListProviderLifecycleEnvironments = (db: DbQueryConnection) =>
  db
    .select()
    .from(environments)
    .where(
      and(
        eq(environments.environmentProviderId, placeholder("providerId")),
        sql`(${environments.status} <> 'destroyed' OR ${environments.teardownStatus} IS NOT 'removed')`,
        or(
          isNull(environments.ownerThreadId),
          isNotNull(environments.teardownStatus),
        ),
        sql`(${environments.teardownStatus} IS NOT NULL OR ${environments.heldBy} IS NULL OR ${environments.heldBy} LIKE 'thread:%')`,
        sql`NOT (${environments.ownerThreadId} IS NULL AND ${environments.teardownStatus} IS 'failed' AND ${environments.teardownMessage} IS ${placeholder("teardownMessage")} AND ${environments.environmentProviderPluginId} IS NOT ${placeholder("pluginId")})`,
        sql`(${environments.retireAt} IS NOT NULL OR ${environments.teardownStatus} IS NOT NULL OR NOT EXISTS (SELECT 1 FROM ${threads} WHERE ${threads.environmentId} = ${environments.id} AND ${liveThread}))`,
        sql`(${environments.teardownStatus} IS NOT NULL OR NOT EXISTS (SELECT 1 FROM ${threadEnvironmentLinks} INNER JOIN ${threads} ON ${threads.id} = ${threadEnvironmentLinks.threadId} WHERE ${threadEnvironmentLinks.environmentId} = ${environments.id} AND ${threadHoldsEnvironment}))`,
      ),
    )
    .prepare();

export function listProviderLifecycleEnvironments(
  db: EnvironmentWriteConnection,
  providerId: string,
  blocked: { pluginId: string; teardownMessage: string },
) {
  return prepareCachedQuery(db, prepareListProviderLifecycleEnvironments).all({
    providerId,
    pluginId: blocked.pluginId,
    teardownMessage: blocked.teardownMessage,
  });
}

export interface ListDueProviderLifecycleEnvironmentIdsOptions {
  pluginId: string;
  teardownMessage: string;
  now: number;
  retireGraceMs: number | null;
  maxTeardownAttempts: number;
}

function prepareListDueProviderLifecycleEnvironmentIds(
  db: DbQueryConnection,
  retireGraceIsNull: boolean,
) {
  return db
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.environmentProviderId, placeholder("providerId")),
        sql`(${environments.status} <> 'destroyed' OR ${environments.teardownStatus} IS NOT 'removed')`,
        sql`${environments.teardownStatus} IS NOT 'removed'`,
        or(
          isNull(environments.ownerThreadId),
          isNotNull(environments.teardownStatus),
        ),
        sql`(${environments.teardownStatus} IS NOT NULL OR ${environments.heldBy} IS NULL OR ${environments.heldBy} LIKE 'thread:%')`,
        sql`NOT (${environments.ownerThreadId} IS NULL AND ${environments.teardownStatus} IS 'failed' AND ${environments.teardownMessage} IS ${placeholder("teardownMessage")} AND ${environments.environmentProviderPluginId} IS NOT ${placeholder("pluginId")})`,
        retireGraceIsNull
          ? sql`NOT (${environments.ownerThreadId} IS NULL AND ${environments.teardownStatus} IS NULL AND ${environments.retireAt} IS NULL AND ${environments.status} <> 'destroyed' AND ${environments.environmentProviderPluginId} IS ${placeholder("pluginId")} AND ${environments.teardownAttempt} <= ${placeholder("maxTeardownAttempts")})`
          : undefined,
        sql`NOT (${environments.ownerThreadId} IS NULL AND ${environments.teardownStatus} IS 'failed' AND ${environments.environmentProviderPluginId} IS ${placeholder("pluginId")} AND ((${environments.teardownAttempt} > ${placeholder("maxTeardownAttempts")} AND ${environments.retireAt} IS NULL) OR (${environments.teardownAttempt} <= ${placeholder("maxTeardownAttempts")} AND ${environments.retireAt} IS NOT NULL AND ${environments.retireAt} > ${placeholder("now")})) AND NOT EXISTS (SELECT 1 FROM ${hosts} WHERE ${hosts.id} = ${environments.hostId} AND ${hosts.destroyedAt} IS NOT NULL))`,
        sql`(${environments.retireAt} IS NOT NULL OR ${environments.teardownStatus} IS NOT NULL OR NOT EXISTS (SELECT 1 FROM ${threads} WHERE ${threads.environmentId} = ${environments.id} AND ${liveThread}))`,
        sql`NOT (${environments.ownerThreadId} IS NULL AND ${environments.teardownStatus} IS NULL AND ${environments.retireAt} IS NOT NULL AND ${environments.retireAt} > ${placeholder("now")} AND ${environments.environmentProviderPluginId} IS ${placeholder("pluginId")} AND ${environments.teardownAttempt} <= ${placeholder("maxTeardownAttempts")} AND NOT EXISTS (SELECT 1 FROM ${threads} WHERE ${threads.environmentId} = ${environments.id} AND ${threadHoldsEnvironment}))`,
        sql`(${environments.teardownStatus} IS NOT NULL OR NOT EXISTS (SELECT 1 FROM ${threadEnvironmentLinks} INNER JOIN ${threads} ON ${threads.id} = ${threadEnvironmentLinks.threadId} WHERE ${threadEnvironmentLinks.environmentId} = ${environments.id} AND ${threadHoldsEnvironment}))`,
      ),
    )
    .prepare();
}

export function listDueProviderLifecycleEnvironmentIds(
  db: EnvironmentWriteConnection,
  providerId: string,
  options: ListDueProviderLifecycleEnvironmentIdsOptions,
): string[] {
  const retireGraceIsNull = options.retireGraceMs === null;
  const key = retireGraceIsNull
    ? "environments.dueProviderLifecycle:noGrace"
    : "environments.dueProviderLifecycle:withGrace";
  const prepared = prepareCachedQueryVariant(db, key, (connection) =>
    prepareListDueProviderLifecycleEnvironmentIds(
      connection,
      retireGraceIsNull,
    ),
  );
  return prepared
    .all({
      providerId,
      pluginId: options.pluginId,
      teardownMessage: options.teardownMessage,
      now: options.now,
      maxTeardownAttempts: options.maxTeardownAttempts,
    })
    .map((row) => row.id);
}

export function findOtherLiveThreadAtEnvironmentPath(db: EnvironmentReadConnection, args: { hostId: string; path: string; threadId: string | null }): string | null {
  return db.select({ id: threads.id }).from(environments).innerJoin(threads, eq(threads.environmentId, environments.id)).where(and(
    eq(environments.hostId, args.hostId),
    hostPathEquals(environments.path, args.path),
    ne(environments.status, "destroyed"),
    liveThread,
    inArray(threads.status, ["starting", "active", "idle", "stopping"]),
    args.threadId === null ? undefined : ne(threads.id, args.threadId),
  )).limit(1).get()?.id ?? null;
}

/**
 * Whether something still keeps the environment: the user or a plugin holds
 * it, or a thread that still holds environments links it. A thread's hold
 * (`held_by = 'thread:<id>'`) says which thread made it; its links say which
 * threads keep it.
 */
export function environmentHoldIsLive(db: EnvironmentReadConnection, row: Pick<EnvironmentRow, "id" | "heldBy">): boolean {
  if (row.heldBy !== null && environmentHolderThreadId(row.heldBy) === null) return true;
  return environmentHasLiveThreadLink(db, { environmentId: row.id, exceptThreadId: null });
}

export function listEnvironmentsHeldByThread(db: EnvironmentReadConnection, threadId: string) {
  return db.select().from(environments).where(and(eq(environments.heldBy, threadEnvironmentHolder(threadId)), ne(environments.status, "destroyed"))).all();
}

export function environmentHasLiveThreads(db: EnvironmentWriteConnection, environmentId: string): boolean {
  return db.select({ id: threads.id }).from(threads).where(and(eq(threads.environmentId, environmentId), threadHoldsEnvironment)).limit(1).get() !== undefined;
}

export function releaseFinishedEnvironmentPreparationOwners(db: EnvironmentWriteConnection): void {
  db.update(environments).set({ ownerThreadId: null }).where(and(isNotNull(environments.ownerThreadId), eq(environments.teardownStatus, "removed"), sql`not exists (select 1 from ${threads} where ${threads.id} = ${environments.ownerThreadId} and ${threads.deletedAt} is null)`)).run();
}

export function claimEnvironmentPath(db: DbConnection, provisioning: EnvironmentRow, path: string, allowCancelled = false): boolean {
  return db.transaction((tx) => {
    const current = getEnvironment(tx, provisioning.id);
    if (current === null || current.attempt !== provisioning.attempt || current.ownerThreadId !== provisioning.ownerThreadId || (current.status !== "creating" && !(allowCancelled && current.teardownStatus === "running"))) return false;
    if (current.claimPath !== null && !areHostPathsEqual(current.claimPath, path)) return false;
    if (findEnvironmentPathClaim(tx, current.hostId, path, current) !== null) return false;
    return updatePreparingEnvironment(tx, { ...current, claimPath: path });
  }, { behavior: "immediate" });
}

export function findEnvironmentPathClaim(db: EnvironmentWriteConnection, hostId: string, path: string | null, owner: EnvironmentRow | null): EnvironmentRow | null {
  return db.select().from(environments).where(and(
    eq(environments.hostId, hostId),
    path === null ? sql`${environments.claimPath} is not null` : hostPathEquals(environments.claimPath, path),
    owner === null ? undefined : ne(environments.id, owner.id),
    ne(environments.status, "destroyed"),
  )).limit(1).get() ?? null;
}

export function bindEnvironmentPath(db: DbConnection, provisioning: EnvironmentRow, path: string, targetId: string | null): EnvironmentRow {
  return db.transaction((tx) => {
    const current = getEnvironment(tx, provisioning.id);
    if (current === null || current.attempt !== provisioning.attempt || current.ownerThreadId !== provisioning.ownerThreadId) throw new Error("Environment preparation is no longer current");
    const existing = tx.select().from(environments).where(and(eq(environments.hostId, current.hostId), hostPathEquals(environments.path, path), eq(environments.projectId, current.projectId))).get();
    if (existing === undefined || existing.id === current.id) return current;
    const discarded = { ownerThreadId: null, status: "destroyed", teardownStatus: "removed", claimPath: null, resource: null, path: null } as const;
    if (current.teardownStatus !== null) return tx.update(environments).set(discarded).where(eq(environments.id, current.id)).returning().get()!;
    if (existing.id !== targetId || current.ownerThreadId === null) throw new Error(`Folder ${path} already belongs to environment ${existing.id}`);
    if (existing.teardownStatus !== null || (existing.status !== "ready" && existing.status !== "provisioning")) throw new Error("Folder is not ready or cleanup is still pending");
    if (existing.ownerThreadId !== null) throw new Error("Folder is still being prepared by another thread");
    const holdingPlugin = environmentHolderPluginId(existing.heldBy);
    if (holdingPlugin !== null) throw new Error(`Environment ${existing.id} is held by ${holdingPlugin}`);
    tx.update(environments).set(discarded).where(eq(environments.id, current.id)).run();
    return tx.update(environments).set({ ownerThreadId: current.ownerThreadId, attempt: current.attempt, status: existing.status, teardownStatus: current.teardownStatus, retireAt: current.retireAt, statusMessage: existing.status === "provisioning" ? existing.statusMessage : current.statusMessage, pendingLog: existing.status === "provisioning" ? existing.pendingLog : current.pendingLog, claimPath: current.claimPath, environmentProviderId: existing.environmentProviderId ?? current.environmentProviderId, environmentProviderPluginId: existing.environmentProviderId === null ? current.environmentProviderPluginId : existing.environmentProviderPluginId, environmentProviderSelection: existing.environmentProviderId === null ? current.environmentProviderSelection : existing.environmentProviderSelection, environmentProviderInstanceKey: existing.environmentProviderId === null ? current.environmentProviderInstanceKey : existing.environmentProviderInstanceKey }).where(eq(environments.id, existing.id)).returning().get()!;
  }, { behavior: "immediate" });
}

type ThreadRow = typeof threads.$inferSelect;

export interface EnvironmentTeardownFailureInput {
  teardownMessage: string;
  retireAt: number | null;
  updatedAt: number;
}

export interface HostEnvironmentRemovalState {
  id: string;
  path: string | null;
  providerOwnsPath: boolean;
  status: EnvironmentRow["status"];
  teardownStatus: EnvironmentRow["teardownStatus"];
}

export interface UndeletedEnvironmentThread {
  environmentId: string | null;
  id: string;
  status: ThreadRow["status"];
}

export interface StoppingEnvironmentThread {
  id: string;
  status: ThreadRow["status"];
}

export interface ReadyEnvironmentWatchTarget {
  id: string;
  hostId: string;
  path: string | null;
  mergeBaseBranch: string | null;
  baseBranch: string | null;
  defaultBranch: string | null;
}

export interface LiveThreadHost {
  id: string;
  hostId: string;
}

export function setEnvironmentColumns(
  db: DbQueryConnection,
  environmentId: string,
  change: Partial<EnvironmentRow>,
): number {
  return db
    .update(environments)
    .set(change)
    .where(eq(environments.id, environmentId))
    .run().changes;
}

export function recordEnvironmentTeardownFailure(
  db: DbQueryConnection,
  environmentId: string,
  input: EnvironmentTeardownFailureInput,
): boolean {
  return (
    db
      .update(environments)
      .set({
        teardownStatus: "failed",
        teardownMessage: input.teardownMessage,
        retireAt: input.retireAt,
        updatedAt: input.updatedAt,
      })
      .where(
        and(
          eq(environments.id, environmentId),
          or(
            isNull(environments.teardownStatus),
            ne(environments.teardownStatus, "removed"),
          ),
        ),
      )
      .returning({ id: environments.id })
      .all().length > 0
  );
}

export function listProvisioningEnvironmentIdsOnHost(
  db: DbQueryConnection,
  hostId: string,
): string[] {
  return db
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.hostId, hostId),
        eq(environments.status, "provisioning"),
      ),
    )
    .all()
    .map((row) => row.id);
}

export function listHostEnvironmentRemovalStates(
  db: DbQueryConnection,
  hostId: string,
): HostEnvironmentRemovalState[] {
  return db
    .select({
      id: environments.id,
      path: environments.path,
      providerOwnsPath: environments.providerOwnsPath,
      status: environments.status,
      teardownStatus: environments.teardownStatus,
    })
    .from(environments)
    .where(eq(environments.hostId, hostId))
    .all();
}

export function listUndeletedEnvironmentThreads(
  db: DbQueryConnection,
  environmentId: string,
): UndeletedEnvironmentThread[] {
  return db
    .select({
      environmentId: threads.environmentId,
      id: threads.id,
      status: threads.status,
    })
    .from(threads)
    .where(
      and(eq(threads.environmentId, environmentId), isNull(threads.deletedAt)),
    )
    .all();
}

export function listStoppingLiveEnvironmentThreads(
  db: DbQueryConnection,
  environmentId: string,
): StoppingEnvironmentThread[] {
  return db
    .select({
      id: threads.id,
      status: threads.status,
    })
    .from(threads)
    .where(
      and(
        eq(threads.environmentId, environmentId),
        eq(threads.status, "stopping"),
        liveThread,
      ),
    )
    .all();
}

export function listEnvironmentThreads(
  db: DbQueryConnection,
  environmentId: string,
): ThreadRow[] {
  return db
    .select()
    .from(threads)
    .where(eq(threads.environmentId, environmentId))
    .all();
}

export function getStartingLiveEnvironmentThread(
  db: DbQueryConnection,
  environmentId: string,
): ThreadRow | null {
  return (
    db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.environmentId, environmentId),
          eq(threads.status, "starting"),
          liveThread,
        ),
      )
      .get() ?? null
  );
}

export function listStartingLiveEnvironmentThreadIds(
  db: DbQueryConnection,
  environmentId: string,
): string[] {
  return db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.environmentId, environmentId),
        eq(threads.status, "starting"),
        liveThread,
      ),
    )
    .all()
    .map((row) => row.id);
}

export function environmentHasOtherStartingOrActiveThread(
  db: DbQueryConnection,
  args: { environmentId: string; threadId: string },
): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.environmentId, args.environmentId),
          ne(threads.id, args.threadId),
          inArray(threads.status, ["starting", "active"]),
          liveThread,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function retryFailedEnvironmentTeardownsOnHost(
  db: DbQueryConnection,
  hostId: string,
  retireAt: number,
): string[] {
  return db
    .update(environments)
    .set({ retireAt })
    .where(
      and(
        eq(environments.hostId, hostId),
        eq(environments.teardownStatus, "failed"),
      ),
    )
    .returning({ id: environments.id })
    .all()
    .map((row) => row.id);
}

export function getFailedTeardownEnvironmentOnHost(
  db: DbQueryConnection,
  hostId: string,
): EnvironmentRow | null {
  return (
    db
      .select()
      .from(environments)
      .where(
        and(
          eq(environments.hostId, hostId),
          eq(environments.teardownStatus, "failed"),
        ),
      )
      .limit(1)
      .get() ?? null
  );
}

export function listReadyEnvironmentWatchTargets(
  db: DbQueryConnection,
  environmentIds: readonly string[],
): ReadyEnvironmentWatchTarget[] {
  return db
    .select({
      id: environments.id,
      hostId: environments.hostId,
      path: environments.path,
      mergeBaseBranch: environments.mergeBaseBranch,
      baseBranch: environments.baseBranch,
      defaultBranch: environments.defaultBranch,
    })
    .from(environments)
    .where(
      and(
        inArray(environments.id, [...environmentIds]),
        eq(environments.status, "ready"),
      ),
    )
    .all();
}

export function listLiveThreadHosts(
  db: DbQueryConnection,
  threadIds: readonly string[],
): LiveThreadHost[] {
  return db
    .select({
      id: threads.id,
      hostId: environments.hostId,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        inArray(threads.id, [...threadIds]),
        liveThread,
        ne(environments.status, "destroyed"),
      ),
    )
    .all();
}

export function listProvisioningEnvironmentIds(
  db: DbQueryConnection,
): string[] {
  return db
    .select({ id: environments.id })
    .from(environments)
    .where(
      or(
        inArray(environments.status, ["creating", "provisioning"]),
        eq(environments.createPending, true),
      ),
    )
    .all()
    .map((environment) => environment.id);
}

export function adoptHeldEnvironment(db: DbConnection, provisioning: EnvironmentRow, environmentId: string, holder: EnvironmentHolder, resource: JsonValue): EnvironmentRow {
  return db.transaction((tx) => {
    const current = getEnvironment(tx, provisioning.id);
    if (current === null || current.attempt !== provisioning.attempt || current.ownerThreadId !== provisioning.ownerThreadId || current.status !== "creating") throw new Error("Environment preparation is no longer current");
    const held = getEnvironment(tx, environmentId);
    if (held === null || held.heldBy !== holder) throw new Error(`Environment ${environmentId} is not held by ${holder.slice("plugin:".length)}`);
    if (held.projectId !== current.projectId || held.hostId !== current.hostId) throw new Error(`Environment ${environmentId} is on another project or machine`);
    if (held.teardownStatus !== null || held.status !== "ready" || held.ownerThreadId !== null) throw new Error(`Environment ${environmentId} is not ready to hand over`);
    tx.update(environments).set({ ownerThreadId: null, status: "destroyed", teardownStatus: "removed", claimPath: null, resource: null, path: null, createPending: false }).where(eq(environments.id, current.id)).run();
    return tx.update(environments).set({ ownerThreadId: current.ownerThreadId, attempt: current.attempt, createPending: true, resource, retireAt: current.retireAt, statusMessage: current.statusMessage, pendingLog: "" }).where(eq(environments.id, held.id)).returning().get()!;
  }, { behavior: "immediate" });
}

export function releaseEnvironmentHolds(db: EnvironmentWriteConnection, holder: EnvironmentHolder): string[] {
  return db.update(environments).set({ heldBy: null, updatedAt: Date.now() }).where(and(eq(environments.heldBy, holder), isNull(environments.ownerThreadId))).returning({ id: environments.id }).all().map((row) => row.id);
}
