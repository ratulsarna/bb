// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import {
  useSidebarThreadTitleMentionResources,
  type ThreadTitleMentionNavigationSource,
} from "./ThreadTitleMentions";

afterEach(() => {
  cleanup();
});

describe("useSidebarThreadTitleMentionResources", () => {
  it("does not rebuild resources on parent re-renders when navigation identity is unchanged", () => {
    let projectReads = 0;
    const rawProjects = [
      {
        id: "proj_1",
        name: "App",
        threads: [
          makeThreadListEntry({
            id: "thr_1",
            projectId: "proj_1",
            title: "Initial title",
          }),
        ],
      },
    ];
    const navigation: ThreadTitleMentionNavigationSource = {
      sections: [{ id: "sec_1", name: "Main" }],
      get projects() {
        projectReads += 1;
        return rawProjects;
      },
      personalProject: { id: "personal", name: "Personal", threads: [] },
    };

    const { result, rerender } = renderHook(
      ({ source }: { source: ThreadTitleMentionNavigationSource }) =>
        useSidebarThreadTitleMentionResources(source),
      { initialProps: { source: navigation } },
    );

    const firstResources = result.current;
    const readsAfterMount = projectReads;
    expect(readsAfterMount).toBeGreaterThan(0);

    for (let index = 0; index < 10; index += 1) {
      act(() => {
        rerender({ source: navigation });
      });
      expect(result.current).toBe(firstResources);
    }
    expect(projectReads).toBe(readsAfterMount);

    const nextNavigation: ThreadTitleMentionNavigationSource = {
      sections: [{ id: "sec_1", name: "Main" }],
      projects: [
        {
          id: "proj_1",
          name: "App",
          threads: [
            makeThreadListEntry({
              id: "thr_1",
              projectId: "proj_1",
              title: "Updated title",
            }),
          ],
        },
      ],
      personalProject: { id: "personal", name: "Personal", threads: [] },
    };

    act(() => {
      rerender({ source: nextNavigation });
    });
    expect(result.current).not.toBe(firstResources);
    expect(result.current.threadById.get("thr_1")?.title).toBe("Updated title");
  });
});
