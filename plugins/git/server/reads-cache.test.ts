import { describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createGitReads } from "./reads.js";

describe("createGitReads byte-bounded read memo", () => {
  it("evicts older cached file reads when total patch bytes exceed the read cache budget", async () => {
    const patchBody = "x".repeat(6 * 1024 * 1024);
    const hostCall = vi.fn(
      async (_method: string, input: { path: string }) => ({
        outcome: "available" as const,
        fingerprint: `fp-${input.path}`,
        value: {
          files: [
            {
              additions: 100,
              binary: false,
              deletions: 0,
              path: "large.txt",
              previousPath: null,
              revision: "rev-1",
              status: "modified" as const,
            },
          ],
          initialPatches: [{ path: "large.txt", patch: patchBody }],
          mergeBaseRef: "main",
          reusedPatchPaths: [],
          shortstat: "1 file changed",
          truncated: false,
        },
      }),
    );

    const bb = {
      hosts: {
        experimental_client: () => ({ call: hostCall }),
      },
      sdk: {
        environments: {
          get: async ({ environmentId }: { environmentId: string }) => ({
            hostId: "host-1",
            id: environmentId,
            isGitRepo: true,
            path: `/repos/${environmentId}`,
            status: "ready",
          }),
          experimental_repos: async ({
            environmentId,
          }: {
            environmentId: string;
          }) => ({
            repos: [
              {
                label: "",
                rootPath: `/repos/${environmentId}`,
                source: "main" as const,
              },
            ],
          }),
        },
      },
    } as unknown as BbPluginApi;

    const reads = createGitReads(bb, () => "cached");
    const target = { type: "uncommitted" as const };

    await reads.files("env-0", target, false, "shared");
    await reads.files("env-0", target, false, "shared");
    expect(hostCall).toHaveBeenCalledTimes(1);

    for (let i = 1; i <= 7; i += 1) {
      await reads.files(`env-${i}`, target, false, "shared");
    }
    expect(hostCall).toHaveBeenCalledTimes(8);

    await reads.files("env-0", target, false, "shared");
    expect(hostCall).toHaveBeenCalledTimes(9);
  });
});
