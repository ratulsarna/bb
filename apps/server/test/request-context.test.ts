import { createConnection, users } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { resolveRequestAccess } from "../src/request-access.js";
import { createAccessService } from "../src/services/access/access-service.js";
import {
  captureRequestSource,
  captureRequestUser,
  captureTrustedRemoteAddress,
  getRequestUser,
  getTrustedRemoteAddress,
  invalidateOwnerUserIdCache,
  resolveRequestAccessRoute,
  TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY,
} from "../src/request-context.js";

describe("request context", () => {
  it.each([
    ["/api/v1/threads", "10.0.0.5", {}, "direct"],
    ["/api/v1/threads", "127.0.0.1", {}, "direct"],
    [
      "/api/v1/threads",
      "127.0.0.1",
      { authorization: "Bearer bbl_local" },
      "loopback",
    ],
    [
      "/api/v1/threads",
      "127.0.0.1",
      { "x-forwarded-for": "10.0.0.5" },
      "direct",
    ],
    [
      "/api/v1/threads",
      "127.0.0.1",
      { "x-bb-tunnel-marker": "marker", "x-bb-gate-auth": "session" },
      "connect",
    ],
    ["/internal/session/events", "10.0.0.5", {}, null],
  ])(
    "labels %s from %s with %j as %s",
    async (path, remoteAddress, headers, expected) => {
      const access = createAccessService({
        db: createMigratedConnection(),
        localToken: "bbl_local",
        signingKey: "test-signing-key",
      });
      const app = new Hono();
      app.use("*", async (context, next) => {
        captureTrustedRemoteAddress(context);
        await resolveRequestAccess(
          context,
          {
            access: {
              ...access,
              isTunnelMarker: (value) => value === "marker",
            },
            config: { serverPort: 3334 },
            machineAuth: { verifyDaemonHostKey: async () => null },
            isPluginCallerToken: () => false,
            requireSignIn: () => true,
          },
          getTrustedRemoteAddress(context),
        );
        await next();
      });
      app.all("*", (context) =>
        context.json({ route: resolveRequestAccessRoute(context) }),
      );

      const response = await app.fetch(
        new Request(`http://127.0.0.1:3334${path}`, { headers }),
        { incoming: { socket: { remoteAddress } } },
      );

      await expect(response.json()).resolves.toEqual({ route: expected });
    },
  );

  it("captures the trusted remote address from node connection metadata", async () => {
    const app = new Hono();
    app.use("*", async (context, next) => {
      captureTrustedRemoteAddress(context);
      await next();
    });
    app.get("/", (context) =>
      context.json({
        address: getTrustedRemoteAddress(context),
      }),
    );

    const response = await app.fetch(new Request("http://example.test/"), {
      incoming: {
        socket: {
          remoteAddress: "127.0.0.1",
        },
      },
    });

    await expect(response.json()).resolves.toEqual({
      address: "127.0.0.1",
    });
  });

  it("stores undefined when connection metadata is unavailable", async () => {
    const app = new Hono();
    app.get("/", (context) => {
      captureTrustedRemoteAddress(context);
      return context.json({
        hasAddress:
          context.get(TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY) !== undefined,
      });
    });

    const response = await app.request("/");

    await expect(response.json()).resolves.toEqual({
      hasAddress: false,
    });
  });

  it("caches getOwnerUserId per DbConnection, skips caching before owner exists, and supports invalidation", async () => {
    let ownerQueries = 0;
    const db = createMigratedConnection({
      slowQueryLogger: {
        info(fields) {
          if (fields.sql.includes('"users"')) {
            ownerQueries += 1;
          }
        },
      },
      slowQueryThresholdMs: 0,
    });
    const secondDb = createMigratedConnection();
    const access = createAccessService({
      db,
      localToken: "bbl_local",
      signingKey: "test-signing-key",
    });

    function buildApp(targetDb: typeof db) {
      const app = new Hono();
      app.use("*", async (context, next) => {
        captureTrustedRemoteAddress(context);
        await resolveRequestAccess(
          context,
          {
            access,
            config: { serverPort: 3334 },
            machineAuth: { verifyDaemonHostKey: async () => null },
            isPluginCallerToken: () => false,
            requireSignIn: () => false,
          },
          getTrustedRemoteAddress(context),
        );
        captureRequestSource(context, {
          resolvePluginCaller: () => ({
            ok: false,
            reason: "missing",
          }),
          threadTokens: { verify: () => false },
        });
        captureRequestUser(context, targetDb);
        await next();
      });
      app.get("/", (context) =>
        context.json({ userId: getRequestUser(context) }),
      );
      return app;
    }

    try {
      const app = buildApp(db);
      ownerQueries = 0;

      const first = await app.fetch(new Request("http://127.0.0.1:3334/"), {
        incoming: { socket: { remoteAddress: "127.0.0.1" } },
      });
      const firstBody = (await first.json()) as { userId: string };
      expect(firstBody.userId).toMatch(/^usr_/u);
      expect(ownerQueries).toBe(1);

      for (let i = 0; i < 5; i += 1) {
        const next = await app.fetch(new Request("http://127.0.0.1:3334/"), {
          incoming: { socket: { remoteAddress: "127.0.0.1" } },
        });
        await expect(next.json()).resolves.toEqual(firstBody);
      }
      expect(ownerQueries).toBe(1);

      const secondApp = buildApp(secondDb);
      const other = await secondApp.fetch(
        new Request("http://127.0.0.1:3334/"),
        {
          incoming: { socket: { remoteAddress: "127.0.0.1" } },
        },
      );
      const otherBody = (await other.json()) as { userId: string };
      expect(otherBody.userId).toMatch(/^usr_/u);

      invalidateOwnerUserIdCache(db);
      const afterInvalidate = await app.fetch(
        new Request("http://127.0.0.1:3334/"),
        {
          incoming: { socket: { remoteAddress: "127.0.0.1" } },
        },
      );
      await expect(afterInvalidate.json()).resolves.toEqual(firstBody);
      expect(ownerQueries).toBe(2);

      const unseededDb = createConnection(":memory:");
      try {
        unseededDb.$client.exec(
          "CREATE TABLE users (id TEXT PRIMARY KEY, display_name TEXT NOT NULL)",
        );
        const unseededApp = buildApp(unseededDb);
        const missingRes = await unseededApp.fetch(
          new Request("http://127.0.0.1:3334/"),
          {
            incoming: { socket: { remoteAddress: "127.0.0.1" } },
          },
        );
        expect(missingRes.status).toBe(500);

        unseededDb
          .insert(users)
          .values({ id: "usr_seeded_later", displayName: "Owner" })
          .run();
        const seededRes = await unseededApp.fetch(
          new Request("http://127.0.0.1:3334/"),
          {
            incoming: { socket: { remoteAddress: "127.0.0.1" } },
          },
        );
        expect(seededRes.status).toBe(200);
        await expect(seededRes.json()).resolves.toEqual({
          userId: "usr_seeded_later",
        });
      } finally {
        unseededDb.$client.close();
      }
    } finally {
      db.$client.close();
      secondDb.$client.close();
    }
  });
});
