import { describe, expect, it } from "vitest";
import { createConnection } from "../../src/connection.js";
import { noopNotifier } from "../../src/notifier.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import {
  archiveThread,
  createThread,
  searchThreadsWithPendingInteractionState,
  THREAD_SEARCH_COUNTED_MATCHES_MAX,
  THREAD_SEARCH_RARE_SEGMENT_MAX,
  upsertThreadSearchSegments,
} from "../../src/data/threads.js";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
interface FixtureThread {
  title: string | null;
  titleFallback: string | null;
  messages: readonly string[];
  updatedAt: number;
  archived: boolean;
}

interface RankingCase {
  query: string;
  group: "active" | "archived";
  titleMatches: readonly string[];
}

function thread(
  title: string | null,
  messages: readonly string[],
  updatedAt: number,
  options: { titleFallback?: string; archived?: boolean } = {},
): FixtureThread {
  return {
    title,
    titleFallback: options.titleFallback ?? null,
    messages,
    updatedAt,
    archived: options.archived ?? false,
  };
}

const workspace: readonly FixtureThread[] = [
  thread("Moss plugins", ["Pin the plugin list in the sidebar"], 10),
  thread("Moss editor", ["the editor loads plugins lazily"], 40),
  thread("Quick switcher in palette", ["open the last thread first"], 12),
  thread("Coordinator Mode", ["spawn workers from the lead"], 14),
  thread("Google Ads spike", ["the spend doubled overnight"], 16),
  thread("Plugins blog post", ["draft the intro"], 18),
  thread("Redesign info panel", ["group the sections in one list"], 20),
  thread("Thread title fixes", ["titles drop the emoji"], 22),
  thread("Café sync", ["move the weekly call"], 24),
  thread("Plugin SDK docs", ["document the slots"], 26),
  thread(null, ["start with the importer"], 28, {
    titleFallback: "Add a regression test for search",
  }),
  thread(
    "Weekly planning",
    [
      "moss plugins moss plugins moss plugins",
      "quick switcher notes in the palette",
      "coordinator mode and the thread title",
    ],
    95,
    { titleFallback: "regression test the importer" },
  ),
  thread(
    "Content strategy and calendar",
    [
      "google ads google ads budget",
      "review google ads in the calendar",
      "the ads team wants google numbers",
    ],
    90,
  ),
  thread(
    "Rename child threads to subthreads",
    [
      "the info panel shows the thread title",
      "info panel info panel",
      "add a regression test in the panel",
    ],
    85,
  ),
  thread(
    "Sidebar updates",
    [
      "plugins blog",
      "the cafe sync link",
      "sdk notes in the docs",
      "a regression test for the sidebar",
    ],
    80,
  ),
  thread("iPhone promotional screenshot", ["capture the hero"], 30, {
    archived: true,
  }),
  thread(
    "Launch checklist",
    ["iphone promotional copy for the launch", "iphone promotional again"],
    70,
    { archived: true },
  ),
];

const cases: readonly RankingCase[] = [
  { query: "moss plugins", group: "active", titleMatches: ["Moss plugins"] },
  { query: "mos p", group: "active", titleMatches: ["Moss plugins"] },
  { query: "m p", group: "active", titleMatches: ["Moss plugins"] },
  { query: "plugins absentword", group: "active", titleMatches: [] },
  {
    query: "quick switcher",
    group: "active",
    titleMatches: ["Quick switcher in palette"],
  },
  {
    query: "coordinator mode",
    group: "active",
    titleMatches: ["Coordinator Mode"],
  },
  { query: "google ads", group: "active", titleMatches: ["Google Ads spike"] },
  {
    query: "plugins blog",
    group: "active",
    titleMatches: ["Plugins blog post"],
  },
  {
    query: "info panel",
    group: "active",
    titleMatches: ["Redesign info panel"],
  },
  {
    query: "thread title",
    group: "active",
    titleMatches: ["Thread title fixes"],
  },
  {
    query: "moss",
    group: "active",
    titleMatches: ["Moss editor", "Moss plugins"],
  },
  {
    query: "iphone promotional",
    group: "archived",
    titleMatches: ["iPhone promotional screenshot"],
  },
  {
    query: "regression test",
    group: "active",
    titleMatches: ["Add a regression test for search"],
  },
  { query: "cafe", group: "active", titleMatches: ["Café sync"] },
  { query: "plugin-sdk", group: "active", titleMatches: ["Plugin SDK docs"] },
  {
    query: "in",
    group: "active",
    titleMatches: ["Redesign info panel", "Quick switcher in palette"],
  },
  { query: "the", group: "active", titleMatches: [] },
];

function searchWords(text: string): string[] {
  return (
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function hasEveryWord(texts: readonly string[], query: string): boolean {
  const textWords = texts.flatMap(searchWords);
  return searchWords(query).every((queryWord) =>
    textWords.some((word) => word.startsWith(queryWord)),
  );
}

function displayTitle(fixture: FixtureThread): string {
  return fixture.title ?? fixture.titleFallback ?? "";
}

function seedWorkspace(): ReturnType<typeof createConnection> {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "test-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  const setUpdatedAt = db.$client.prepare(
    "UPDATE threads SET updated_at = ? WHERE id = ?",
  );
  for (const fixture of workspace) {
    const created = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      title: fixture.title,
      titleFallback: fixture.titleFallback,
    });
    upsertThreadSearchSegments(db, {
      segments: fixture.messages.map((text, index) => ({
        threadId: created.id,
        sourceKind: index % 2 === 0 ? "user_message" : "assistant_message",
        sourceKey: `event:${index + 1}`,
        sourceSeq: index + 1,
        text,
      })),
    });
    if (fixture.archived) archiveThread(db, noopNotifier, created.id);
    setUpdatedAt.run(fixture.updatedAt, created.id);
  }
  return db;
}

describe("thread search ranking evals", () => {
  it.each(cases)("ranks $query", ({ query, group, titleMatches }) => {
    const db = seedWorkspace();
    try {
      const results = searchThreadsWithPendingInteractionState(db, {
        query,
        limitPerGroup: 20,
      })[group];
      const titles = results.results.map(
        (result) => result.thread.title ?? result.thread.titleFallback ?? "",
      );
      const expectedMatches = workspace.filter(
        (fixture) =>
          fixture.archived === (group === "archived") &&
          hasEveryWord(
            [
              fixture.title ?? "",
              fixture.titleFallback ?? "",
              ...fixture.messages,
            ],
            query,
          ),
      );

      expect(results.total).toBe(expectedMatches.length);
      expect(titles.slice(0, titleMatches.length)).toEqual(titleMatches);
      const rest = results.results.slice(titleMatches.length);
      expect(
        rest.filter((result) =>
          hasEveryWord(
            [result.thread.title || result.thread.titleFallback || ""],
            query,
          ),
        ),
      ).toEqual([]);
      expect(rest.map((result) => result.thread.updatedAt)).toEqual(
        rest.map((result) => result.thread.updatedAt).sort((a, b) => b - a),
      );
      expect([...titles].sort()).toEqual(
        expectedMatches.map(displayTitle).sort(),
      );
      const queryWords = searchWords(query);
      for (const result of results.results) {
        for (const match of result.matches) {
          expect(match.highlightRanges.length).toBeGreaterThan(0);
          for (const range of match.highlightRanges) {
            const [highlighted = ""] = searchWords(
              match.text.slice(range.start, range.end),
            );
            expect(
              queryWords.some((word) => highlighted.startsWith(word)),
            ).toBe(true);
          }
        }
      }
    } finally {
      db.$client.close();
    }
  });
});

describe("common multi-token search parity", () => {
  it("keeps newer cross-segment title+body matches ahead of older single-segment matches when all tokens are common", () => {
    const db = createMigratedConnection();
    try {
      const ownerId = getOwnerUserId(db);
      const host = upsertHost(db, noopNotifier, { name: "parity-host" });
      const { project } = createProject(db, noopNotifier, {
        name: "parity-project",
        source: { type: "local_path", hostId: host.id, path: "/tmp/parity" },
      });
      const setUpdatedAt = db.$client.prepare(
        "UPDATE threads SET updated_at = ? WHERE id = ?",
      );

      const noiseThreads = Array.from({ length: 12 }, (_, index) =>
        createThread(db, noopNotifier, {
          createdByUserId: ownerId,
          projectId: project.id,
          providerId: "codex",
          title: `Noise ${index}`,
        }),
      );
      const fillerTokens = [
        "server",
        "stall",
        "event",
        "loop",
        "query",
        "thread",
      ];
      const noiseCount = THREAD_SEARCH_RARE_SEGMENT_MAX + 50;
      const noiseSegments: Parameters<
        typeof upsertThreadSearchSegments
      >[1]["segments"][number][] = [];
      for (let i = 0; i < noiseCount; i += 1) {
        const target = noiseThreads[i % noiseThreads.length]!;
        const omitted = i % fillerTokens.length;
        const text = fillerTokens
          .filter((_, idx) => idx !== omitted)
          .join(" ");
        noiseSegments.push({
          threadId: target.id,
          sourceKind: "assistant_message",
          sourceKey: `noise:${i}`,
          sourceSeq: i + 1,
          text: `${text} filler ${i}`,
        });
      }
      upsertThreadSearchSegments(db, { segments: noiseSegments });
      for (let i = 0; i < noiseThreads.length; i += 1) {
        setUpdatedAt.run(10 + i, noiseThreads[i]!.id);
      }

      const fullTitleThread = createThread(db, noopNotifier, {
        createdByUserId: ownerId,
        projectId: project.id,
        providerId: "codex",
        title: "server stall event loop query thread title",
      });
      setUpdatedAt.run(50, fullTitleThread.id);

      const olderSingleSegThread = createThread(db, noopNotifier, {
        createdByUserId: ownerId,
        projectId: project.id,
        providerId: "codex",
        title: "Older single segment",
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: olderSingleSegThread.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "server stall event loop query thread in one message",
          },
        ],
      });
      setUpdatedAt.run(100, olderSingleSegThread.id);

      const newerCrossSegThread = createThread(db, noopNotifier, {
        createdByUserId: ownerId,
        projectId: project.id,
        providerId: "codex",
        title: "server stall investigation",
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: newerCrossSegThread.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "event loop blocked during request",
          },
          {
            threadId: newerCrossSegThread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:2",
            sourceSeq: 2,
            text: "slow query on main thread",
          },
        ],
      });
      setUpdatedAt.run(200, newerCrossSegThread.id);

      const archivedCrossSegThread = createThread(db, noopNotifier, {
        createdByUserId: ownerId,
        projectId: project.id,
        providerId: "codex",
        title: null,
        titleFallback: "server stall event loop query thread fallback",
      });
      archiveThread(db, noopNotifier, archivedCrossSegThread.id);
      setUpdatedAt.run(150, archivedCrossSegThread.id);

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "server stall event loop query thread",
        limitPerGroup: 3,
      });

      expect(results.active.results.map((r) => r.thread.id)).toEqual([
        fullTitleThread.id,
        newerCrossSegThread.id,
        olderSingleSegThread.id,
      ]);
      expect(results.active.total).toBe(3);
      expect(results.archived.results.map((r) => r.thread.id)).toEqual([
        archivedCrossSegThread.id,
      ]);
      expect(results.archived.total).toBe(1);
    } finally {
      db.$client.close();
    }
  });

  it("matches the oracle across broad common, uniform intersect, title-rich AND, and unicode fallback paths", () => {
    const db = createMigratedConnection();
    try {
      const ownerId = getOwnerUserId(db);
      const host = upsertHost(db, noopNotifier, { name: "oracle-host" });
      const { project } = createProject(db, noopNotifier, {
        name: "oracle-project",
        source: { type: "local_path", hostId: host.id, path: "/tmp/oracle" },
      });

      const insThread = db.$client.prepare(`
        INSERT INTO threads (
          id, project_id, provider_id, title, title_fallback, status, visibility,
          created_by_user_id, latest_attention_at, created_at, updated_at, archived_at
        ) VALUES (?, ?, 'codex', ?, ?, 'idle', 'visible', ?, ?, ?, ?, ?)
      `);
      const insSeg = db.$client.prepare(`
        INSERT INTO thread_search_segments (
          id, thread_id, source_kind, source_key, source_seq, text, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      interface Seeded {
        id: string;
        archived: boolean;
        updatedAt: number;
        title: string | null;
        titleFallback: string | null;
        segments: Array<{
          sourceKind: "title" | "title_fallback" | "user_message" | "assistant_message";
          sourceSeq: number | null;
          text: string;
        }>;
      }

      const seeded: Seeded[] = [];
      db.$client.transaction(() => {
        let segCounter = 0;
        for (let i = 0; i < 360; i += 1) {
          const id = `thr_oracle_${String(i).padStart(4, "0")}`;
          const archived = i % 2 === 1;
          const updatedAt = 10_000 + i;
          const isTitleRich = i < 240;
          const isUnicodeThread = i === 355;
          const isCrossSeg = i === 350 || i === 351;
          const isFallbackTitle = i === 352;
          const title = isFallbackTitle
            ? null
            : isTitleRich
              ? `commonalpha commonbeta rich ${i}`
              : isCrossSeg
                ? `commonalpha only ${i}`
                : isUnicodeThread
                  ? `Café commonalpha commonbeta`
                  : `plain ${i}`;
          const titleFallback = isFallbackTitle
            ? `commonalpha commonbeta fallback ${i}`
            : null;
          insThread.run(
            id,
            project.id,
            title,
            titleFallback,
            ownerId,
            updatedAt,
            updatedAt,
            updatedAt,
            archived ? updatedAt : null,
          );
          const segments: Seeded["segments"] = [];
          if (title !== null) {
            insSeg.run(
              `sg_${segCounter++}`,
              id,
              "title",
              "title",
              null,
              title,
              updatedAt,
              updatedAt,
            );
            segments.push({ sourceKind: "title", sourceSeq: null, text: title });
          }
          if (titleFallback !== null) {
            insSeg.run(
              `sg_${segCounter++}`,
              id,
              "title_fallback",
              "title_fallback",
              null,
              titleFallback,
              updatedAt,
              updatedAt,
            );
            segments.push({
              sourceKind: "title_fallback",
              sourceSeq: null,
              text: titleFallback,
            });
          }

          for (let s = 1; s <= 12; s += 1) {
            let text = `filler ${s}`;
            if (isTitleRich) {
              text = `commonalpha commonbeta body ${s}`;
            } else if (isCrossSeg && s === 3) {
              text = `commonbeta message ${s}`;
            } else if (i < 350) {
              text =
                s % 2 === 0
                  ? `commonalpha commonomega ${s}`
                  : `commonbeta commonomega ${s}`;
            }
            const sourceKind =
              s % 2 === 0 ? "assistant_message" : "user_message";
            insSeg.run(
              `sg_${segCounter++}`,
              id,
              sourceKind,
              `event:${s}`,
              s,
              text,
              updatedAt,
              updatedAt,
            );
            segments.push({ sourceKind, sourceSeq: s, text });
          }
          seeded.push({
            id,
            archived,
            updatedAt,
            title,
            titleFallback,
            segments,
          });
        }
      })();

      const runOracle = (query: string, limitPerGroup: number) => {
        const expectedFor = (archived: boolean) => {
          const matched = seeded
            .filter(
              (item) =>
                item.archived === archived &&
                hasEveryWord(
                  item.segments.map((s) => s.text),
                  query,
                ),
            )
            .map((item) => {
              const allowFallback = (item.title ?? "") === "";
              const titleMatch = item.segments.some(
                (s) =>
                  (s.sourceKind === "title" ||
                    (s.sourceKind === "title_fallback" && allowFallback)) &&
                  hasEveryWord([s.text], query),
              )
                ? 1
                : 0;
              return { ...item, titleMatch };
            })
            .sort(
              (a, b) =>
                b.titleMatch - a.titleMatch ||
                b.updatedAt - a.updatedAt ||
                (b.id > a.id ? 1 : b.id < a.id ? -1 : 0),
            );
          return {
            ids: matched.slice(0, limitPerGroup).map((item) => item.id),
            total: Math.min(matched.length, THREAD_SEARCH_COUNTED_MATCHES_MAX),
            totalCapped: matched.length > THREAD_SEARCH_COUNTED_MATCHES_MAX,
          };
        };

        const actual = searchThreadsWithPendingInteractionState(db, {
          query,
          limitPerGroup,
        });
        for (const [groupKey, archived] of [
          ["active", false],
          ["archived", true],
        ] as const) {
          const exp = expectedFor(archived);
          expect(actual[groupKey].results.map((r) => r.thread.id)).toEqual(
            exp.ids,
          );
          expect(actual[groupKey].total).toBe(exp.total);
          expect(actual[groupKey].totalCapped).toBe(exp.totalCapped);
        }
      };

      for (const limitPerGroup of [1, 5, 20]) {
        runOracle("commonalpha commonbeta", limitPerGroup);
        runOracle("commonalpha commonbeta commonomega", limitPerGroup);
        runOracle("cafe commonalpha commonbeta", limitPerGroup);
      }
    } finally {
      db.$client.close();
    }
  });
});
