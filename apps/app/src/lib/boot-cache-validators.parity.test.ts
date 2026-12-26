// @vitest-environment jsdom
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runningThreadCountFromError } from "@/components/app-update/app-update-presentation";
import { takeLegacyPluginWorkspaceTabs } from "@/components/plugin/plugin-workspace-state";
import {
  recallCodeFenceBox,
  resetCodeFenceBoxMemoryForTest,
} from "@/components/ui/code-fence-box-memory";
import {
  recallMarkdownImageSize,
  resetMarkdownImageSizesForTest,
} from "@/components/ui/markdown-image-sizes";
import { BbHttpError } from "@/lib/sdk";
import {
  deserializeSplitLayout,
  SPLIT_LAYOUT_SCHEMA_VERSION,
} from "@/lib/split-layout/persistence";
import {
  PLUGIN_COMPOSER_ACTION_USAGE_STORAGE_KEY,
  resetPluginComposerActionUsageForTest,
  usePluginComposerActionUsage,
} from "@/lib/plugin-composer-action-usage";
import { renderHook } from "@testing-library/react";

afterEach(() => {
  window.localStorage.clear();
  resetCodeFenceBoxMemoryForTest();
  resetMarkdownImageSizesForTest();
  resetPluginComposerActionUsageForTest();
});

describe("boot cache validator Zod parity", () => {
  it("matches original Zod schema for mobileRecentsCollapsedThreadIdsAtom", async () => {
    const schema = z.array(z.string().min(1)).max(10_000);
    const cases: unknown[] = [
      [],
      ["thr_1", "thr_2"],
      [""],
      [123],
      { a: 1 },
      null,
    ];
    for (const candidate of cases) {
      window.localStorage.setItem(
        "bb.mobileRecents.collapsedThreads",
        JSON.stringify(candidate),
      );
      vi.resetModules();
      const { mobileRecentsCollapsedThreadIdsAtom: atom } =
        await import("@/views/mobile-recents-collapse");
      const store = createStore();
      const actual = store.get(atom);
      const parsed = schema.safeParse(candidate);
      expect(actual).toEqual(parsed.success ? parsed.data : []);
    }
  });

  it("matches original Zod schema for runningThreadCountFromError", () => {
    const schema = z.object({
      code: z.literal("threads_running"),
      details: z.object({ runningThreadCount: z.number().int().positive() }),
    });
    const cases: unknown[] = [
      { code: "threads_running", details: { runningThreadCount: 3 } },
      {
        code: "threads_running",
        details: { runningThreadCount: 1, extra: true },
        extra: "ok",
      },
      { code: "threads_running", details: { runningThreadCount: 0 } },
      { code: "threads_running", details: { runningThreadCount: 1.5 } },
      { code: "other", details: { runningThreadCount: 2 } },
      null,
      [],
    ];
    for (const body of cases) {
      const error = new BbHttpError({
        status: 409,
        code: "threads_running",
        message: "conflict",
        body,
      });
      const parsed = schema.safeParse(body);
      expect(runningThreadCountFromError(error)).toBe(
        parsed.success ? parsed.data.details.runningThreadCount : null,
      );
    }
  });

  it("matches original Zod schema for markdown-image-sizes cache", () => {
    const schema = z.array(
      z.tuple([
        z.string(),
        z.number().int().positive(),
        z.number().int().positive(),
      ]),
    );
    const cases: unknown[] = [
      [["https://example.com/a.png", 640, 480]],
      [["https://example.com/a.png", 0, 480]],
      [["https://example.com/a.png", 640.5, 480]],
      [["https://example.com/a.png", 640]],
      "invalid",
    ];
    for (const candidate of cases) {
      resetMarkdownImageSizesForTest();
      window.localStorage.setItem(
        "bb.markdown-image-sizes.1",
        JSON.stringify(candidate),
      );
      const parsed = schema.safeParse(candidate);
      const expected =
        parsed.success && parsed.data[0]
          ? { width: parsed.data[0][1], height: parsed.data[0][2] }
          : null;
      expect(recallMarkdownImageSize("https://example.com/a.png")).toEqual(
        expected,
      );
    }
  });

  it("matches original Zod schema for code-fence-box-memory cache", () => {
    const schema = z.object({
      seen: z.number(),
      fences: z.record(
        z.string(),
        z.array(
          z.object({
            width: z.number(),
            height: z.number(),
            marginTop: z.number(),
            marginBottom: z.number(),
          }),
        ),
      ),
    });
    const cases: unknown[] = [
      {
        seen: 100,
        fences: {
          "0": [{ width: 400, height: 120, marginTop: 8, marginBottom: 8 }],
        },
      },
      {
        seen: "100",
        fences: {
          "0": [{ width: 400, height: 120, marginTop: 8, marginBottom: 8 }],
        },
      },
      {
        seen: 100,
        fences: {
          "0": [{ width: 400, height: "bad", marginTop: 8, marginBottom: 8 }],
        },
      },
      null,
    ];
    for (const candidate of cases) {
      resetCodeFenceBoxMemoryForTest();
      window.localStorage.setItem(
        "bb.code-fence-boxes.1.msg_1",
        JSON.stringify(candidate),
      );
      const parsed = schema.safeParse(candidate);
      expect(recallCodeFenceBox("msg_1", 0, 400)).toEqual(
        parsed.success ? (parsed.data.fences["0"]?.[0] ?? null) : null,
      );
    }
  });

  it("matches original Zod schema for plugin-composer-action-usage cache", () => {
    const schema = z.record(
      z.string().min(1),
      z.number().int().nonnegative().max(1_000_000_000),
    );
    const cases: unknown[] = [
      { "bb--git": 4, drafts: 0 },
      { "": 1 },
      { "bb--git": -1 },
      { "bb--git": 1.5 },
      { "bb--git": 1_000_000_001 },
      [],
    ];
    for (const candidate of cases) {
      resetPluginComposerActionUsageForTest();
      window.localStorage.setItem(
        PLUGIN_COMPOSER_ACTION_USAGE_STORAGE_KEY,
        JSON.stringify(candidate),
      );
      const { result, unmount } = renderHook(() =>
        usePluginComposerActionUsage(),
      );
      const parsed = schema.safeParse(candidate);
      expect(result.current).toEqual(parsed.success ? parsed.data : {});
      unmount();
    }
  });

  it("matches original Zod schema for legacy plugin workspace tabs", () => {
    const schema = z.object({
      tabs: z.array(z.string().min(1)).max(100),
      activePluginId: z.string().nullable(),
    });
    const cases: unknown[] = [
      { tabs: ["a", "b"], activePluginId: "b" },
      { tabs: ["a", "a"], activePluginId: "missing" },
      { tabs: [""], activePluginId: null },
      { tabs: ["a"], activePluginId: 42 },
      null,
    ];
    for (const candidate of cases) {
      window.localStorage.setItem(
        "bb.plugins.workspace.tabs",
        JSON.stringify(candidate),
      );
      const actual = takeLegacyPluginWorkspaceTabs();
      const parsed = schema.safeParse(candidate);
      if (!parsed.success) {
        expect(actual).toBeNull();
      } else {
        const detailKeys = [...new Set(parsed.data.tabs)];
        expect(actual).toEqual({
          detailKeys,
          activeDetailKey:
            parsed.data.activePluginId !== null &&
            detailKeys.includes(parsed.data.activePluginId)
              ? parsed.data.activePluginId
              : null,
        });
      }
    }
  });

  it("rejects extra keys and invalid search strings in deserializeSplitLayout", () => {
    const base = {
      version: SPLIT_LAYOUT_SCHEMA_VERSION,
      layout: {
        root: {
          type: "pane",
          paneId: "p1",
          content: {
            kind: "plugin-panel",
            pluginId: "notes",
            panelPath: "notes",
            subPath: "",
            search: "?a=1",
          },
        },
        focusedPaneId: "p1",
      },
    };
    expect(deserializeSplitLayout(JSON.stringify(base))).toEqual(base.layout);
    expect(
      deserializeSplitLayout(JSON.stringify({ ...base, extra: true })),
    ).toBeNull();
    expect(
      deserializeSplitLayout(
        JSON.stringify({
          ...base,
          layout: {
            ...base.layout,
            root: {
              ...base.layout.root,
              content: {
                ...base.layout.root.content,
                search: "?a=1#frag",
              },
            },
          },
        }),
      ),
    ).toBeNull();
  });
});
