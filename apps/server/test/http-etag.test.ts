import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThread, getOwnerUserId, updateThread } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  conditionalJsonResponse,
  weakEntityTagForText,
} from "../src/http-etag.js";
import { createApp, registerStaticAppRoutes } from "../src/server.js";
import { createTestAppHarness } from "./helpers/test-app.js";

describe("conditionalJsonResponse", () => {
  it("returns ETag, Cache-Control, Vary and responds with 304 when If-None-Match matches", async () => {
    const payload = { hello: "world", items: [1, 2, 3] };
    const first = conditionalJsonResponse(
      { req: { header: () => undefined } },
      payload,
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect(first.headers.get("vary")).toBe("Accept-Encoding");
    expect(first.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    const etag = first.headers.get("etag");
    expect(etag).toBe(weakEntityTagForText(JSON.stringify(payload)));
    expect(await first.json()).toEqual(payload);

    const notModified = conditionalJsonResponse(
      {
        req: {
          header: (name) =>
            name.toLowerCase() === "if-none-match"
              ? (etag ?? undefined)
              : undefined,
        },
      },
      payload,
    );
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(etag);
    expect(notModified.headers.get("cache-control")).toBe("private, no-cache");
    expect(notModified.headers.get("vary")).toBe("Accept-Encoding");
    expect(await notModified.text()).toBe("");

    const changed = conditionalJsonResponse(
      {
        req: {
          header: (name) =>
            name.toLowerCase() === "if-none-match"
              ? (etag ?? undefined)
              : undefined,
        },
      },
      { ...payload, items: [1, 2, 4] },
    );
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
  });
});

describe("API ETag and 304 revalidation", () => {
  it("revalidates sidebar-bootstrap with 304 and invalidates immediately after a thread mutation", async () => {
    const harness = await createTestAppHarness();
    try {
      const thread = createThread(harness.db, harness.hub, {
        projectId: PERSONAL_PROJECT_ID,
        title: "Initial title",
        providerId: "claude-code",
        createdByUserId: getOwnerUserId(harness.db),
      });

      const first = await harness.app.request("/api/v1/sidebar-bootstrap", {
        headers: { "accept-encoding": "gzip" },
      });
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("private, no-cache");
      expect(first.headers.get("vary")).toContain("Accept-Encoding");
      const etag = first.headers.get("etag");
      expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/u);

      const second = await harness.app.request("/api/v1/sidebar-bootstrap", {
        headers: {
          "accept-encoding": "gzip",
          "if-none-match": etag ?? "",
        },
      });
      expect(second.status).toBe(304);
      expect(second.headers.get("etag")).toBe(etag);
      expect(second.headers.get("cache-control")).toBe("private, no-cache");
      expect(await second.text()).toBe("");

      updateThread(harness.db, harness.hub, thread.id, {
        title: "Renamed title",
      });

      const afterMutation = await harness.app.request(
        "/api/v1/sidebar-bootstrap",
        {
          headers: { "if-none-match": etag ?? "" },
        },
      );
      expect(afterMutation.status).toBe(200);
      expect(afterMutation.headers.get("etag")).not.toBe(etag);
      const body = (await afterMutation.json()) as {
        personalProject: { threads: Array<{ title: string | null }> };
      };
      expect(body.personalProject.threads[0]?.title).toBe("Renamed title");
    } finally {
      await harness.cleanup();
    }
  });

  it("revalidates plugins/contributions, plugins/shell-summary, and system/providers/catalog with 304", async () => {
    const harness = await createTestAppHarness();
    try {
      for (const path of [
        "/api/v1/plugins/contributions",
        "/api/v1/plugins/shell-summary",
        "/api/v1/system/providers/catalog",
      ]) {
        const first = await harness.app.request(path);
        expect(first.status).toBe(200);
        expect(first.headers.get("cache-control")).toBe("private, no-cache");
        expect(first.headers.get("vary")).toContain("Accept-Encoding");
        const etag = first.headers.get("etag");
        expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/u);

        const second = await harness.app.request(path, {
          headers: { "if-none-match": etag ?? "" },
        });
        expect(second.status).toBe(304);
        expect(second.headers.get("etag")).toBe(etag);
        expect(second.headers.get("cache-control")).toBe("private, no-cache");
        expect(await second.text()).toBe("");
      }
    } finally {
      await harness.cleanup();
    }
  });
});

describe("cached app shell template and rendered head", () => {
  it("serves 304 on repeat GET / and refreshes when index.html or rendered head changes", async () => {
    const staticDir = await mkdtemp(join(tmpdir(), "bb-shell-cache-"));
    const indexPath = join(staticDir, "index.html");
    await writeFile(
      indexPath,
      "<!doctype html><html><head><title>v1</title></head><body>ok</body></html>",
    );
    let headTag = '<meta name="rev" content="1">';
    const renderHead = vi.fn(() => headTag);
    const app = new Hono();
    registerStaticAppRoutes(app, staticDir, renderHead);

    try {
      const first = await app.request("/");
      expect(first.status).toBe(200);
      const firstEtag = first.headers.get("etag");
      expect(firstEtag).toMatch(/^W\/"[0-9a-f]{32}"$/u);
      expect(await first.text()).toContain(
        '<meta name="rev" content="1"></head>',
      );

      const second = await app.request("/", {
        headers: { "if-none-match": firstEtag ?? "" },
      });
      expect(second.status).toBe(304);
      expect(second.headers.get("etag")).toBe(firstEtag);

      headTag = '<meta name="rev" content="2">';
      const headChanged = await app.request("/", {
        headers: { "if-none-match": firstEtag ?? "" },
      });
      expect(headChanged.status).toBe(200);
      const secondEtag = headChanged.headers.get("etag");
      expect(secondEtag).not.toBe(firstEtag);
      expect(await headChanged.text()).toContain(
        '<meta name="rev" content="2"></head>',
      );

      await writeFile(
        indexPath,
        "<!doctype html><html><head><title>v2-updated</title></head><body>ok</body></html>",
      );
      const future = new Date(Date.now() + 5_000);
      await utimes(indexPath, future, future);

      const templateChanged = await app.request("/", {
        headers: { "if-none-match": secondEtag ?? "" },
      });
      expect(templateChanged.status).toBe(200);
      expect(templateChanged.headers.get("etag")).not.toBe(secondEtag);
      expect(await templateChanged.text()).toContain(
        "<title>v2-updated</title>",
      );
    } finally {
      await rm(staticDir, { force: true, recursive: true });
    }
  });

  it("returns 304 on createApp root shell when unchanged", async () => {
    const staticDir = await mkdtemp(join(tmpdir(), "bb-app-shell-304-"));
    await writeFile(
      join(staticDir, "index.html"),
      "<!doctype html><html><head><title>bb</title></head><body></body></html>",
    );
    const harness = await createTestAppHarness();
    const serverApp = createApp(harness.deps, { staticDir });
    try {
      const first = await serverApp.app.request("/");
      expect(first.status).toBe(200);
      const etag = first.headers.get("etag");
      expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/u);

      const second = await serverApp.app.request("/", {
        headers: { "if-none-match": etag ?? "" },
      });
      expect(second.status).toBe(304);
      expect(second.headers.get("etag")).toBe(etag);
    } finally {
      await serverApp.closeWebSockets();
      await harness.cleanup();
      await rm(staticDir, { force: true, recursive: true });
    }
  });
});
