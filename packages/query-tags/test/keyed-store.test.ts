import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import {
  beginOptimisticMutation,
  confirmKeyedEntity,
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
