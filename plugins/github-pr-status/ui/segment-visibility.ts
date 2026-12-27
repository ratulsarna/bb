import { useMemo } from "react";
import {
  experimental_useRpcKeyedQuery,
  experimental_useThread,
  useSettings,
  type ExperimentalThreadContextSegmentInput,
} from "@get-bb/plugin-sdk/app";
import {
  pullRequestsReadContract,
  SHOW_PULL_REQUEST_SETTING,
} from "../read-contract";

const NO_ENVIRONMENTS: readonly string[] = [];

export function usePullRequestSegmentVisible(
  input: ExperimentalThreadContextSegmentInput,
): boolean {
  const enabled = useSettings().values?.[SHOW_PULL_REQUEST_SETTING] === true;
  const ownId = enabled ? (input.environment?.id ?? null) : null;
  const workEnvironmentIds =
    experimental_useThread(
      enabled && input.environment === null ? input.threadId : "",
    ).thread?.workEnvironmentIds ?? NO_ENVIRONMENTS;
  const keys = useMemo(() => {
    if (!enabled) return [];
    if (input.environment === null) return [...workEnvironmentIds];
    return ownId === null ? [] : [ownId];
  }, [enabled, input.environment, ownId, workEnvironmentIds]);
  const query = experimental_useRpcKeyedQuery({
    contract: pullRequestsReadContract,
    method: "pullRequests",
    keys,
    enabled: keys.length > 0,
  });
  if (!enabled || keys.length === 0) return false;
  return keys.some((id) => query.data?.[id]?.outcome === "available");
}
