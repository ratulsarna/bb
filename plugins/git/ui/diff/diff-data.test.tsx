// @vitest-environment jsdom

import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";
import { gitRpcContract } from "../../rpc-contract.js";
import {
  gitPatchKey,
  type DiffFileEntry,
  type GitFilesResult,
  type WorkspaceDiffTarget,
} from "../../contract.js";
import { useDiffFiles, useDiffPatchStates } from "./diff-data.js";
import { makeDiffFileEntry } from "./diff-file-fixtures.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

let target: WorkspaceDiffTarget = { type: "uncommitted" };
const listeners = new Set<() => void>();

function selectTarget(next: WorkspaceDiffTarget) {
  target = next;
  for (const listener of listeners) listener();
}

function Files() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => target,
  );
  const files = useDiffFiles({
    environmentId: "env_1",
    target: current,
    ignoreWhitespace: false,
    enabled: true,
  });
  const result = files.shown?.result;
  return (
    <output aria-label="files" data-loading={files.isLoading}>
      {files.shown?.target.type}:
      {result?.outcome === "available"
        ? result.files.map((file) => file.path).join(",")
        : ""}
    </output>
  );
}

function filesFor(path: string): GitFilesResult {
  return {
    outcome: "available",
    files: [makeDiffFileEntry({ path, revision: "r1" })],
    truncated: false,
    shortstat: "",
    mergeBaseRef: null,
    initialPatches: [],
    repos: [],
  };
}

it("keeps the previous file list and its target while another target loads", async () => {
  const pending: ((value: GitFilesResult) => void)[] = [];
  const rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
    files: ({ target: requested }) =>
      requested.type === "uncommitted"
        ? filesFor("uncommitted.ts")
        : new Promise<GitFilesResult>((resolve) => {
            pending.push(resolve);
          }),
  };
  renderSlot(
    { component: Files },
    {},
    {
      rpc: rpc as PluginRpcTestHandlers<typeof gitRpcContract>,
      experimental_rpcContract: gitRpcContract,
      pluginId: "bb--git",
    },
  );
  const output = () => screen.getByRole("status", { name: "files" });
  await waitFor(() =>
    expect(output().textContent).toBe("uncommitted:uncommitted.ts"),
  );

  act(() => selectTarget({ type: "all", mergeBaseBranch: "main" }));
  expect(output().textContent).toBe("uncommitted:uncommitted.ts");
  expect(output().getAttribute("data-loading")).toBe("false");

  await waitFor(() => expect(pending.length).toBeGreaterThan(0));
  act(() => {
    for (const resolve of pending) resolve(filesFor("all.ts"));
  });
  await waitFor(() => expect(output().textContent).toBe("all:all.ts"));
});

it("fires the first non-empty patch batch immediately and debounces rapid scroll transitions", async () => {
  vi.useFakeTimers();
  const files: DiffFileEntry[] = [
    makeDiffFileEntry({ path: "a.ts", revision: "r1" }),
    makeDiffFileEntry({ path: "b.ts", revision: "r1" }),
    makeDiffFileEntry({ path: "c.ts", revision: "r1" }),
  ];
  let requestedPaths: string[] = [];
  const pathListeners = new Set<() => void>();
  const setPaths = (next: string[]) => {
    requestedPaths = next;
    for (const listener of pathListeners) listener();
  };
  const keyOf = (path: string) =>
    gitPatchKey({
      environmentId: "env_1",
      target: { type: "uncommitted" },
      ignoreWhitespace: false,
      path,
      revision: "r1",
    });

  function PatchProbe() {
    const paths = useSyncExternalStore(
      (listener) => {
        pathListeners.add(listener);
        return () => pathListeners.delete(listener);
      },
      () => requestedPaths,
    );
    const { getPatchState } = useDiffPatchStates({
      environmentId: "env_1",
      target: { type: "uncommitted" },
      ignoreWhitespace: false,
      files,
      initialPatches: [],
      requestedPaths: paths,
      enabled: true,
    });
    return (
      <output aria-label="patch-states">
        {files
          .map((file) => `${file.path}:${getPatchState(file.path).status}`)
          .join(",")}
      </output>
    );
  }

  const patchRequests: string[][] = [];
  const rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
    patches: ({ keys }) => {
      patchRequests.push([...keys]);
      return Object.fromEntries(
        keys.map((key) => {
          const path = JSON.parse(key)[3] as string;
          return [
            key,
            {
              outcome: "available" as const,
              patch: { path, patch: `patch:${path}`, truncated: false },
            },
          ];
        }),
      );
    },
  };

  renderSlot(
    { component: PatchProbe },
    {},
    {
      rpc: rpc as PluginRpcTestHandlers<typeof gitRpcContract>,
      experimental_rpcContract: gitRpcContract,
      pluginId: "bb--git",
    },
  );
  expect(patchRequests).toEqual([]);

  await act(async () => {
    setPaths(["a.ts"]);
    await Promise.resolve();
  });
  expect(patchRequests).toEqual([[keyOf("a.ts")]]);

  await act(async () => {
    setPaths(["b.ts"]);
    await vi.advanceTimersByTimeAsync(40);
  });
  expect(patchRequests).toEqual([[keyOf("a.ts")]]);

  await act(async () => {
    setPaths(["c.ts"]);
    await vi.advanceTimersByTimeAsync(40);
  });
  expect(patchRequests).toEqual([[keyOf("a.ts")]]);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(40);
    await Promise.resolve();
  });
  expect(patchRequests).toEqual([[keyOf("a.ts")], [keyOf("c.ts")]]);
});
