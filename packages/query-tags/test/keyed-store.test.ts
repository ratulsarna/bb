import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import {
  beginOptimisticMutation,
  confirmKeyedEntity,
  insertKeyedEntry,
  KeyedCollection,
  optimisticKeyedUpdate,
  readKeyedEntity,
  registerKeyedViews,
  writeKeyedEntity,
  type KeyedView,
} from "../src/index.js";

interface Row {
  id: string;
  status: string;
  version: number;
}

const rows = new KeyedCollection<Row>("versioned-rows");
const view: KeyedView<Row> = {
  collection: rows,
  slots: (data) => [{ key: "rows", items: (data as { rows: Row[] }).rows }],
  rebuild: (data, items) => ({ ...(data as object), rows: items.get("rows") }),
  keyOf: (item) => (item as Row).id,
  read(item, current, fresh) {
    const row = item as Row;
    if (
      current === undefined ||
      row.version > current.version ||
      (row.version === current.version && fresh)
    )
      return { ...row };
    return current;
  },
  write: (item, _prior, current) => ({ ...current, ...(item as Row) }),
  render: (_item, entity) => entity,
};

const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

async function setup(row: Row) {
  const client = new QueryClient();
  clients.push(client);
  registerKeyedViews(client, (queryKey) =>
    queryKey[0] === "rows" ? view : undefined,
  );
  const read = (next: Row) =>
    client.fetchQuery({
      queryKey: ["rows"],
      queryFn: async () => ({ rows: [next] }),
      staleTime: 0,
    });
  await read(row);
  return {
    client,
    read,
    visible: () => readKeyedEntity(client, rows, row.id),
    predict: (change: (row: Row) => Row) =>
      beginOptimisticMutation(client, [
        optimisticKeyedUpdate(rows, row.id, change),
      ]),
  };
}

it("lets a read that started after acceptance replace an accepted prediction that changed the row's version", async () => {
  const s = await setup({ id: "a", status: "active", version: 1 });
  const write = s.predict((row) => ({
    ...row,
    status: "stopping",
    version: 9,
  }));
  write.accept();
  expect(s.visible()?.status).toBe("stopping");

  await s.read({ id: "a", status: "idle", version: 2 });
  expect(s.visible()).toEqual({ id: "a", status: "idle", version: 2 });
});

it("keeps server data that landed while the write was pending once a later read confirms the write", async () => {
  const s = await setup({ id: "a", status: "active", version: 1 });
  const write = s.predict((row) => ({ ...row, status: "stopping" }));
  await s.read({ id: "a", status: "idle", version: 2 });
  write.accept();
  expect(s.visible()?.status).toBe("stopping");

  await s.read({ id: "a", status: "idle", version: 2 });
  expect(s.visible()).toEqual({ id: "a", status: "idle", version: 2 });
});

it("replaces an accepted prediction with a server row confirmed directly and keeps it when the row cannot confirm", async () => {
  const s = await setup({ id: "a", status: "idle", version: 1 });
  const write = s.predict((row) => ({ ...row, status: "pinned" }));
  write.accept();

  expect(confirmKeyedEntity(s.client, rows, "a", () => undefined)).toBe(false);
  expect(s.visible()?.status).toBe("pinned");

  expect(
    confirmKeyedEntity(s.client, rows, "a", (current) => ({
      ...current,
      status: "pinned-on-server",
      version: 2,
    })),
  ).toBe(true);
  expect(s.visible()).toEqual({
    id: "a",
    status: "pinned-on-server",
    version: 2,
  });
});

function createSpySetup() {
  const client = new QueryClient();
  clients.push(client);
  const collection = new KeyedCollection<Row>("spied-rows");
  const listRender = vi.fn((_item: unknown, entity: Row) => ({ ...entity }));
  const listRebuild = vi.fn(
    (data: unknown, items: ReadonlyMap<string, readonly unknown[]>) => ({
      ...(data as object),
      rows: items.get("rows"),
    }),
  );
  const detailRender = vi.fn((_item: unknown, entity: Row) => ({ ...entity }));
  const detailRebuild = vi.fn(
    (data: unknown, items: ReadonlyMap<string, readonly unknown[]>) =>
      items.get("detail")?.[0] ?? data,
  );
  const matchesRow = (item: unknown, entity: Row) => {
    const row = item as Row;
    return (
      row.id === entity.id &&
      row.status === entity.status &&
      row.version === entity.version
    );
  };
  const readRow = (item: unknown, current: Row | undefined, fresh: boolean) => {
    const row = item as Row;
    if (
      current === undefined ||
      row.version > current.version ||
      (row.version === current.version && fresh)
    ) {
      return current !== undefined && matchesRow(row, current)
        ? current
        : { ...row };
    }
    return current;
  };
  const listView: KeyedView<Row> = {
    collection,
    slots: (data) => [{ key: "rows", items: (data as { rows: Row[] }).rows }],
    rebuild: listRebuild,
    keyOf: (item) => (item as Row).id,
    read: readRow,
    write: (item, _prior, current) => ({ ...current, ...(item as Row) }),
    render: listRender,
    matches: matchesRow,
    shows: (entity) => entity.status !== "hidden",
  };
  const detailView: KeyedView<Row> = {
    collection,
    slots: (data) => [{ key: "detail", items: [data] }],
    rebuild: detailRebuild,
    keyOf: (item) => (item as Row).id,
    read: readRow,
    write: (item, _prior, current) => ({ ...current, ...(item as Row) }),
    render: detailRender,
    matches: matchesRow,
  };
  registerKeyedViews(client, (queryKey) => {
    if (queryKey[0] === "list") return listView;
    if (queryKey[0] === "detail") return detailView;
    return undefined;
  });
  return {
    client,
    collection,
    listRender,
    listRebuild,
    detailRender,
    detailRebuild,
  };
}

it("skips render and rebuild on clean cold writes and clean refetches on the writer query", async () => {
  const s = createSpySetup();
  const coldPayload = {
    rows: [
      { id: "a", status: "idle", version: 1 },
      { id: "b", status: "idle", version: 1 },
    ],
  };
  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => coldPayload,
    staleTime: 0,
  });

  expect(s.listRender).not.toHaveBeenCalled();
  expect(s.listRebuild).not.toHaveBeenCalled();
  expect(s.client.getQueryData(["list"])).toBe(coldPayload);

  const refetchPayload = {
    rows: [
      { id: "a", status: "active", version: 2 },
      { id: "b", status: "idle", version: 1 },
    ],
  };
  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => refetchPayload,
    staleTime: 0,
  });

  expect(s.listRender).not.toHaveBeenCalled();
  expect(s.listRebuild).not.toHaveBeenCalled();
  expect(s.client.getQueryData<{ rows: Row[] }>(["list"])?.rows).toEqual([
    { id: "a", status: "active", version: 2 },
    { id: "b", status: "idle", version: 1 },
  ]);
});

it("still rematerializes the writer query when an active optimistic layer overlays an item", async () => {
  const s = createSpySetup();
  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => ({
      rows: [{ id: "a", status: "idle", version: 1 }],
    }),
    staleTime: 0,
  });
  const prediction = beginOptimisticMutation(s.client, [
    optimisticKeyedUpdate(s.collection, "a", (row) => ({
      ...row,
      status: "optimistic-pin",
    })),
  ]);
  s.listRender.mockClear();
  s.listRebuild.mockClear();

  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => ({
      rows: [{ id: "a", status: "idle", version: 2 }],
    }),
    staleTime: 0,
  });

  expect(s.listRebuild).toHaveBeenCalledTimes(1);
  expect(s.client.getQueryData<{ rows: Row[] }>(["list"])?.rows).toEqual([
    { id: "a", status: "optimistic-pin", version: 2 },
  ]);

  prediction.rollback();
  expect(s.client.getQueryData<{ rows: Row[] }>(["list"])?.rows).toEqual([
    { id: "a", status: "idle", version: 2 },
  ]);
});

it("still rematerializes the writer query when a newer entity is already in the store", async () => {
  const s = createSpySetup();
  await s.client.fetchQuery({
    queryKey: ["detail", "a"],
    queryFn: async () => ({ id: "a", status: "active", version: 5 }),
    staleTime: 0,
  });
  s.listRender.mockClear();
  s.listRebuild.mockClear();

  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => ({
      rows: [{ id: "a", status: "idle", version: 2 }],
    }),
    staleTime: 0,
  });

  expect(s.listRebuild).toHaveBeenCalledTimes(1);
  expect(s.client.getQueryData<{ rows: Row[] }>(["list"])?.rows).toEqual([
    { id: "a", status: "active", version: 5 },
  ]);

  writeKeyedEntity(s.client, s.collection, "a", () => ({
    id: "a",
    status: "patched",
    version: 6,
  }));
  s.listRebuild.mockClear();

  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => ({
      rows: [{ id: "a", status: "stale", version: 4 }],
    }),
    staleTime: 0,
  });

  expect(s.listRebuild).toHaveBeenCalledTimes(1);
  expect(s.client.getQueryData<{ rows: Row[] }>(["list"])?.rows).toEqual([
    { id: "a", status: "patched", version: 6 },
  ]);
});

it("propagates changed entities to sibling views while skipping rematerialize on the clean writer", async () => {
  const s = createSpySetup();
  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => ({
      rows: [
        { id: "a", status: "idle", version: 1 },
        { id: "b", status: "idle", version: 1 },
      ],
    }),
    staleTime: 0,
  });
  await s.client.fetchQuery({
    queryKey: ["detail", "a"],
    queryFn: async () => ({ id: "a", status: "idle", version: 1 }),
    staleTime: 0,
  });
  s.listRender.mockClear();
  s.listRebuild.mockClear();
  s.detailRender.mockClear();
  s.detailRebuild.mockClear();

  await s.client.fetchQuery({
    queryKey: ["detail", "a"],
    queryFn: async () => ({ id: "a", status: "active", version: 2 }),
    staleTime: 0,
  });

  expect(s.detailRebuild).not.toHaveBeenCalled();
  expect(s.listRebuild).toHaveBeenCalledTimes(1);
  expect(s.client.getQueryData<{ rows: Row[] }>(["list"])?.rows).toEqual([
    { id: "a", status: "active", version: 2 },
    { id: "b", status: "idle", version: 1 },
  ]);

  s.listRebuild.mockClear();
  s.detailRebuild.mockClear();

  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => ({
      rows: [
        { id: "a", status: "done", version: 3 },
        { id: "b", status: "idle", version: 1 },
      ],
    }),
    staleTime: 0,
  });

  expect(s.listRebuild).not.toHaveBeenCalled();
  expect(s.detailRebuild).toHaveBeenCalledTimes(1);
  expect(s.client.getQueryData<Row>(["detail", "a"])).toEqual({
    id: "a",
    status: "done",
    version: 3,
  });
});

it("still rematerializes the writer query when view.shows filters an incoming item", async () => {
  const s = createSpySetup();
  await s.client.fetchQuery({
    queryKey: ["list"],
    queryFn: async () => ({
      rows: [
        { id: "a", status: "hidden", version: 1 },
        { id: "b", status: "idle", version: 1 },
      ],
    }),
    staleTime: 0,
  });

  expect(s.listRebuild).toHaveBeenCalledTimes(1);
  expect(s.client.getQueryData<{ rows: Row[] }>(["list"])?.rows).toEqual([
    { id: "b", status: "idle", version: 1 },
  ]);
});

interface OptionalRow {
  id: string;
  status: string;
  version: number;
  archived?: boolean;
  tag?: string;
}

it("falls back to rematerialize when an incoming item omits an optional field present on the merged entity", async () => {
  const client = new QueryClient();
  clients.push(client);
  const collection = new KeyedCollection<OptionalRow>("optional-rows");
  const rebuild = vi.fn(
    (data: unknown, items: ReadonlyMap<string, readonly unknown[]>) => ({
      ...(data as object),
      rows: items.get("rows"),
    }),
  );
  const viewWithOptional: KeyedView<OptionalRow> = {
    collection,
    slots: (data) => [
      { key: "rows", items: (data as { rows: OptionalRow[] }).rows },
    ],
    rebuild,
    keyOf: (item) => (item as OptionalRow).id,
    read(item, current, fresh) {
      const row = item as OptionalRow;
      if (
        current === undefined ||
        row.version > current.version ||
        (row.version === current.version && fresh)
      ) {
        return { ...current, ...row };
      }
      return current;
    },
    write: (item, _prior, current) => ({
      ...current,
      ...(item as OptionalRow),
    }),
    render: (item, entity) => ({ ...(item as OptionalRow), ...entity }),
    matches(item, entity) {
      const row = item as Record<string, unknown>;
      for (const key of Object.keys(entity)) {
        if (
          !Object.hasOwn(row, key) ||
          !Object.is(row[key], Reflect.get(entity, key))
        ) {
          return false;
        }
      }
      return true;
    },
  };
  registerKeyedViews(client, (queryKey) =>
    queryKey[0] === "opt" ? viewWithOptional : undefined,
  );

  await client.fetchQuery({
    queryKey: ["opt", "a"],
    queryFn: async () => ({
      rows: [{ id: "a", status: "idle", version: 1, tag: "from-store" }],
    }),
    staleTime: 0,
  });
  expect(rebuild).not.toHaveBeenCalled();

  await client.fetchQuery({
    queryKey: ["opt", "a"],
    queryFn: async () => ({
      rows: [{ id: "a", status: "active", version: 2 }],
    }),
    staleTime: 0,
  });

  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(
    client.getQueryData<{ rows: OptionalRow[] }>(["opt", "a"])?.rows,
  ).toEqual([{ id: "a", status: "active", version: 2, tag: "from-store" }]);

  rebuild.mockClear();
  await client.fetchQuery({
    queryKey: ["opt", "a"],
    queryFn: async () => ({
      rows: [
        {
          id: "a",
          status: "done",
          version: 3,
          tag: "from-store",
          extraUnowned: 42,
        } as OptionalRow,
      ],
    }),
    staleTime: 0,
  });

  expect(rebuild).not.toHaveBeenCalled();
  expect(
    client.getQueryData<{ rows: Record<string, unknown>[] }>(["opt", "a"])
      ?.rows,
  ).toEqual([
    {
      id: "a",
      status: "done",
      version: 3,
      tag: "from-store",
      extraUnowned: 42,
    },
  ]);
});

it("matches an always-rematerialize oracle across 100 interleaved writes, refetches, overlays, duplicates, and insertions", async () => {
  interface ParityListData {
    slotA: OptionalRow[];
    slotB: OptionalRow[];
  }

  function createParityHarness(forceRematerialize: boolean) {
    const client = new QueryClient();
    clients.push(client);
    const collection = new KeyedCollection<OptionalRow>(
      forceRematerialize ? "oracle" : "fast",
    );
    let rebuildCount = 0;

    const matchesRow = (item: unknown, entity: OptionalRow) => {
      if (forceRematerialize) return false;
      const row = item as Record<string, unknown>;
      for (const key of Object.keys(entity)) {
        if (
          !Object.hasOwn(row, key) ||
          !Object.is(row[key], Reflect.get(entity, key))
        ) {
          return false;
        }
      }
      return true;
    };

    const readRow = (
      item: unknown,
      current: OptionalRow | undefined,
      fresh: boolean,
    ): OptionalRow => {
      const row = item as OptionalRow;
      if (
        current === undefined ||
        row.version > current.version ||
        (row.version === current.version && fresh)
      ) {
        const merged: OptionalRow = { ...current, ...row };
        if (
          current !== undefined &&
          Object.keys(merged).length === Object.keys(current).length &&
          Object.keys(merged).every((k) =>
            Object.is(Reflect.get(merged, k), Reflect.get(current, k)),
          )
        ) {
          return current;
        }
        return merged;
      }
      return current;
    };

    const writeRow = (
      item: unknown,
      prior: unknown,
      current: OptionalRow,
    ): OptionalRow => {
      const next = item as Record<string, unknown>;
      const prev = prior as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      for (const key of Object.keys(next)) {
        if (!Object.is(next[key], prev[key])) patch[key] = next[key];
      }
      return Object.keys(patch).length === 0
        ? current
        : ({ ...current, ...patch } as OptionalRow);
    };

    const renderRow = (item: unknown, entity: OptionalRow): OptionalRow => ({
      ...(item as OptionalRow),
      ...entity,
    });

    const listView = (filterArchived: boolean): KeyedView<OptionalRow> => ({
      collection,
      slots: (data) => {
        const list = data as ParityListData;
        return [
          { key: "slotA", items: list.slotA },
          { key: "slotB", items: list.slotB },
        ];
      },
      rebuild: (data, items) => {
        rebuildCount += 1;
        const list = data as ParityListData;
        return {
          slotA: (items.get("slotA") ?? list.slotA) as OptionalRow[],
          slotB: (items.get("slotB") ?? list.slotB) as OptionalRow[],
        };
      },
      keyOf: (item) => (item as OptionalRow).id,
      read: readRow,
      write: writeRow,
      render: renderRow,
      matches: matchesRow,
      ...(filterArchived
        ? { shows: (entity) => entity.archived !== true }
        : {}),
    });

    const activeListView = listView(true);
    const allListView = listView(false);
    const detailView: KeyedView<OptionalRow> = {
      collection,
      slots: (data) => [{ key: "detail", items: [data] }],
      rebuild: (data, items) => {
        rebuildCount += 1;
        return items.get("detail")?.[0] ?? data;
      },
      keyOf: (item) => (item as OptionalRow).id,
      read: readRow,
      write: writeRow,
      render: renderRow,
      matches: matchesRow,
    };

    registerKeyedViews(client, (queryKey) => {
      if (queryKey[0] === "list" && queryKey[1] === "active")
        return activeListView;
      if (queryKey[0] === "list" && queryKey[1] === "all") return allListView;
      if (queryKey[0] === "detail") return detailView;
      return undefined;
    });

    return {
      client,
      collection,
      getRebuildCount: () => rebuildCount,
    };
  }

  const fast = createParityHarness(false);
  const oracle = createParityHarness(true);
  const harnesses = [fast, oracle] as const;

  let seed = 0x51a7c0de;
  const nextInt = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };

  const ids = ["t0", "t1", "t2", "t3", "t4", "t5"];
  const statuses = ["idle", "active", "stopping", "error"];
  const versions = new Map<string, number>(ids.map((id) => [id, 1]));
  const activePredictions: Array<{
    fast: ReturnType<typeof beginOptimisticMutation>;
    oracle: ReturnType<typeof beginOptimisticMutation>;
  }> = [];

  const makeRow = (
    id: string,
    versionDelta: number,
    archived = false,
    includeTag = true,
  ): OptionalRow => {
    const version = Math.max(1, (versions.get(id) ?? 1) + versionDelta);
    if (versionDelta > 0) versions.set(id, version);
    const status = statuses[nextInt(statuses.length)]!;
    return includeTag
      ? { id, status, version, archived, tag: `v${version}` }
      : { id, status, version, archived };
  };

  const queryKeys = [
    ["list", "active"],
    ["list", "all"],
    ...ids.map((id) => ["detail", id]),
  ];

  const assertParity = (step: number) => {
    for (const key of queryKeys) {
      expect(
        fast.client.getQueryData(key),
        `step ${step} key ${key.join(":")}`,
      ).toEqual(oracle.client.getQueryData(key));
    }
    for (const id of ids) {
      expect(
        readKeyedEntity(fast.client, fast.collection, id),
        `step ${step} entity ${id}`,
      ).toEqual(readKeyedEntity(oracle.client, oracle.collection, id));
    }
  };

  const initialActive: ParityListData = {
    slotA: [makeRow("t0", 0), makeRow("t1", 0), makeRow("t2", 0)],
    slotB: [makeRow("t3", 0), makeRow("t4", 0)],
  };
  await Promise.all(
    harnesses.map((h) =>
      h.client.fetchQuery({
        queryKey: ["list", "active"],
        queryFn: async () => structuredClone(initialActive),
        staleTime: 0,
      }),
    ),
  );
  assertParity(0);

  for (let step = 1; step <= 100; step += 1) {
    const op = nextInt(10);
    const id = ids[nextInt(ids.length)]!;

    if (op === 0 || op === 1) {
      const stale = nextInt(3) === 0;
      const includeTag = nextInt(3) !== 0;
      const listData: ParityListData = {
        slotA: [
          makeRow("t0", stale ? -1 : 1, nextInt(6) === 0, includeTag),
          makeRow("t1", stale ? -1 : 0, nextInt(6) === 0, includeTag),
          makeRow("t2", stale ? 0 : 1, false, includeTag),
        ],
        slotB: [
          makeRow("t3", stale ? -1 : 1, nextInt(6) === 0, includeTag),
          makeRow("t4", stale ? 0 : 1, false, includeTag),
        ],
      };
      const targetKey = op === 0 ? ["list", "active"] : ["list", "all"];
      await Promise.all(
        harnesses.map((h) =>
          h.client.fetchQuery({
            queryKey: targetKey,
            queryFn: async () => structuredClone(listData),
            staleTime: 0,
          }),
        ),
      );
    } else if (op === 2) {
      const detailRow = makeRow(
        id,
        nextInt(3) === 0 ? -1 : 1,
        nextInt(5) === 0,
        nextInt(2) === 0,
      );
      await Promise.all(
        harnesses.map((h) =>
          h.client.fetchQuery({
            queryKey: ["detail", id],
            queryFn: async () => structuredClone(detailRow),
            staleTime: 0,
          }),
        ),
      );
    } else if (op === 3) {
      const nextStatus = statuses[nextInt(statuses.length)]!;
      const archiveOverlay = nextInt(3) === 0;
      const tagOverlay = `opt-${step}`;
      const apply = (row: OptionalRow): OptionalRow => ({
        ...row,
        status: nextStatus,
        ...(archiveOverlay ? { archived: true } : {}),
        tag: tagOverlay,
      });
      activePredictions.push({
        fast: beginOptimisticMutation(fast.client, [
          optimisticKeyedUpdate(fast.collection, id, apply),
        ]),
        oracle: beginOptimisticMutation(oracle.client, [
          optimisticKeyedUpdate(oracle.collection, id, apply),
        ]),
      });
    } else if (op === 4 && activePredictions.length > 0) {
      const index = nextInt(activePredictions.length);
      const [prediction] = activePredictions.splice(index, 1);
      if (nextInt(2) === 0) {
        prediction!.fast.rollback();
        prediction!.oracle.rollback();
      } else {
        prediction!.fast.accept();
        prediction!.oracle.accept();
      }
    } else if (op === 5) {
      const patched = makeRow(id, 1, nextInt(5) === 0, nextInt(2) === 0);
      for (const h of harnesses) {
        writeKeyedEntity(h.client, h.collection, id, (current) =>
          current === undefined ? current : { ...current, ...patched },
        );
      }
    } else if (op === 6) {
      const dupLow = makeRow(id, 0, false, true);
      const dupHigh = makeRow(id, 1, false, true);
      const duplicatePayload: ParityListData = {
        slotA: [dupLow, makeRow("t1", 0)],
        slotB: [dupHigh, makeRow("t3", 0)],
      };
      await Promise.all(
        harnesses.map((h) =>
          h.client.fetchQuery({
            queryKey: ["list", "active"],
            queryFn: async () => structuredClone(duplicatePayload),
            staleTime: 0,
          }),
        ),
      );
    } else if (op === 7) {
      const freshDetail = makeRow("t5", 1, false, true);
      await Promise.all(
        harnesses.map((h) =>
          h.client.fetchQuery({
            queryKey: ["detail", "t5"],
            queryFn: async () => structuredClone(freshDetail),
            staleTime: 0,
          }),
        ),
      );
      for (const h of harnesses) {
        insertKeyedEntry(
          h.client,
          ["list", "active"],
          h.collection,
          "t5",
          (_data, entity) => ({ slot: "slotB", item: { ...entity } }),
        );
      }
    } else if (op === 8) {
      const nextStatus = statuses[nextInt(statuses.length)]!;
      for (const h of harnesses) {
        const current = h.client.getQueryData<ParityListData>([
          "list",
          "active",
        ]);
        if (current !== undefined) {
          h.client.setQueryData<ParityListData>(["list", "active"], {
            slotA: current.slotA.map((row) =>
              row.id === id ? { ...row, status: nextStatus } : row,
            ),
            slotB: current.slotB,
          });
        }
      }
    } else {
      const confirmed = makeRow(id, 1, false, true);
      for (const h of harnesses) {
        confirmKeyedEntity(h.client, h.collection, id, (current) =>
          confirmed.version > current.version
            ? { ...current, ...confirmed }
            : undefined,
        );
      }
    }

    assertParity(step);
  }

  for (const prediction of activePredictions.splice(0)) {
    prediction.fast.rollback();
    prediction.oracle.rollback();
  }
  assertParity(101);
  expect(fast.getRebuildCount()).toBeLessThan(oracle.getRebuildCount());
});
