import { Fzf, type FzfResultItem } from "fzf";
import { describe, expect, it } from "vitest";
import {
  FUZZY_MATCH_QUERY_MAX_LENGTH,
  fuzzyMatchPaths,
  fuzzyMatchText,
} from "../src/index.js";

describe("fuzzyMatchPaths", () => {
  it("ranks direct filename and path-boundary matches first", () => {
    const paths = [
      "fixtures/generated/prompt-log.ts",
      "apps/app/src/components/promptbox/PromptBox.tsx",
      "apps/app/src/components/promptbox/PromptMentionMenu.tsx",
      "apps/app/src/hooks/usePromptDraftStorage.ts",
    ];

    const matches = fuzzyMatchPaths({
      items: paths,
      query: "prompt",
      getPath: (path) => path,
      limit: 3,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "apps/app/src/components/promptbox/PromptBox.tsx",
      "apps/app/src/components/promptbox/PromptMentionMenu.tsx",
      "fixtures/generated/prompt-log.ts",
    ]);
  });

  it("matches subsequence queries", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/app/src/components/promptbox/PromptBox.tsx",
        "apps/app/src/components/promptbox/PromptMentionMenu.tsx",
      ],
      query: "pmtbx",
      getPath: (path) => path,
      limit: 5,
    });

    expect(matches[0].item).toBe(
      "apps/app/src/components/promptbox/PromptBox.tsx",
    );
    expect(matches[0].positions.length).toBeGreaterThan(0);
  });

  it("supports slash queries when paths use backslash separators", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps\\app\\src\\components\\promptbox\\PromptBox.tsx",
        "apps\\app\\src\\views\\PromptBox.tsx",
      ],
      query: "comp/prompt",
      getPath: (path) => path,
      limit: 5,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "apps\\app\\src\\components\\promptbox\\PromptBox.tsx",
    ]);
  });

  it("treats exact directory prefixes as scoped path searches", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/cli/src/commands/guide.ts",
        "plans/c.md",
        "plans/b.md",
        "plans/a.md",
        "apps/cli/src/commands/status.ts",
      ],
      query: "plans/",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "plans/a.md",
      "plans/b.md",
      "plans/c.md",
    ]);
  });

  it("ranks files under a matching directory before the slash is typed", () => {
    const paths = [
      "packages/db/test/query-plans.test.ts",
      "packages/workflow-runtime/src/playback.ts",
      "packages/agent-runtime/src/codex/generated/codex-app-server/schema/v2/TurnPlanStep.ts",
      "apps/server/src/services/threads/thread-execution-plan.ts",
      "plans/askuserquestion-option-preview.md",
      "plans/background-command-support.md",
      "plans/environment-branch-display.md",
    ];

    for (const query of ["pl", "pla", "plan", "plans"]) {
      const matches = fuzzyMatchPaths({
        items: paths,
        query,
        getPath: (path) => path,
        limit: 3,
      });

      expect(matches.map((match) => match.item.startsWith("plans/"))).toEqual([
        true,
        true,
        true,
      ]);
    }
  });

  it("scores exact directory-prefix matches above unrelated slash fuzzy matches", () => {
    const exactPrefixMatch = fuzzyMatchPaths({
      items: ["plans/code-quality-follow-ups.md"],
      query: "plans/",
      getPath: (path) => path,
      limit: 1,
    })[0];
    const unrelatedSlashMatch = fuzzyMatchPaths({
      items: ["plans-local/local.pak"],
      query: "plans/",
      getPath: (path) => path,
      limit: 1,
    })[0];

    expect(exactPrefixMatch?.score).toBeGreaterThan(
      unrelatedSlashMatch?.score ?? 0,
    );
  });

  it("fuzzy matches the leaf inside an exact directory prefix", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "plans/code-quality-follow-ups.md",
        "plans/timeline-bundle-unification.md",
        "packages/generated/unification.ts",
      ],
      query: "plans/uni",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "plans/timeline-bundle-unification.md",
    ]);
  });

  it("does not treat slash-separated path segments as typo-corrected terms", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "packages/generated/unification.ts",
        "plans/timeline-bundle-unification.md",
        "docs/plans-unification.md",
      ],
      query: "plaxs/uni",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).not.toContain(
      "plans/timeline-bundle-unification.md",
    );
  });

  it("boosts basename matches for the final path segment", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/app/src/components/pickers/EnvironmentPicker.tsx",
        "apps/app/src/views/PromptBox.tsx",
        "apps/app/src/components/promptbox/PromptBox.tsx",
      ],
      query: "app/comp/pmtbx",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches[0].item).toBe(
      "apps/app/src/components/promptbox/PromptBox.tsx",
    );
  });

  it("ranks the shortest matching leaf for a structured prefix query", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/cli/src/commands/machine-enrollment.test.ts",
        "apps/cli/src/commands/machine-enrollment.ts",
        "apps/cli/src/commands/machine-environment.ts",
        "apps/cli/src/commands/machine.ts",
      ],
      query: "commands/machine",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "apps/cli/src/commands/machine.ts",
      "apps/cli/src/commands/machine-enrollment.ts",
      "apps/cli/src/commands/machine-environment.ts",
      "apps/cli/src/commands/machine-enrollment.test.ts",
    ]);
    expect(matches[0].score).toBeGreaterThan(matches[1].score);
  });

  it("prefers the shorter path when structured match scores tie", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/a/extra/file.ts", "src/a/file.ts"],
      query: "src/file",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "src/a/file.ts",
      "src/a/extra/file.ts",
    ]);
    expect(matches[0].score).toBe(matches[1].score);
  });

  it("merges exact-prefix and structured path matches", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/test/test/file.ts", "src/test/file.ts", "test/src/file.ts"],
      query: "test/file",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "test/src/file.ts",
      "src/test/file.ts",
      "src/test/test/file.ts",
    ]);
  });

  it("keeps distinct items that share a path", () => {
    const items = [
      { root: "/work/app", path: "README.md" },
      { root: "/work/docs", path: "README.md" },
      { root: "/work/api", path: "README.md" },
    ];
    for (const query of ["readme", "README.md"]) {
      expect(
        fuzzyMatchPaths({
          items,
          query,
          getPath: (item) => item.path,
          limit: 10,
        }).map((match) => match.item.root),
      ).toEqual(["/work/app", "/work/docs", "/work/api"]);
    }
  });

  it("includes directory-prefix positions when matching a leaf query", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/foo/util-helper.ts"],
      query: "src/util",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches[0].positions).toEqual([0, 1, 2, 3, 8, 9, 10, 11]);
  });

  it("does not return slash segment matches that require typo correction", () => {
    const matches = fuzzyMatchPaths({
      items: ["plans-foo-bar/file.ts"],
      query: "plnas/file",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches).toEqual([]);
  });

  it("returns no matches for slash-only queries", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/a.ts", "plans/a.md"],
      query: "///",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches).toEqual([]);
  });

  it("handles repeated slashes between path query segments", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/foo/util-helper.ts", "src/other/readme.md"],
      query: "src//util",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "src/foo/util-helper.ts",
    ]);
  });

  it("matches unicode path queries", () => {
    const matches = fuzzyMatchPaths({
      items: ["docs/café.md", "docs/cafe-notes.md"],
      query: "café",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches[0].item).toBe("docs/café.md");
  });

  it("keeps accented paths for unaccented queries", () => {
    const matches = fuzzyMatchPaths({
      items: ["docs/café.md", "docs/notes.md"],
      query: "cafe",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches.map((match) => match.item)).toEqual(["docs/café.md"]);
  });

  it.each([
    {
      path: "docs/заметка.md",
      queries: ["заметка", "Заметка", "заМетКа", "ЗАМЕТКА", "docs/Заметка"],
    },
    {
      path: "заметки/запись.md",
      queries: ["Заметки/", "Заметки/Запись", "Заме/Запи"],
    },
    {
      path: "docs/σημείωση.md",
      queries: ["σημείωση", "Σημείωση", "σηΜείωση"],
    },
  ])("ignores non-ASCII query casing for $path", ({ path, queries }) => {
    for (const query of queries) {
      const matches = fuzzyMatchPaths({
        items: [path],
        query,
        getPath: (item) => item,
        limit: 16,
      });

      expect(
        matches.map((match) => match.item),
        query,
      ).toEqual([path]);
    }
  });

  it("preserves ASCII smart-case for path queries", () => {
    const matches = fuzzyMatchPaths({
      items: ["docs/memo.md", "docs/Memo.md"],
      query: "Memo",
      getPath: (item) => item,
      limit: 16,
    });

    expect(matches.map((match) => match.item)).toEqual(["docs/Memo.md"]);
  });

  it("matches mixed-case paths for lowercase and uppercase queries", () => {
    const paths = [
      "apps/app/src/components/PromptBox.tsx",
      "apps/app/src/components/Button.tsx",
    ];

    for (const query of ["promptbox", "PromptBox", "components/Prompt"]) {
      expect(
        fuzzyMatchPaths({
          items: paths,
          query,
          getPath: (path) => path,
          limit: 10,
        })[0]?.item,
      ).toBe("apps/app/src/components/PromptBox.tsx");
    }
  });

  it("drops paths missing a query character without changing the ranking of the rest", () => {
    const candidates = [
      "src/components/prompt/PromptBox.tsx",
      "src/prompt.ts",
      "apps/app/src/components/promptbox/index.ts",
    ];
    const rankCandidates = (items: readonly string[]) =>
      fuzzyMatchPaths({
        items,
        query: "prompt",
        getPath: (path) => path,
        limit: 10,
      }).map((match) => [match.item, match.score, match.positions]);

    expect(
      rankCandidates([...candidates, "src/button.ts", "docs/readme.md"]),
    ).toEqual(rankCandidates(candidates));
  });

  it("rejects overlong queries before running path matching", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/a.ts"],
      query: "a".repeat(FUZZY_MATCH_QUERY_MAX_LENGTH + 1),
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches).toEqual([]);
  });
});

interface ThreadSearchFixture {
  id: string;
  title: string;
}

function getThreadSearchText(thread: ThreadSearchFixture): string {
  return thread.title;
}

function getThreadSearchAliases(
  thread: ThreadSearchFixture,
): readonly string[] {
  return [thread.id];
}

describe("fuzzyMatchText", () => {
  it("normalizes outer whitespace while preserving internal spacing", () => {
    const items = ["New thread", "New  thread", "Next thread"];

    expect(
      fuzzyMatchText({
        items,
        query: "  new  thread  ",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["New  thread"]);
    expect(
      fuzzyMatchText({
        items,
        query: "  ",
        getText: (item) => item,
        limit: 2,
      }).map((match) => match.item),
    ).toEqual(["New thread", "New  thread"]);
  });

  it("matches non-contiguous title queries", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_research", title: "Research notes" },
      { id: "thr_prompt", title: "Prompt mention improvements" },
      { id: "thr_release", title: "Release checklist" },
    ];

    const matches = fuzzyMatchText({
      items: threads,
      query: "pmi",
      getText: getThreadSearchText,
      getAliases: getThreadSearchAliases,
      limit: 3,
    });

    expect(matches.map((match) => match.item.id)).toEqual(["thr_prompt"]);
    expect(matches[0].positions.length).toBeGreaterThan(0);
  });

  it("matches case-insensitively regardless of query casing", () => {
    const items = ["atlas-web", "Beacon API"];

    expect(
      fuzzyMatchText({
        items,
        query: "AW",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["atlas-web"]);
    expect(
      fuzzyMatchText({
        items,
        query: "beacon api",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["Beacon API"]);
  });

  it("matches secondary text values such as ids", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_alpha", title: "Design review" },
      { id: "thr_beta", title: "Implementation plan" },
    ];

    expect(
      fuzzyMatchText({
        items: threads,
        query: "beta",
        getText: getThreadSearchText,
        getAliases: getThreadSearchAliases,
        limit: 3,
      }).map((match) => match.item.id),
    ).toEqual(["thr_beta"]);
  });

  it("ranks primary text matches ahead of stronger alias matches", () => {
    const models = [
      {
        id: "openrouter/nvidia/nemotron-3-ultra-550b-a55b",
        label: "NVIDIA: Nemotron 3 Ultra",
      },
      {
        id: "openai/gpt-5.5",
        label: "GPT-5.5",
      },
    ];

    expect(
      fuzzyMatchText({
        items: models,
        query: "55",
        getText: (model) => model.label,
        getAliases: (model) => [model.id],
        limit: models.length,
      }).map((match) => match.item.label),
    ).toEqual(["GPT-5.5", "NVIDIA: Nemotron 3 Ultra"]);
  });

  it("keeps deterministic ordering for equal text matches", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_b", title: "Shared title" },
      { id: "thr_a", title: "Shared title" },
    ];

    expect(
      fuzzyMatchText({
        items: threads,
        query: "shared",
        getText: getThreadSearchText,
        getAliases: getThreadSearchAliases,
        limit: 3,
      }).map((match) => match.item.id),
    ).toEqual(["thr_b", "thr_a"]);
  });

  it("returns no matches when the query is too long", () => {
    expect(
      fuzzyMatchText({
        items: ["Alpha"],
        query: "a".repeat(FUZZY_MATCH_QUERY_MAX_LENGTH + 1),
        getText: (item) => item,
        limit: 3,
      }),
    ).toEqual([]);
  });

  it("matches reference fzf scores and highlight positions for ASCII, Latin, and Unicode text", () => {
    const items = [
      "Timeline head state projection caching",
      "Fix timeline scroll position jump",
      "Time tracking export for weekly review",
      "Investigate thread list virtualization",
      "Café menu markdown preview encoding",
      "CAFÉ special notes",
      "docs/заметка timeline",
      "docs/σημείωση timeline",
      "PromptBox2026Handler",
      "a-b_c.d/e",
      "ti",
      "t",
    ];
    const queries = [
      "t",
      "ti",
      "time",
      "timeline",
      "cafe",
      "pbh",
      "заметка",
      "σημείωση",
    ];

    for (const query of queries) {
      const fzf = new Fzf<readonly string[]>(items, {
        casing: "case-insensitive",
        forward: true,
      });
      const referenceByItem = new Map<
        string,
        { score: number; positions: number[] }
      >(
        fzf.find(query).map((entry: FzfResultItem<string>) => [
          entry.item,
          {
            score: entry.score,
            positions: [...entry.positions].sort((a, b) => a - b),
          },
        ]),
      );

      const unlimited = fuzzyMatchText({
        items,
        query,
        getText: (item) => item,
        limit: items.length,
      });

      expect(unlimited.map((match) => match.item).sort()).toEqual(
        [...referenceByItem.keys()].sort(),
      );

      for (const match of unlimited) {
        const ref = referenceByItem.get(match.item)!;
        expect(match.positions, `${query} :: ${match.item}`).toEqual(
          ref.positions,
        );
        const lowerValue = match.item.toLowerCase();
        const lowerQuery = query.toLowerCase();
        const bonus =
          lowerValue === lowerQuery
            ? 20_000
            : lowerValue.startsWith(lowerQuery)
              ? 15_000
              : lowerValue.includes(lowerQuery)
                ? 10_000
                : 5_000;
        const expectedScore =
          ref.score +
          (lowerValue === lowerQuery ||
          lowerValue.startsWith(lowerQuery) ||
          lowerValue.includes(lowerQuery)
            ? bonus
            : 0) +
          1_000_000;
        if (
          lowerValue === lowerQuery ||
          lowerValue.startsWith(lowerQuery) ||
          lowerValue.includes(lowerQuery)
        ) {
          expect(match.score, `${query} :: ${match.item}`).toBe(expectedScore);
        }
      }

      for (const limit of [1, 3, 5]) {
        expect(
          fuzzyMatchText({
            items,
            query,
            getText: (item) => item,
            limit,
          }),
        ).toEqual(unlimited.slice(0, limit));
      }
    }
  });

  it("supports custom tiebreakers identically under bounded and unbounded limits", () => {
    const items = Array.from({ length: 120 }, (_, index) => ({
      id: `thr_${index}`,
      title:
        index % 3 === 0
          ? `Timeline entry ${index}`
          : index % 3 === 1
            ? `Fix timeline bug ${index}`
            : `Thread item ${index}`,
      updatedAt: (index * 37) % 120,
    }));
    const compareTies = (
      left: (typeof items)[number],
      right: (typeof items)[number],
    ) => right.updatedAt - left.updatedAt;

    for (const query of ["t", "ti", "time", "timeline"]) {
      const unlimited = fuzzyMatchText({
        items,
        query,
        getText: (item) => item.title,
        limit: items.length,
        compareTies,
      });
      const referenceSorted = fuzzyMatchText({
        items,
        query,
        getText: (item) => item.title,
        limit: items.length,
      }).sort(
        (left, right) =>
          right.score - left.score || compareTies(left.item, right.item),
      );
      expect(unlimited).toEqual(referenceSorted);
      for (const limit of [1, 10, 20, 50]) {
        expect(
          fuzzyMatchText({
            items,
            query,
            getText: (item) => item.title,
            limit,
            compareTies,
          }),
        ).toEqual(unlimited.slice(0, limit));
      }
    }
  });

  it("preserves slash-path highlight indices and smart-case segment ranking", () => {
    const paths = [
      "apps/app/src/components/Timeline.tsx",
      "apps/server/src/services/threads/timeline.ts",
      "apps/host-daemon/src/command-handlers/file-list.ts",
      "packages/fuzzy-match/src/index.ts",
      "apps/app/src/lib/command-palette/palette-thread-search.ts",
      "apps/s/t.ts",
    ];

    const ast = fuzzyMatchPaths({
      items: paths,
      query: "a/s/t",
      getPath: (p) => p,
      limit: 10,
    });
    expect(ast[0]?.item).toBe("apps/s/t.ts");
    expect(ast[0]?.positions).toEqual([0, 5, 7]);
    for (const match of ast) {
      for (let i = 1; i < match.positions.length; i += 1) {
        expect(match.positions[i]!).toBeGreaterThan(match.positions[i - 1]!);
      }
      for (const pos of match.positions) {
        expect(pos).toBeGreaterThanOrEqual(0);
        expect(pos).toBeLessThan(match.item.length);
      }
    }

    const exact = fuzzyMatchPaths({
      items: paths,
      query: "apps/s",
      getPath: (p) => p,
      limit: 10,
    });
    expect(exact[0]?.item).toBe("apps/server/src/services/threads/timeline.ts");
    expect(exact[0]?.positions).toEqual([0, 1, 2, 3, 4, 5]);
    const shortExact = exact.find((match) => match.item === "apps/s/t.ts");
    expect(shortExact?.positions).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
