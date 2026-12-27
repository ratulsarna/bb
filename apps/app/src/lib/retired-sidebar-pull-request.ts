import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PluginShellSummary } from "@bb/server-contract";
import {
  githubPrStatusRpcContract,
  type PullRequest,
} from "bb-plugin-bb--github-pr-status/contract";
import { GITHUB_PR_STATUS_PLUGIN_ID } from "bb-plugin-bb--github-pr-status/read-contract";
import { useRefetchOnShowAndFocus } from "bb-plugin-bb--github-pr-status/refetch-on-show";
import { pluginShellSummaryQueryOptions } from "@/hooks/queries/plugin-shell-summary-queries";
import { experimental_useRpcKeyedQuery as useRpcKeyedQuery } from "@/lib/plugin-sdk-hooks";
import { useSidebarThreadEntry } from "./sidebar-thread-entries";

export interface EnvironmentPullRequestState {
  isLoading: boolean;
  pullRequest: PullRequest | null;
}

function selectPrStatusEnabled(plugins: PluginShellSummary[]): boolean {
  return plugins.some(
    (plugin) => plugin.id === GITHUB_PR_STATUS_PLUGIN_ID && plugin.enabled,
  );
}

export function useRetiredSidebarEnvironmentPullRequest(
  environmentId: string | null | undefined,
  options: { enabled?: boolean } = {},
): EnvironmentPullRequestState {
  const requested = (options.enabled ?? true) && Boolean(environmentId);
  const plugin = useQuery({
    ...pluginShellSummaryQueryOptions(),
    enabled: requested,
    select: selectPrStatusEnabled,
  });
  const enabled = requested && plugin.data !== false;
  const query = useRpcKeyedQuery({
    pluginId: GITHUB_PR_STATUS_PLUGIN_ID,
    contract: githubPrStatusRpcContract,
    method: "pullRequests",
    keys: enabled && environmentId ? [environmentId] : [],
    enabled,
  });
  const row = environmentId ? query.data?.[environmentId] : undefined;
  useRefetchOnShowAndFocus({
    shown: enabled && environmentId ? environmentId : null,
    loaded: row !== undefined,
    refetch: query.refetch,
  });

  return {
    isLoading: enabled && query.error === null && row === undefined,
    pullRequest:
      enabled && row?.outcome === "available" ? row.pullRequest : null,
  };
}

interface RetiredSidebarThreadPullRequestState {
  isLoading: boolean;
  pullRequest: {
    number: number;
    title: string;
    url: string;
    state: PullRequest["state"];
    attention: PullRequest["attention"];
    experimental_autoMerge: boolean;
    experimental_inMergeQueue: boolean | null;
    experimental_checks: { state: PullRequest["checks"]["state"] };
    experimental_review: { state: PullRequest["review"]["state"] };
    experimental_mergeability: {
      state: PullRequest["mergeability"]["state"];
    };
  } | null;
}

export function useSidebarThreadPullRequest(
  threadId: string,
): RetiredSidebarThreadPullRequestState {
  const entry = useSidebarThreadEntry(threadId);
  const environmentId = entry?.environmentId ?? null;
  const { isLoading, pullRequest } =
    useRetiredSidebarEnvironmentPullRequest(environmentId);

  return useMemo<RetiredSidebarThreadPullRequestState>(
    () => ({
      isLoading,
      pullRequest:
        pullRequest === null
          ? null
          : {
              number: pullRequest.number,
              title: pullRequest.title,
              url: pullRequest.url,
              state: pullRequest.state,
              attention: pullRequest.attention,
              experimental_autoMerge: pullRequest.autoMerge,
              experimental_inMergeQueue: pullRequest.inMergeQueue,
              experimental_checks: { state: pullRequest.checks.state },
              experimental_review: { state: pullRequest.review.state },
              experimental_mergeability: {
                state: pullRequest.mergeability.state,
              },
            },
    }),
    [isLoading, pullRequest],
  );
}
