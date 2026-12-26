// @vitest-environment jsdom

import {
  sidebarBootstrapResponseSchema,
  type SidebarBootstrapResponse,
} from "@bb/server-contract";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY,
  MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
  SIDEBAR_BOOTSTRAP_CACHE_KEY,
  readCachedCompactSidebarBootstrap,
  readCachedSidebarBootstrap,
  resetSidebarBootstrapCacheForTest,
  writeCachedCompactSidebarBootstrap,
  writeCachedSidebarBootstrap,
} from "./sidebar-bootstrap-cache";

function makeFullBootstrap(threadsPerProject = 2): SidebarBootstrapResponse {
  const projectThreads = Array.from({ length: threadsPerProject }, (_, i) =>
    makeThreadListEntry({ id: `thr_p_${i}`, projectId: "proj_alpha" }),
  );
  const personalThreads = Array.from({ length: threadsPerProject }, (_, i) =>
    makeThreadListEntry({
      id: `thr_personal_${i}`,
      projectId: "proj_personal",
    }),
  );
  return makeSidebarBootstrapResponse({
    sections: [{ id: "sec_1", name: "Focus", createdAt: 10, updatedAt: 20 }],
    projects: [
      makeProjectWithThreadsResponse({
        id: "proj_alpha",
        kind: "standard",
        name: "Alpha",
        threads: projectThreads,
        sources: [
          {
            id: "src_1",
            projectId: "proj_alpha",
            type: "local_path",
            hostId: "host_1",
            path: "/tmp/alpha",
            isDefault: true,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      }),
    ],
    personalProject: makeProjectWithThreadsResponse({
      id: "proj_personal",
      kind: "personal",
      name: "Personal",
      threads: personalThreads,
    }),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
  resetSidebarBootstrapCacheForTest();
});

describe("sidebar-bootstrap-cache", () => {
  it("bounds both full and compact cached payloads per project and preserves compact page metadata", () => {
    vi.useFakeTimers();
    const oversizeCount = MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT + 15;
    const compact: SidebarBootstrapResponse = {
      ...makeFullBootstrap(oversizeCount),
      page: {
        nextCursor: "cursor_abc",
        hasUnread: true,
        pendingCount: 3,
        attention: {
          pendingThreadIds: ["thr_p_0"],
          unreadThreadIds: ["thr_p_1"],
        },
      },
    };
    expect(() => sidebarBootstrapResponseSchema.parse(compact)).not.toThrow();

    writeCachedCompactSidebarBootstrap(compact);
    expect(
      window.localStorage.getItem(COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY),
    ).toBeNull();
    vi.advanceTimersByTime(5_000);

    const rawCompact = window.localStorage.getItem(
      COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY,
    );
    expect(rawCompact).not.toBeNull();
    const parsedCompact = sidebarBootstrapResponseSchema.parse(
      JSON.parse(rawCompact!),
    );
    expect(parsedCompact.projects[0]!.threads).toHaveLength(
      MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
    );
    expect(parsedCompact.personalProject.threads).toHaveLength(
      MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
    );
    expect(parsedCompact.page).toEqual(compact.page);

    resetSidebarBootstrapCacheForTest();
    const replayed = readCachedCompactSidebarBootstrap();
    expect(replayed).toEqual(parsedCompact);

    const full = makeFullBootstrap(oversizeCount);
    writeCachedSidebarBootstrap(full);
    vi.advanceTimersByTime(5_000);
    resetSidebarBootstrapCacheForTest();
    const replayedFull = readCachedSidebarBootstrap();
    expect(replayedFull?.projects[0]?.threads).toHaveLength(
      MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
    );
    expect(replayedFull?.personalProject.threads).toHaveLength(
      MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
    );
  });

  it("prunes entries written under older cache versions on fresh load and treats them as absent", async () => {
    vi.resetModules();
    const valid = makeFullBootstrap(1);
    window.localStorage.setItem(
      "bb.sidebar-bootstrap.0",
      JSON.stringify(valid),
    );
    window.localStorage.setItem(
      "bb.sidebar-bootstrap.0.compact",
      JSON.stringify(valid),
    );
    window.localStorage.setItem("bb.unrelated.0", "keep");

    const freshCache = await import("./sidebar-bootstrap-cache");
    expect(freshCache.readCachedSidebarBootstrap()).toBeNull();
    expect(freshCache.readCachedCompactSidebarBootstrap()).toBeNull();
    expect(window.localStorage.getItem("bb.sidebar-bootstrap.0")).toBeNull();
    expect(
      window.localStorage.getItem("bb.sidebar-bootstrap.0.compact"),
    ).toBeNull();
    expect(window.localStorage.getItem("bb.unrelated.0")).toBe("keep");
  });

  it.each([
    ["malformed JSON", "{not-json"],
    ["non-object root", JSON.stringify(["bad"])],
    ["missing personalProject", JSON.stringify({ sections: [], projects: [] })],
    [
      "invalid page.pendingCount",
      JSON.stringify({
        ...makeFullBootstrap(1),
        page: { nextCursor: null, hasUnread: false, pendingCount: -1 },
      }),
    ],
    [
      "strict section extra field",
      JSON.stringify({
        ...makeFullBootstrap(1),
        sections: [
          {
            id: "sec_1",
            name: "Focus",
            createdAt: 1,
            updatedAt: 2,
            extra: true,
          },
        ],
      }),
    ],
    [
      "invalid thread status",
      JSON.stringify({
        ...makeFullBootstrap(1),
        projects: [
          {
            ...makeFullBootstrap(1).projects[0]!,
            threads: [
              {
                ...makeThreadListEntry({ id: "thr_bad" }),
                status: "not-a-real-status",
              },
            ],
          },
        ],
      }),
    ],
    [
      "missing thread runtime",
      JSON.stringify({
        ...makeFullBootstrap(1),
        projects: [
          {
            ...makeFullBootstrap(1).projects[0]!,
            threads: [
              {
                ...makeThreadListEntry({ id: "thr_bad" }),
                runtime: null,
              },
            ],
          },
        ],
      }),
    ],
    [
      "invalid workEnvironmentIds element",
      JSON.stringify({
        ...makeFullBootstrap(1),
        projects: [
          {
            ...makeFullBootstrap(1).projects[0]!,
            threads: [
              {
                ...makeThreadListEntry({ id: "thr_bad" }),
                workEnvironmentIds: [123],
              },
            ],
          },
        ],
      }),
    ],
    [
      "invalid project source type",
      JSON.stringify({
        ...makeFullBootstrap(1),
        projects: [
          {
            ...makeFullBootstrap(1).projects[0]!,
            sources: [{ id: "s", type: "unknown" }],
          },
        ],
      }),
    ],
    [
      "invalid project defaultExecutionOptions permissionMode",
      JSON.stringify({
        ...makeFullBootstrap(1),
        projects: [
          {
            ...makeFullBootstrap(1).projects[0]!,
            defaultExecutionOptions: {
              providerId: "codex",
              model: "gpt-5",
              serviceTier: "default",
              reasoningLevel: "high",
              permissionMode: "invalid-mode",
            },
          },
        ],
      }),
    ],
  ])("rejects corrupt cached payload: %s", (_label, raw) => {
    window.localStorage.setItem(SIDEBAR_BOOTSTRAP_CACHE_KEY, raw);
    window.localStorage.setItem(COMPACT_SIDEBAR_BOOTSTRAP_CACHE_KEY, raw);
    expect(readCachedSidebarBootstrap()).toBeNull();
    expect(readCachedCompactSidebarBootstrap()).toBeNull();
  });

  it("accepts valid non-null project defaultExecutionOptions", () => {
    const valid = makeFullBootstrap(1);
    const withDefaults: SidebarBootstrapResponse = {
      ...valid,
      projects: [
        {
          ...valid.projects[0]!,
          defaultExecutionOptions: {
            providerId: "codex",
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "high",
            permissionMode: "full",
          },
        },
      ],
    };
    expect(() =>
      sidebarBootstrapResponseSchema.parse(withDefaults),
    ).not.toThrow();
    window.localStorage.setItem(
      SIDEBAR_BOOTSTRAP_CACHE_KEY,
      JSON.stringify(withDefaults),
    );
    expect(readCachedSidebarBootstrap()).toEqual(withDefaults);
  });
});
