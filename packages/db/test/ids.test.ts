import {
  GENERATED_ID_ALPHABET,
  GENERATED_ID_SUFFIX_LENGTH,
  encodeClientTurnRequestIdNumber,
  parseStoredThreadEvent,
  threadScope,
  turnScope,
  type ProviderRateLimitState,
} from "@bb/domain";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendStoredThreadEvent,
  deleteThreadEventSuffixInTransaction,
  listStoredEventRows,
  listStoredTimelineWindowEventRows,
} from "../src/data/events.js";
import { upsertHost } from "../src/data/hosts.js";
import { createProject } from "../src/data/projects.js";
import {
  migrateNextCompletedEventItemOutput,
  migrateNextLegacyImageGenerationOutput,
} from "../src/data/sweeps.js";
import { advanceThreadPruning } from "../src/data/thread-pruning.js";
import { markThreadPruningPolicyWork } from "../src/data/thread-pruning-work.js";
import { createThread } from "../src/data/threads.js";
import { getOwnerUserId } from "../src/data/users.js";
import {
  createEventId,
  createHostId,
  createMonotonicEventIdGenerator,
  createProjectId,
  createThreadId,
} from "../src/ids.js";
import { noopNotifier } from "../src/notifier.js";
import { COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS } from "../src/retained-event-output.js";
import { events } from "../src/schema.js";
import { createMigratedConnection } from "../src/testing.js";

const EVENT_ID_PATTERN = /^evt_[0-9a-z]{16}$/;
const PRETTY_ID_SUFFIX_PATTERN = `[${GENERATED_ID_ALPHABET}]{${GENERATED_ID_SUFFIX_LENGTH}}`;

function setupThread() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "ids-test-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "ids-test-project",
    source: {
      hostId: host.id,
      path: "/tmp/ids-test-project",
      type: "local_path",
    },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    status: "idle",
    projectId: project.id,
    providerId: "codex",
  });
  return { db, thread };
}

describe("createEventId", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("produces 20-char lowercase alphanumeric evt_ IDs without altering other ID formats", () => {
    for (let index = 0; index < 1_000; index += 1) {
      const id = createEventId();
      expect(id).toHaveLength(20);
      expect(id).toMatch(EVENT_ID_PATTERN);
    }

    expect(createHostId()).toMatch(
      new RegExp(`^host_${PRETTY_ID_SUFFIX_PATTERN}$`),
    );
    expect(createProjectId()).toMatch(
      new RegExp(`^proj_${PRETTY_ID_SUFFIX_PATTERN}$`),
    );
    expect(createThreadId()).toMatch(
      new RegExp(`^thr_${PRETTY_ID_SUFFIX_PATTERN}$`),
    );
  });

  it("stays strictly lexicographically monotonic across a 20,000-ID single-millisecond burst", () => {
    const fixedMs = 1_798_334_311_000;
    const nextId = createMonotonicEventIdGenerator({ now: () => fixedMs });
    const count = 20_000;
    const ids = new Array<string>(count);

    for (let index = 0; index < count; index += 1) {
      ids[index] = nextId();
    }

    const unique = new Set(ids);
    expect(unique.size).toBe(count);

    for (let index = 0; index < count; index += 1) {
      expect(ids[index]).toMatch(EVENT_ID_PATTERN);
      if (index > 0) {
        expect(ids[index]! > ids[index - 1]!).toBe(true);
      }
    }
  });

  it("advances timestamp prefix cleanly across millisecond ticks and resets the intra-ms counter", () => {
    let currentMs = 1_798_334_311_000;
    const nextId = createMonotonicEventIdGenerator({ now: () => currentMs });

    const first = nextId();
    const second = nextId();
    currentMs += 1;
    const nextTick = nextId();
    currentMs += 60_000;
    const laterTick = nextId();

    expect(first.slice(4, 13)).toBe(second.slice(4, 13));
    expect(first.slice(13, 15)).toBe("00");
    expect(second.slice(13, 15)).toBe("01");
    expect(nextTick.slice(4, 13) > first.slice(4, 13)).toBe(true);
    expect(nextTick.slice(13, 15)).toBe("00");
    expect(laterTick.slice(4, 13) > nextTick.slice(4, 13)).toBe(true);
    expect(laterTick.slice(13, 15)).toBe("00");
    expect(first < second && second < nextTick && nextTick < laterTick).toBe(
      true,
    );
  });

  it("never regresses or collides across small, large, and burst clock rollbacks", () => {
    let currentMs = 1_798_334_311_000;
    const nextId = createMonotonicEventIdGenerator({ now: () => currentMs });
    const generated: string[] = [];

    for (let index = 0; index < 10; index += 1) {
      generated.push(nextId());
    }

    currentMs -= 1;
    for (let index = 0; index < 10; index += 1) {
      generated.push(nextId());
    }

    currentMs -= 3_600_000;
    for (let index = 0; index < 3_000; index += 1) {
      generated.push(nextId());
    }

    currentMs = 1_798_334_311_001;
    for (let index = 0; index < 10; index += 1) {
      generated.push(nextId());
    }

    currentMs = 1_798_334_315_000;
    const recovered = nextId();
    generated.push(recovered);

    expect(new Set(generated).size).toBe(generated.length);
    for (let index = 0; index < generated.length; index += 1) {
      expect(generated[index]).toMatch(EVENT_ID_PATTERN);
      if (index > 0) {
        expect(generated[index]! > generated[index - 1]!).toBe(true);
      }
    }
    expect(recovered.slice(13, 15)).toBe("00");
  });

  it("handles boundary timestamps and skips rejected random values without bias", () => {
    const epochGen = createMonotonicEventIdGenerator({ now: () => 0 });
    const epochFirst = epochGen();
    const epochSecond = epochGen();
    expect(epochFirst).toMatch(/^evt_00000000000[0-9a-z]{5}$/);
    expect(epochSecond).toMatch(/^evt_00000000001[0-9a-z]{5}$/);

    const negativeClockGen = createMonotonicEventIdGenerator({
      now: () => -5_000,
    });
    expect(negativeClockGen()).toMatch(/^evt_00000000000[0-9a-z]{5}$/);

    const futureGen = createMonotonicEventIdGenerator({
      now: () => 3_000_000_000_000,
    });
    expect(futureGen()).toMatch(EVENT_ID_PATTERN);

    const maxTimestamp = 36 ** 9 - 1;
    const maxGen = createMonotonicEventIdGenerator({
      now: () => maxTimestamp,
    });
    for (let index = 0; index < 36 ** 2; index += 1) {
      expect(maxGen()).toMatch(EVENT_ID_PATTERN);
    }
    expect(() => maxGen()).toThrow("timestamp range exhausted");

    const customBytes = new Uint8Array(8);
    const view = new DataView(customBytes.buffer);
    view.setUint32(0, 0xffff_ffff, false);
    view.setUint32(4, 36 ** 5 + 42, false);
    const rejectionGen = createMonotonicEventIdGenerator({
      now: () => 1_000,
      getRandomBytes: () => customBytes,
    });
    expect(rejectionGen().slice(15)).toBe("00016");
  });

  it("keeps the module-level createEventId monotonic across bursts and clock rollbacks", () => {
    let nowMs = Date.now() + 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    const ids: string[] = [];
    for (let index = 0; index < 2_000; index += 1) {
      ids.push(createEventId());
    }
    nowMs -= 60_000;
    for (let index = 0; index < 2_000; index += 1) {
      ids.push(createEventId());
    }
    nowMs += 120_000;
    ids.push(createEventId());

    expect(new Set(ids).size).toBe(ids.length);
    for (let index = 1; index < ids.length; index += 1) {
      expect(ids[index]! > ids[index - 1]!).toBe(true);
    }
  });

  it("avoids collisions across high-volume bursts and simulated concurrent writers or restarts", () => {
    const fixedMs = 1_798_334_311_000;

    const singleWriter = createMonotonicEventIdGenerator({
      now: () => fixedMs,
    });
    const burst = new Set<string>();
    let previous = "";
    for (let index = 0; index < 50_000; index += 1) {
      const id = singleWriter();
      if (index > 0) {
        expect(id > previous).toBe(true);
      }
      previous = id;
      burst.add(id);
    }
    expect(burst.size).toBe(50_000);

    const concurrentWriters = Array.from({ length: 8 }, () =>
      createMonotonicEventIdGenerator({ now: () => fixedMs }),
    );
    const concurrentIds: string[] = [];
    const firstSlotSuffixes = new Set<string>();
    for (const writer of concurrentWriters) {
      const firstId = writer();
      concurrentIds.push(firstId);
      firstSlotSuffixes.add(firstId.slice(15));
      for (let index = 1; index < 1_000; index += 1) {
        concurrentIds.push(writer());
      }
    }
    expect(new Set(concurrentIds).size).toBe(8_000);
    expect(firstSlotSuffixes.size).toBe(8);

    const restartIds: string[] = [];
    for (let restart = 0; restart < 20; restart += 1) {
      const restartedProcess = createMonotonicEventIdGenerator({
        now: () => fixedMs,
      });
      for (let index = 0; index < 50; index += 1) {
        restartIds.push(restartedProcess());
      }
    }
    expect(new Set(restartIds).size).toBe(1_000);
  });

  it("interoperates with historical random evt_ rows for sequence ordering, replay, cursor pagination, and pruning", () => {
    const { db, thread } = setupThread();
    try {
      const baseTime = 1_798_334_311_000;
      const largeOutput = "x".repeat(
        COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS + 512,
      );
      const rateLimits: ProviderRateLimitState = {
        providerId: "codex",
        status: "allowed",
        kind: "subscription-window",
        windows: [],
        reachedReason: null,
        overageStatus: null,
        overageReason: null,
      };

      db.insert(events)
        .values([
          {
            id: "evt_zzzzzzzzzz",
            threadId: thread.id,
            scopeKind: threadScope().kind,
            turnId: null,
            sequence: 1,
            type: "client/turn/requested",
            data: JSON.stringify({
              direction: "outbound",
              requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
              source: "tell",
              initiator: "user",
              senderThreadId: null,
              input: [{ type: "text", text: "legacy prompt", mentions: [] }],
              target: { kind: "new-turn" },
              request: { method: "turn/start", params: {} },
              execution: {
                model: "gpt-5",
                serviceTier: "default",
                reasoningLevel: "medium",
                permissionMode: "full",
                source: "client/turn/requested",
              },
            }),
            createdAt: baseTime,
          },
          {
            id: "evt_23456789ab",
            threadId: thread.id,
            scopeKind: turnScope("turn-legacy").kind,
            turnId: "turn-legacy",
            providerThreadId: "prov-thread-1",
            sequence: 2,
            type: "turn/started",
            data: JSON.stringify({ providerThreadId: "prov-thread-1" }),
            createdAt: baseTime,
          },
          {
            id: "evt_k9m4p7q2r8",
            threadId: thread.id,
            scopeKind: turnScope("turn-legacy").kind,
            turnId: "turn-legacy",
            providerThreadId: "prov-thread-1",
            sequence: 3,
            type: "item/completed",
            itemId: "cmd-legacy",
            itemKind: "commandExecution",
            data: JSON.stringify({
              providerThreadId: "prov-thread-1",
              item: {
                id: "cmd-legacy",
                type: "commandExecution",
                command: "echo legacy",
                cwd: "/tmp/ids-test-project",
                status: "completed",
                approvalStatus: null,
                aggregatedOutput: largeOutput,
              },
            }),
            createdAt: baseTime,
          },
          {
            id: "evt_wxy9876543",
            threadId: thread.id,
            scopeKind: threadScope().kind,
            turnId: null,
            providerThreadId: "prov-thread-1",
            sequence: 4,
            type: "provider/rateLimits/updated",
            data: JSON.stringify({
              providerThreadId: "prov-thread-1",
              rateLimits,
            }),
            createdAt: baseTime,
          },
          {
            id: "evt_legacy_img_1",
            threadId: thread.id,
            scopeKind: turnScope("turn-legacy").kind,
            turnId: "turn-legacy",
            providerThreadId: "prov-thread-1",
            sequence: 5,
            type: "provider/unhandled",
            data: JSON.stringify({
              providerThreadId: "prov-thread-1",
              providerId: "codex",
              rawType: "item/completed",
              rawEvent: {
                jsonrpc: "2.0",
                method: "item/completed",
                params: {
                  item: {
                    failure: null,
                    id: "img-legacy",
                    result: largeOutput,
                    revisedPrompt: "Draw a test image",
                    savedPath: "/tmp/generated.png",
                    status: "completed",
                    transparentBackground: false,
                    type: "imageGeneration",
                  },
                  threadId: "prov-thread-1",
                  turnId: "turn-legacy",
                },
              },
            }),
            createdAt: baseTime,
          },
          {
            id: "evt_3456789abc",
            threadId: thread.id,
            scopeKind: turnScope("turn-legacy").kind,
            turnId: "turn-legacy",
            providerThreadId: "prov-thread-1",
            sequence: 6,
            type: "turn/completed",
            data: JSON.stringify({
              providerThreadId: "prov-thread-1",
              status: "completed",
            }),
            createdAt: baseTime,
          },
        ])
        .run();

      vi.spyOn(Date, "now").mockReturnValue(baseTime);

      const seq7 = appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: threadScope(),
        type: "client/turn/requested",
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 2 }),
          source: "tell",
          initiator: "user",
          senderThreadId: null,
          input: [{ type: "text", text: "monotonic prompt", mentions: [] }],
          target: { kind: "new-turn" },
          request: { method: "turn/start", params: {} },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
        },
      });
      const seq8 = appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: turnScope("turn-monotonic"),
        providerThreadId: "prov-thread-1",
        type: "turn/started",
        data: { providerThreadId: "prov-thread-1" },
      });
      const seq9 = appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: threadScope(),
        providerThreadId: "prov-thread-1",
        type: "provider/rateLimits/updated",
        data: { providerThreadId: "prov-thread-1", rateLimits },
      });
      const seq10 = appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: turnScope("turn-monotonic"),
        providerThreadId: "prov-thread-1",
        type: "item/completed",
        data: {
          providerThreadId: "prov-thread-1",
          item: {
            id: "cmd-monotonic",
            type: "commandExecution",
            command: "echo monotonic",
            cwd: "/tmp/ids-test-project",
            status: "completed",
            approvalStatus: null,
            aggregatedOutput: largeOutput,
          },
        },
      });
      const seq11 = appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: threadScope(),
        providerThreadId: "prov-thread-1",
        type: "provider/rateLimits/updated",
        data: { providerThreadId: "prov-thread-1", rateLimits },
      });
      const seq12 = appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: turnScope("turn-monotonic"),
        providerThreadId: "prov-thread-1",
        type: "turn/completed",
        data: { providerThreadId: "prov-thread-1", status: "completed" },
      });

      expect([seq7, seq8, seq9, seq10, seq11, seq12]).toEqual([
        7, 8, 9, 10, 11, 12,
      ]);

      const allAsc = listStoredEventRows(db, { threadId: thread.id });
      expect(allAsc.map((row) => row.sequence)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
      ]);

      const newRows = allAsc.filter((row) => row.sequence >= 7);
      expect(newRows).toHaveLength(6);
      for (let index = 0; index < newRows.length; index += 1) {
        expect(newRows[index]!.id).toMatch(EVENT_ID_PATTERN);
        if (index > 0) {
          expect(newRows[index]!.id > newRows[index - 1]!.id).toBe(true);
        }
      }

      const allDesc = listStoredEventRows(db, {
        threadId: thread.id,
        order: "desc",
        limit: 5,
      });
      expect(allDesc.map((row) => row.sequence)).toEqual([12, 11, 10, 9, 8]);

      const pageAfter = listStoredEventRows(db, {
        threadId: thread.id,
        afterSequence: 5,
        beforeSequence: 10,
      });
      expect(pageAfter.map((row) => row.sequence)).toEqual([6, 7, 8, 9]);

      const timelineRows = listStoredTimelineWindowEventRows(db, {
        threadId: thread.id,
        sequenceStart: 1,
        maxInlineOutputChars: 100_000,
      });
      expect(timelineRows.map((row) => row.sequence)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
      ]);
      for (const row of timelineRows) {
        const scope =
          row.scopeKind === "turn" && row.turnId !== null
            ? turnScope(row.turnId)
            : threadScope();
        const parsed = parseStoredThreadEvent({
          ...row,
          scope,
          data: JSON.parse(row.data),
        });
        expect(parsed).not.toBeNull();
        expect(parsed!.type).toBe(row.type);
      }

      const monotonicCommandRow = allAsc.find((row) => row.sequence === 10)!;
      db.update(events)
        .set({
          data: JSON.stringify({
            providerThreadId: "prov-thread-1",
            item: {
              id: "cmd-monotonic",
              type: "commandExecution",
              command: "echo monotonic",
              cwd: "/tmp/ids-test-project",
              status: "completed",
              approvalStatus: null,
              aggregatedOutput: largeOutput,
            },
          }),
        })
        .where(eq(events.id, monotonicCommandRow.id))
        .run();

      const migratedCommandIds: string[] = [];
      for (let step = 0; step < 10; step += 1) {
        const result = migrateNextCompletedEventItemOutput(db, {
          itemKind: "commandExecution",
          limit: 1,
          migratedAt: baseTime + 1_000,
          outputPath: "aggregatedOutput",
        });
        if (result.action === "migrated" && result.eventId !== null) {
          migratedCommandIds.push(result.eventId);
        }
        if (result.action === "idle" || result.action === "complete") {
          break;
        }
      }
      expect(migratedCommandIds.sort()).toEqual(
        ["evt_k9m4p7q2r8", monotonicCommandRow.id].sort(),
      );

      const migratedLegacyImageIds: string[] = [];
      for (let step = 0; step < 20; step += 1) {
        const result = migrateNextLegacyImageGenerationOutput(db, {
          limit: 2,
          migratedAt: baseTime + 1_000,
        });
        if (result.action === "migrated" && result.eventId !== null) {
          migratedLegacyImageIds.push(result.eventId);
        }
        if (result.action === "idle" || result.action === "complete") {
          break;
        }
      }
      expect(migratedLegacyImageIds).toEqual(["evt_legacy_img_1"]);

      markThreadPruningPolicyWork(db, [thread.id], "rate-limits");
      vi.spyOn(performance, "now").mockReturnValue(0);
      let removedTotal = 0;
      for (let step = 0; step < 20; step += 1) {
        const result = advanceThreadPruning(db, "rate-limits");
        removedTotal += result.removed;
        if (result.action === "cycle-complete") {
          break;
        }
      }
      expect(removedTotal).toBe(2);

      const remainingAfterPrune = listStoredEventRows(db, {
        threadId: thread.id,
      }).map((row) => row.sequence);
      expect(remainingAfterPrune).toEqual([1, 2, 3, 5, 6, 7, 8, 10, 11, 12]);

      const deletedSuffix = db.transaction((tx) =>
        deleteThreadEventSuffixInTransaction(tx, {
          threadId: thread.id,
          cutoffSequence: 6,
          oldMaxSequence: 12,
        }),
      );
      expect(deletedSuffix.deletedEventCount).toBe(6);
      expect(
        listStoredEventRows(db, { threadId: thread.id }).map(
          (row) => row.sequence,
        ),
      ).toEqual([1, 2, 3, 5]);
    } finally {
      db.$client.close();
    }
  });
});
