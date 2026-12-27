import { describe, expect, it } from "vitest";
import * as clientHelpers from "../src/client-helpers.js";
import * as rootContract from "../src/index.js";
import { workspaceOpenTargetIdSchema } from "../src/local.js";
import { serverHealthResponseSchema } from "../src/server-move.js";

describe("@bb/host-daemon-contract/client-helpers", () => {
  it("exports identical helper references as root barrel", () => {
    const rootRecord = rootContract as Record<string, unknown>;
    for (const [key, value] of Object.entries(clientHelpers)) {
      expect(rootRecord[key]).toBe(value);
    }
  });

  it("matches serverHealthResponseSchema for valid and invalid inputs", () => {
    const samples: unknown[] = [
      { ok: true },
      { ok: true, serverMove: { moveId: "mv_1", state: "pending" } },
      { ok: true, serverMove: { moveId: "mv_1", state: "activating" } },
      { ok: true, serverMove: { moveId: "mv_1", state: "ready" } },
      { ok: true, extra: 1 },
      { ok: false },
      { ok: true, serverMove: null },
      { ok: true, serverMove: { moveId: "", state: "ready" } },
      { ok: true, serverMove: { moveId: "mv_1", state: "unknown" } },
      null,
      "ok",
      [],
    ];
    for (const sample of samples) {
      const zodResult = serverHealthResponseSchema.safeParse(sample);
      const plainResult = clientHelpers.parseServerHealth(sample);
      if (zodResult.success) {
        expect(plainResult).toEqual(zodResult.data);
      } else {
        expect(plainResult).toBeNull();
      }
    }
  });

  it("matches workspaceOpenTargetIdSchema", () => {
    const samples = [
      "",
      "   ",
      "vscode",
      "  vscode  ",
      "a".repeat(200),
      "a".repeat(201),
      `  ${"a".repeat(200)}  `,
    ];
    for (const sample of samples) {
      expect(clientHelpers.isWorkspaceOpenTargetId(sample)).toBe(
        workspaceOpenTargetIdSchema.safeParse(sample).success,
      );
    }
  });
});
