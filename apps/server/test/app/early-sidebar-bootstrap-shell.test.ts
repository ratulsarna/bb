import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setExperiments, setRequireSignIn } from "@bb/db";
import { describe, expect, it } from "vitest";
import {
  APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID,
  renderSidebarBootstrapShellHint,
} from "../../src/early-sidebar-bootstrap-shell.js";
import { createApp } from "../../src/server.js";
import { createTestAppHarness } from "../helpers/test-app.js";

function extractHint(html: string): Record<string, unknown> | null {
  const match = new RegExp(
    `<script type="application/json" id="${APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID}">(.*?)</script>`,
    "su",
  ).exec(html);
  if (!match?.[1]) {
    return null;
  }
  return JSON.parse(match[1]) as Record<string, unknown>;
}

describe("early sidebar bootstrap shell hint", () => {
  it("embeds sidebarPagination in authenticated shells and updates when toggled", async () => {
    const staticDir = await mkdtemp(join(tmpdir(), "bb-early-sidebar-hint-"));
    await writeFile(
      join(staticDir, "index.html"),
      '<!doctype html><html><head><title>bb</title></head><body><div id="root"></div></body></html>',
    );
    const harness = await createTestAppHarness();
    const serverApp = createApp(harness.deps, { staticDir });
    try {
      const defaultHtml = await (await serverApp.app.request("/")).text();
      expect(extractHint(defaultHtml)).toEqual({
        sidebarPagination: false,
        childrenSummary: false,
      });
      expect(defaultHtml).toMatch(
        /<script type="application\/json" id="bb-plugin-list">.*?<\/script><\/head>/su,
      );

      setExperiments(harness.deps.db, { sidebarPagination: true });
      const compactHtml = await (await serverApp.app.request("/")).text();
      expect(extractHint(compactHtml)).toEqual({
        sidebarPagination: true,
        childrenSummary: false,
      });
    } finally {
      await serverApp.closeWebSockets();
      await harness.cleanup();
      await rm(staticDir, { force: true, recursive: true });
    }
  });

  it("omits the hint when a request is unauthenticated", async () => {
    const staticDir = await mkdtemp(join(tmpdir(), "bb-early-sidebar-unauth-"));
    await writeFile(
      join(staticDir, "index.html"),
      '<!doctype html><html><head><title>bb</title></head><body><div id="root"></div></body></html>',
    );
    const harness = await createTestAppHarness();
    setExperiments(harness.deps.db, { serverRoutes: true });
    setRequireSignIn(harness.deps.db, true);
    const serverApp = createApp(harness.deps, { staticDir });
    try {
      expect(renderSidebarBootstrapShellHint(harness.deps.db, false)).toBe("");
      const html = await (
        await serverApp.app.fetch(new Request("http://192.168.1.42:3334/"), {
          incoming: { socket: { remoteAddress: "192.168.1.42" } },
        })
      ).text();
      expect(html).not.toContain(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID);
      expect(html).toContain('"authenticated":false');
    } finally {
      await serverApp.closeWebSockets();
      await harness.cleanup();
      await rm(staticDir, { force: true, recursive: true });
    }
  });
});
