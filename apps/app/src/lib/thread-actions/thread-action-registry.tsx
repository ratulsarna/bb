import {
  Component,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  ExperimentalPluginActionContext,
  PluginBoundThreadAction,
  PluginThreadAction,
  PluginThreadActionEntry,
  PluginThreadActionPlacement,
  PluginThreadActionRegistration,
  PluginThreadActionRegistrationInfo,
  PluginThreadActionTarget,
  PluginThreadActionsOptions,
} from "@get-bb/plugin-sdk";
import { PluginContext } from "@/components/plugin/plugin-context";
import {
  FocusedAppNavigationSurfaceProvider,
  getFocusedAppNavigationSurface,
  useAppNavigationHost,
  type ResolvedAppNavigationHostCapabilities,
} from "@/lib/app-navigation-host";
import {
  usePluginActionContextBinder,
  type BindPluginActionContext,
} from "@/lib/plugin-navigation-hooks";
import { compareGroupedPlacement } from "@/lib/grouped-placement";
import {
  usePluginSlotKind,
  type PluginThreadActionSlot,
} from "@/lib/plugin-slots";
import {
  ThreadActionTargetLoaders,
  useStableThreadIds,
  useThreadActionTarget,
  useThreadActionTargets,
} from "./thread-action-target";

export interface ThreadActionRegistrationRecord {
  key: string;
  instanceKey: string;
  pluginId: string;
  placement: PluginThreadActionPlacement;
  registration: PluginThreadActionRegistration<unknown>;
}

interface CollectedThreadAction {
  data: unknown;
  context: ExperimentalPluginActionContext;
}

type GetPluginActionContext = (
  pluginId: string,
) => ExperimentalPluginActionContext;

interface ThreadActionRegistrySnapshot {
  records: readonly ThreadActionRegistrationRecord[];
  collected: ReadonlyMap<string, CollectedThreadAction>;
  requestRename: (threadId: string) => void;
  getContextForPlugin: GetPluginActionContext | null;
}

function requestRenameUnavailable(threadId: string): void {
  console.warn(`thread actions: no rename editor for ${threadId}`);
}

let snapshot: ThreadActionRegistrySnapshot = {
  records: [],
  collected: new Map(),
  requestRename: requestRenameUnavailable,
  getContextForPlugin: null,
};
const listeners = new Set<() => void>();

function setSnapshot(next: ThreadActionRegistrySnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThreadActionRegistrySnapshot {
  return snapshot;
}

function publishCollected(key: string, value: CollectedThreadAction): void {
  const current = snapshot.collected.get(key);
  if (
    current !== undefined &&
    Object.is(current.data, value.data) &&
    current.context === value.context
  ) {
    return;
  }
  const collected = new Map(snapshot.collected);
  collected.set(key, value);
  setSnapshot({ ...snapshot, collected });
}

function dropCollected(key: string): void {
  if (!snapshot.collected.has(key)) return;
  const collected = new Map(snapshot.collected);
  collected.delete(key);
  setSnapshot({ ...snapshot, collected });
}

function publishContextGetter(
  getContextForPlugin: GetPluginActionContext | null,
): void {
  if (snapshot.getContextForPlugin === getContextForPlugin) return;
  setSnapshot({ ...snapshot, getContextForPlugin });
}

function publishRecords(
  records: readonly ThreadActionRegistrationRecord[],
): void {
  if (
    records.length === snapshot.records.length &&
    records.every(
      (record, index) =>
        record.registration === snapshot.records[index]?.registration,
    )
  ) {
    return;
  }
  setSnapshot({ ...snapshot, records });
}

type SubscribedThreadIds = Readonly<
  Record<PluginThreadActionPlacement, readonly string[]>
>;

const subscribedThreadCounts: Record<
  PluginThreadActionPlacement,
  Map<string, number>
> = { menu: new Map(), header: new Map() };
const NO_SUBSCRIBED_THREAD_IDS: SubscribedThreadIds = { menu: [], header: [] };
let subscribedThreadIds = NO_SUBSCRIBED_THREAD_IDS;
const threadIdListeners = new Set<() => void>();

function subscribeThreadIds(listener: () => void): () => void {
  threadIdListeners.add(listener);
  return () => {
    threadIdListeners.delete(listener);
  };
}

function getSubscribedThreadIds(): SubscribedThreadIds {
  return subscribedThreadIds;
}

const THREAD_IDS_QUIET_MS = 32;
const THREAD_IDS_MAX_WAIT_MS = 100;
let threadIdsFlushTimer: ReturnType<typeof setTimeout> | null = null;
let threadIdsPendingSince: number | null = null;

function cancelThreadIdsFlush(): void {
  if (threadIdsFlushTimer !== null) clearTimeout(threadIdsFlushTimer);
  threadIdsFlushTimer = null;
  threadIdsPendingSince = null;
}

function flushSubscribedThreadIds(): void {
  cancelThreadIdsFlush();
  const settle = (placement: PluginThreadActionPlacement) => {
    const current = subscribedThreadIds[placement];
    const next = [...subscribedThreadCounts[placement].keys()].sort();
    return next.length === current.length &&
      next.every((id, index) => id === current[index])
      ? current
      : next;
  };
  const next = { menu: settle("menu"), header: settle("header") };
  if (
    next.menu === subscribedThreadIds.menu &&
    next.header === subscribedThreadIds.header
  ) {
    return;
  }
  subscribedThreadIds = next;
  for (const listener of threadIdListeners) listener();
}

function scheduleSubscribedThreadIdsFlush(): void {
  const now = performance.now();
  threadIdsPendingSince ??= now;
  if (threadIdsFlushTimer !== null) clearTimeout(threadIdsFlushTimer);
  const remaining = THREAD_IDS_MAX_WAIT_MS - (now - threadIdsPendingSince);
  threadIdsFlushTimer = setTimeout(
    flushSubscribedThreadIds,
    Math.max(0, Math.min(THREAD_IDS_QUIET_MS, remaining)),
  );
}

function retainThreadId(
  threadId: string,
  placement: PluginThreadActionPlacement,
): () => void {
  const counts = subscribedThreadCounts[placement];
  counts.set(threadId, (counts.get(threadId) ?? 0) + 1);
  scheduleSubscribedThreadIdsFlush();
  return () => {
    const count = counts.get(threadId) ?? 0;
    if (count <= 1) counts.delete(threadId);
    else counts.set(threadId, count - 1);
    scheduleSubscribedThreadIdsFlush();
  };
}

const ThreadActionSurfaceVisibleContext = createContext(true);

export function ThreadActionSurfaceVisibility({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  return (
    <ThreadActionSurfaceVisibleContext.Provider value={visible}>
      {children}
    </ThreadActionSurfaceVisibleContext.Provider>
  );
}

interface ThreadActionDemandSnapshot {
  allMenu: boolean;
  allHeader: boolean;
  drainingAllMenu: boolean;
  drainingAllHeader: boolean;
  keys: ReadonlySet<string>;
  drainingKeys: ReadonlySet<string>;
}

const NO_DEMAND_KEYS: ReadonlySet<string> = new Set();
const EMPTY_DEMAND: ThreadActionDemandSnapshot = {
  allMenu: false,
  allHeader: false,
  drainingAllMenu: false,
  drainingAllHeader: false,
  keys: NO_DEMAND_KEYS,
  drainingKeys: NO_DEMAND_KEYS,
};

const demandedAllCounts: Record<PluginThreadActionPlacement, number> = {
  menu: 0,
  header: 0,
};
const demandedKeyCounts = new Map<string, number>();
let demandSnapshot: ThreadActionDemandSnapshot = EMPTY_DEMAND;
const demandListeners = new Set<() => void>();

function subscribeDemand(listener: () => void): () => void {
  demandListeners.add(listener);
  return () => {
    demandListeners.delete(listener);
  };
}

function getDemandSnapshot(): ThreadActionDemandSnapshot {
  return demandSnapshot;
}

function isKnownStaticKey(key: string): boolean {
  const record = snapshot.records.find((candidate) => candidate.key === key);
  return record !== undefined && record.registration.useData === undefined;
}

function sameKeySet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const key of left) {
    if (!right.has(key)) return false;
  }
  return true;
}

function updateDemandSnapshot(): void {
  const nextAllMenu = demandedAllCounts.menu > 0;
  const nextAllHeader = demandedAllCounts.header > 0;
  const nextDrainingAllMenu =
    !nextAllMenu && (demandSnapshot.allMenu || demandSnapshot.drainingAllMenu);
  const nextDrainingAllHeader =
    !nextAllHeader &&
    (demandSnapshot.allHeader || demandSnapshot.drainingAllHeader);
  const nextKeys = new Set<string>();
  for (const key of demandedKeyCounts.keys()) {
    if (!isKnownStaticKey(key)) nextKeys.add(key);
  }
  const nextDrainingKeys = new Set<string>();
  if (!nextAllMenu) {
    for (const key of demandSnapshot.drainingKeys) {
      if (!nextKeys.has(key)) nextDrainingKeys.add(key);
    }
    for (const key of demandSnapshot.keys) {
      if (!nextKeys.has(key)) nextDrainingKeys.add(key);
    }
  }
  const keysSame = sameKeySet(nextKeys, demandSnapshot.keys);
  const drainingKeysSame = sameKeySet(
    nextDrainingKeys,
    demandSnapshot.drainingKeys,
  );
  if (
    nextAllMenu === demandSnapshot.allMenu &&
    nextAllHeader === demandSnapshot.allHeader &&
    nextDrainingAllMenu === demandSnapshot.drainingAllMenu &&
    nextDrainingAllHeader === demandSnapshot.drainingAllHeader &&
    keysSame &&
    drainingKeysSame
  ) {
    return;
  }
  demandSnapshot = {
    allMenu: nextAllMenu,
    allHeader: nextAllHeader,
    drainingAllMenu: nextDrainingAllMenu,
    drainingAllHeader: nextDrainingAllHeader,
    keys: keysSame ? demandSnapshot.keys : nextKeys,
    drainingKeys: drainingKeysSame
      ? demandSnapshot.drainingKeys
      : nextDrainingKeys,
  };
  for (const listener of demandListeners) listener();
}

function finishDrainingDemand(): void {
  if (
    !demandSnapshot.drainingAllMenu &&
    !demandSnapshot.drainingAllHeader &&
    demandSnapshot.drainingKeys.size === 0
  ) {
    return;
  }
  demandSnapshot = {
    ...demandSnapshot,
    drainingAllMenu: false,
    drainingAllHeader: false,
    drainingKeys: NO_DEMAND_KEYS,
  };
  for (const listener of demandListeners) listener();
}

function retainDemand(
  placement: PluginThreadActionPlacement,
  keys: readonly string[] | undefined,
): () => void {
  if (placement === "header" || keys === undefined) {
    demandedAllCounts[placement] += 1;
    updateDemandSnapshot();
    return () => {
      demandedAllCounts[placement] = Math.max(
        0,
        demandedAllCounts[placement] - 1,
      );
      updateDemandSnapshot();
    };
  }
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.length === 0) return () => {};
  for (const key of uniqueKeys) {
    demandedKeyCounts.set(key, (demandedKeyCounts.get(key) ?? 0) + 1);
  }
  updateDemandSnapshot();
  return () => {
    for (const key of uniqueKeys) {
      const count = demandedKeyCounts.get(key) ?? 0;
      if (count <= 1) demandedKeyCounts.delete(key);
      else demandedKeyCounts.set(key, count - 1);
    }
    updateDemandSnapshot();
  };
}

function isDataRecordActive(
  record: ThreadActionRegistrationRecord,
  demand: ThreadActionDemandSnapshot,
): boolean {
  if (record.registration.useData === undefined) return false;
  return record.placement === "header"
    ? demand.allHeader
    : demand.allMenu ||
        demand.keys.has(record.key) ||
        demandedKeyCounts.has(record.key);
}

function isDataRecordMounted(
  record: ThreadActionRegistrationRecord,
  demand: ThreadActionDemandSnapshot,
): boolean {
  if (isDataRecordActive(record, demand)) return true;
  if (record.registration.useData === undefined) return false;
  return record.placement === "header"
    ? demand.drainingAllHeader
    : demand.drainingAllMenu || demand.drainingKeys.has(record.key);
}

export function resetThreadActionRegistryForTest(): void {
  reportedFailures.clear();
  subscribedThreadCounts.menu.clear();
  subscribedThreadCounts.header.clear();
  subscribedThreadIds = NO_SUBSCRIBED_THREAD_IDS;
  cancelThreadIdsFlush();
  demandedAllCounts.menu = 0;
  demandedAllCounts.header = 0;
  demandedKeyCounts.clear();
  demandSnapshot = EMPTY_DEMAND;
  setSnapshot({
    records: [],
    collected: new Map(),
    requestRename: requestRenameUnavailable,
    getContextForPlugin: null,
  });
}

const reportedFailures = new Set<string>();

function reportFailure(key: string, phase: string, error: unknown): void {
  const id = `${key}:${phase}`;
  if (reportedFailures.has(id)) return;
  reportedFailures.add(id);
  console.error(`thread action "${key}" failed in ${phase}`, error);
}

type ThreadActionUseData = PluginThreadActionRegistration<unknown>["useData"];

interface ThreadActionDataHostProps {
  record: ThreadActionRegistrationRecord;
  threadIds: readonly string[];
  threads: readonly PluginThreadActionTarget[];
  getContextForPlugin: (pluginId: string) => ExperimentalPluginActionContext;
}

function createThreadActionDataHost(useData: ThreadActionUseData) {
  if (useData === undefined) {
    return function ThreadActionDataHost({
      record,
      getContextForPlugin,
    }: ThreadActionDataHostProps) {
      return (
        <ThreadActionPublisher
          record={record}
          data={undefined}
          getContextForPlugin={getContextForPlugin}
        />
      );
    };
  }
  return function ThreadActionDataHost({
    record,
    threadIds,
    threads,
    getContextForPlugin,
  }: ThreadActionDataHostProps) {
    const data = useData({ threadIds, experimental_threads: threads });
    return (
      <ThreadActionPublisher
        record={record}
        data={data}
        getContextForPlugin={getContextForPlugin}
      />
    );
  };
}

function ThreadActionCollector({
  record,
  threadIds,
  threads,
  getContextForPlugin,
}: {
  record: ThreadActionRegistrationRecord;
  threadIds: readonly string[];
  threads: readonly PluginThreadActionTarget[];
  getContextForPlugin: (pluginId: string) => ExperimentalPluginActionContext;
}) {
  const useData = record.registration.useData;
  const [dataHost, setDataHost] = useState(() => ({
    useData,
    Component: createThreadActionDataHost(useData),
  }));
  if (dataHost.useData !== useData) {
    setDataHost({ useData, Component: createThreadActionDataHost(useData) });
  }
  const { Component } = dataHost;
  return (
    <Component
      record={record}
      threadIds={threadIds}
      threads={threads}
      getContextForPlugin={getContextForPlugin}
    />
  );
}

function ThreadActionPublisher({
  record,
  data,
  getContextForPlugin,
}: {
  record: ThreadActionRegistrationRecord;
  data: unknown;
  getContextForPlugin: (pluginId: string) => ExperimentalPluginActionContext;
}) {
  useLayoutEffect(() => {
    publishCollected(record.key, {
      data,
      context: getContextForPlugin(record.pluginId),
    });
  }, [data, getContextForPlugin, record.key, record.pluginId]);
  useLayoutEffect(() => () => dropCollected(record.key), [record.key]);
  return null;
}

class ThreadActionCollectorBoundary extends Component<
  { registrationKey: string; children: ReactNode },
  { crashed: boolean }
> {
  override state = { crashed: false };

  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }

  override componentDidCatch(error: Error): void {
    reportFailure(this.props.registrationKey, "useData", error);
    dropCollected(this.props.registrationKey);
  }

  override render(): ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}

function useThreadActionRecords(
  coreRegistrations: readonly PluginThreadActionSlot[],
): readonly ThreadActionRegistrationRecord[] {
  const slots = usePluginSlotKind("threadActions");
  const records = [...coreRegistrations, ...slots].map((slot) => ({
    key: `${slot.pluginId}/${slot.id}`,
    instanceKey: `${slot.pluginId}/${slot.id}/${slot.generation}`,
    pluginId: slot.pluginId,
    registration: slot,
  }));
  return records
    .map((record, index) => ({ record, index }))
    .sort((left, right) =>
      compareGroupedPlacement(
        left.record.registration,
        left.index,
        right.record.registration,
        right.index,
      ),
    )
    .map(({ record }) => ({
      ...record,
      placement: record.registration.placement ?? "menu",
    }));
}

const EMPTY_THREAD_IDS: readonly string[] = [];
const EMPTY_THREADS: readonly PluginThreadActionTarget[] = [];

function ThreadActionSubscribedTargetLoaders() {
  const threadIds = useSyncExternalStore(
    subscribeThreadIds,
    getSubscribedThreadIds,
  );
  const loadedThreadIds = useMemo(
    () => [...new Set([...threadIds.menu, ...threadIds.header])],
    [threadIds],
  );
  return <ThreadActionTargetLoaders threadIds={loadedThreadIds} />;
}

function ThreadActionDataCollectors({
  dataRecords,
  demand,
  getContextForPlugin,
}: {
  dataRecords: readonly ThreadActionRegistrationRecord[];
  demand: ThreadActionDemandSnapshot;
  getContextForPlugin: (pluginId: string) => ExperimentalPluginActionContext;
}) {
  const threadIds = useSyncExternalStore(
    subscribeThreadIds,
    getSubscribedThreadIds,
  );
  const hasMenuDataRecord = dataRecords.some(
    (record) =>
      record.placement === "menu" && isDataRecordActive(record, demand),
  );
  const hasHeaderDataRecord = dataRecords.some(
    (record) =>
      record.placement === "header" && isDataRecordActive(record, demand),
  );
  const threads = {
    menu: useThreadActionTargets(
      hasMenuDataRecord ? threadIds.menu : EMPTY_THREAD_IDS,
    ),
    header: useThreadActionTargets(
      hasHeaderDataRecord ? threadIds.header : EMPTY_THREAD_IDS,
    ),
  };
  return dataRecords.map((record) => {
    const active = isDataRecordActive(record, demand);
    return (
      <PluginContext.Provider key={record.instanceKey} value={record.pluginId}>
        <ThreadActionCollectorBoundary registrationKey={record.key}>
          <ThreadActionCollector
            record={record}
            threadIds={active ? threadIds[record.placement] : EMPTY_THREAD_IDS}
            threads={active ? threads[record.placement] : EMPTY_THREADS}
            getContextForPlugin={getContextForPlugin}
          />
        </ThreadActionCollectorBoundary>
      </PluginContext.Provider>
    );
  });
}

function createPluginContextGetter(
  bind: BindPluginActionContext,
  host: ResolvedAppNavigationHostCapabilities,
): GetPluginActionContext {
  const byPluginId = new Map<string, ExperimentalPluginActionContext>();
  return (pluginId) => {
    let context = byPluginId.get(pluginId);
    if (context === undefined) {
      context = bind(pluginId, () => getFocusedAppNavigationSurface() ?? host);
      byPluginId.set(pluginId, context);
    }
    return context;
  };
}

function ThreadActionCollectorHost({
  records,
}: {
  records: readonly ThreadActionRegistrationRecord[];
}) {
  const demand = useSyncExternalStore(subscribeDemand, getDemandSnapshot);
  const bind = usePluginActionContextBinder();
  const host = useAppNavigationHost();
  const getContextForPlugin = useMemo(
    () => createPluginContextGetter(bind, host),
    [bind, host],
  );
  useLayoutEffect(() => {
    publishContextGetter(getContextForPlugin);
    return () => {
      if (snapshot.getContextForPlugin === getContextForPlugin) {
        publishContextGetter(null);
      }
    };
  }, [getContextForPlugin]);
  const dataRecords = useMemo(
    () => records.filter((record) => isDataRecordMounted(record, demand)),
    [demand, records],
  );
  const hasDraining =
    demand.drainingAllMenu ||
    demand.drainingAllHeader ||
    demand.drainingKeys.size > 0;
  useEffect(() => {
    if (!hasDraining) return;
    finishDrainingDemand();
  }, [demand, hasDraining]);
  return (
    <>
      <ThreadActionSubscribedTargetLoaders />
      {dataRecords.length > 0 ? (
        <ThreadActionDataCollectors
          dataRecords={dataRecords}
          demand={demand}
          getContextForPlugin={getContextForPlugin}
        />
      ) : null}
    </>
  );
}

export function ThreadActionCollectors({
  coreRegistrations,
  requestRename,
}: {
  coreRegistrations: readonly PluginThreadActionSlot[];
  requestRename: (threadId: string) => void;
}) {
  const records = useThreadActionRecords(coreRegistrations);
  const latestRename = useRef(requestRename);
  useLayoutEffect(() => {
    latestRename.current = requestRename;
  });
  useLayoutEffect(() => {
    publishRecords(records);
  });
  useLayoutEffect(() => {
    setSnapshot({
      ...snapshot,
      requestRename: (threadId) => latestRename.current(threadId),
    });
    return () => {
      setSnapshot({ ...snapshot, requestRename: requestRenameUnavailable });
    };
  }, []);
  return (
    <FocusedAppNavigationSurfaceProvider>
      <ThreadActionCollectorHost records={records} />
    </FocusedAppNavigationSurfaceProvider>
  );
}

function containRun(
  key: string,
  run: () => void | Promise<void>,
): Promise<void> {
  try {
    return Promise.resolve(run()).catch((error: unknown) => {
      console.error(`thread action "${key}" failed`, error);
    });
  } catch (error) {
    console.error(`thread action "${key}" failed`, error);
    return Promise.resolve();
  }
}

export function bindThreadAction(
  key: string,
  action: PluginThreadAction,
  requestRename: (threadId: string) => void,
): PluginBoundThreadAction {
  return {
    ...action,
    run: (value) =>
      containRun(key, () =>
        action.run({
          ...(value !== undefined ? { value } : {}),
          requestRename,
        }),
      ),
  };
}

function evaluateRecord(
  record: ThreadActionRegistrationRecord,
  target: ThreadActionEvaluationTarget,
  registry: ThreadActionRegistrySnapshot,
  requestRename: (threadId: string) => void,
): PluginThreadActionEntry | null {
  const { registration } = record;
  let context: ExperimentalPluginActionContext;
  let data: unknown;
  if (registration.useData === undefined) {
    if (registry.getContextForPlugin === null) return null;
    context = registry.getContextForPlugin(record.pluginId);
    data = undefined;
  } else {
    const input = registry.collected.get(record.key);
    if (input === undefined) return null;
    context = input.context;
    data = input.data;
  }
  try {
    const action =
      target.kind === "thread"
        ? registration.item({
            ...context,
            thread: target.thread,
            data,
          })
        : (registration.experimental_bulkItem?.({
            ...context,
            threads: target.threads,
            data,
          }) ?? null);
    if (action === null) return null;
    return {
      key: record.key,
      pluginId: record.pluginId,
      group: record.registration.group,
      action: bindThreadAction(record.key, action, requestRename),
    };
  } catch (error) {
    reportFailure(
      record.key,
      target.kind === "thread" ? "item" : "experimental_bulkItem",
      error,
    );
    return null;
  }
}

type ThreadActionEvaluationTarget =
  | { kind: "thread"; thread: PluginThreadActionTarget }
  | { kind: "bulk"; threads: readonly PluginThreadActionTarget[] };

function hasPlacement(
  record: ThreadActionRegistrationRecord,
  placement: PluginThreadActionPlacement,
): boolean {
  return record.placement === placement;
}

function evaluateThreadActions(
  registry: ThreadActionRegistrySnapshot,
  target: ThreadActionEvaluationTarget,
  options: PluginThreadActionsOptions | undefined,
  placement: PluginThreadActionPlacement,
): PluginThreadActionEntry[] {
  const requestRename = options?.requestRename ?? registry.requestRename;
  const placed = registry.records.filter((record) =>
    hasPlacement(record, placement),
  );
  const records =
    options?.keys === undefined
      ? placed
      : options.keys.flatMap((key) => {
          const record = placed.find((candidate) => candidate.key === key);
          return record === undefined ? [] : [record];
        });
  return records.flatMap((record) => {
    const entry = evaluateRecord(record, target, registry, requestRename);
    return entry === null ? [] : [entry];
  });
}

interface RetainedThreadActionEntries {
  signature: string;
  entries: readonly PluginThreadActionEntry[];
  latest: Map<string, PluginBoundThreadAction>;
}

const retainedThreadActionEntries = new WeakMap<
  object,
  RetainedThreadActionEntries
>();

function retainThreadActionEntries(
  owner: object,
  evaluated: readonly PluginThreadActionEntry[],
): readonly PluginThreadActionEntry[] {
  const signature = JSON.stringify(evaluated);
  let retained = retainedThreadActionEntries.get(owner);
  if (retained === undefined || retained.signature !== signature) {
    const latest = new Map<string, PluginBoundThreadAction>();
    retained = {
      signature,
      latest,
      entries: evaluated.map((entry) => ({
        ...entry,
        action: {
          ...entry.action,
          run: (value) => (latest.get(entry.key) ?? entry.action).run(value),
        },
      })),
    };
    retainedThreadActionEntries.set(owner, retained);
  }
  for (const entry of evaluated) retained.latest.set(entry.key, entry.action);
  return retained.entries;
}

const NO_THREAD_ACTION_ENTRIES: readonly PluginThreadActionEntry[] = [];

function useThreadEntries(
  threadId: string,
  options: PluginThreadActionsOptions | undefined,
  placement: PluginThreadActionPlacement,
): readonly PluginThreadActionEntry[] {
  const [owner] = useState(() => ({}));
  const thread = useThreadActionTarget(threadId);
  const entries = useSyncExternalStore(subscribe, () =>
    thread === null
      ? NO_THREAD_ACTION_ENTRIES
      : retainThreadActionEntries(
          owner,
          evaluateThreadActions(
            getSnapshot(),
            { kind: "thread", thread },
            options,
            placement,
          ).filter(
            (entry) =>
              placement === "menu" || entry.action.choices === undefined,
          ),
        ),
  );
  const surfaceVisible = useContext(ThreadActionSurfaceVisibleContext);
  const keysSignature =
    placement === "header" || options?.keys === undefined
      ? null
      : options.keys.join("\n");
  useLayoutEffect(
    () =>
      retainDemand(
        placement,
        keysSignature === null
          ? undefined
          : keysSignature === ""
            ? []
            : keysSignature.split("\n"),
      ),
    [keysSignature, placement],
  );
  useEffect(
    () => (surfaceVisible ? retainThreadId(threadId, placement) : undefined),
    [placement, surfaceVisible, threadId],
  );
  return entries;
}

export function useThreadActionEntries(
  thread: { id: string },
  options?: PluginThreadActionsOptions,
): readonly PluginThreadActionEntry[] {
  return useThreadEntries(thread.id, options, "menu");
}

export function useThreadHeaderActionEntries(thread: {
  id: string;
}): readonly PluginThreadActionEntry[] {
  return useThreadEntries(thread.id, undefined, "header");
}

export function useThreadBulkActionEntries(
  selection: readonly { id: string }[],
): readonly PluginThreadActionEntry[] {
  const registry = useSyncExternalStore(subscribe, getSnapshot);
  const surfaceVisible = useContext(ThreadActionSurfaceVisibleContext);
  const threadIds = useStableThreadIds(selection);
  const threads = useThreadActionTargets(threadIds);
  useLayoutEffect(() => retainDemand("menu", undefined), []);
  useEffect(() => {
    if (!surfaceVisible || threadIds.length === 0) return undefined;
    const releases = threadIds.map((threadId) =>
      retainThreadId(threadId, "menu"),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [surfaceVisible, threadIds]);
  return evaluateThreadActions(
    registry,
    { kind: "bulk", threads },
    undefined,
    "menu",
  );
}

export function useDefaultRequestRename(): (threadId: string) => void {
  return useSyncExternalStore(subscribe, getSnapshot).requestRename;
}

export function useThreadActionRegistrationInfos(): readonly PluginThreadActionRegistrationInfo[] {
  const { records } = useSyncExternalStore(subscribe, getSnapshot);
  return records
    .filter((record) => hasPlacement(record, "menu"))
    .map((record) => ({
      key: record.key,
      pluginId: record.pluginId,
      title: record.registration.title,
      icon: record.registration.icon,
    }));
}
