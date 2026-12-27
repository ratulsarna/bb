// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";
import type { RequestDiffFileContents } from "@bb/shared-ui/git-diff/card-body";
import type { WorkspaceDiffTarget } from "../../contract.js";
import { gitRpcContract } from "../../rpc-contract.js";
import { useDiffFileContentsRequester } from "./useDiffFileContentsRequester.js";

function Harness({
  environmentId,
  target,
  mergeBaseRef,
  onRequester,
}: {
  environmentId: string;
  target: WorkspaceDiffTarget | undefined;
  mergeBaseRef: string | null;
  onRequester: (requester: RequestDiffFileContents | undefined) => void;
}) {
  const requester = useDiffFileContentsRequester({
    environmentId,
    target,
    mergeBaseRef,
  });
  onRequester(requester);
  return null;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useDiffFileContentsRequester", () => {
  it("keeps a stable requester reference across structurally equal target objects", () => {
    const requesters: (RequestDiffFileContents | undefined)[] = [];
    const rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
      fileSide: vi.fn(),
    };
    function Wrapper() {
      const [renderCount, setRenderCount] = useState(0);
      return (
        <>
          <button
            type="button"
            onClick={() => setRenderCount((count) => count + 1)}
          >
            {`rerender-${renderCount}`}
          </button>
          <Harness
            environmentId="env_stable"
            target={{ type: "uncommitted" }}
            mergeBaseRef="main"
            onRequester={(requester) => requesters.push(requester)}
          />
        </>
      );
    }
    renderSlot(
      { component: Wrapper },
      {},
      {
        rpc: rpc as PluginRpcTestHandlers<typeof gitRpcContract>,
        experimental_rpcContract: gitRpcContract,
        pluginId: "bb--git",
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "rerender-0" }));

    expect(requesters.length).toBeGreaterThanOrEqual(2);
    expect(requesters[0]).toBeTypeOf("function");
    expect(requesters.at(-1)).toBe(requesters[0]);
  });

  it("deduplicates concurrent fileSide RPCs for the same path and side", async () => {
    let latestRequester: RequestDiffFileContents | undefined;
    const fileSide = vi.fn(async () => ({
      outcome: "available" as const,
      file: {
        path: "src/app.ts",
        content: "const x = 1;\n",
        contentEncoding: "utf8" as const,
        sizeBytes: 13,
      },
    }));
    const rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
      fileSide,
    };
    renderSlot(
      {
        component: () => (
          <Harness
            environmentId="env_dedup"
            target={{ type: "uncommitted" }}
            mergeBaseRef={null}
            onRequester={(requester) => {
              latestRequester = requester;
            }}
          />
        ),
      },
      {},
      {
        rpc: rpc as PluginRpcTestHandlers<typeof gitRpcContract>,
        experimental_rpcContract: gitRpcContract,
        pluginId: "bb--git",
      },
    );

    expect(latestRequester).toBeTypeOf("function");
    if (latestRequester === undefined) return;

    const [first, second] = await Promise.all([
      latestRequester("src/app.ts", "old"),
      latestRequester("src/app.ts", "old"),
    ]);

    expect(fileSide).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      kind: "text",
      file: { name: "src/app.ts", contents: "const x = 1;\n" },
    });
    expect(second).toEqual(first);
  });
});
