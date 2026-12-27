import { threadScope, turnScope } from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COALESCE_FLUSH_BATCH_SIZE,
  createEventSink,
  type CreateEventSinkOptions,
  type EventPostResult,
  type EventSink,
  type EventSinkInput,
  MAX_COALESCED_DELTA_CHARS,
  MAX_EVENTS_PER_POST,
  STREAM_TICK_MS,
} from "./event-sink.js";
import { ServerResponseError } from "./server-client.js";

function permanentRejection(bodyMessage: string): ServerResponseError {
  return new ServerResponseError({
    action: "post events",
    bodyMessage,
    code: "invalid_request",
    retryable: false,
    status: 409,
    statusText: "Conflict",
  });
}

function createLogger(): CreateEventSinkOptions["logger"] {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };
}

function acceptingPostEvents() {
  return vi.fn<CreateEventSinkOptions["postEvents"]>(async (events) => ({
    acceptedEvents: events.map((event, eventIndex) => ({
      eventIndex,
      sequence: eventIndex + 1,
      threadId: event.threadId,
    })),
    rejectedEvents: [],
  }));
}

function systemErrorEvent(threadId: string) {
  return {
    type: "system/error",
    threadId,
    scope: threadScope(),
    message: "boom",
  } as const;
}

describe("event sink", () => {
  it("drains successfully skipped diffs without requiring allocated sequences", async () => {
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async () => ({
        acceptedEvents: [],
        rejectedEvents: [],
      }),
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });
    sink.emit({
      threadId: "thr_1",
      event: {
        type: "turn/diff/updated",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        diff: "discarded snapshot",
      },
    });
    await sink.flush();
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
  });

  it("holds events while the session is closed, reports their threads, and delivers them once it reopens", async () => {
    let sessionOpen = false;
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
    expect(sink.listUndeliveredThreadIds()).toEqual(["thr_1", "thr_2"]);

    sessionOpen = true;
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(postEvents).toHaveBeenCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
      { threadId: "thr_2", event: systemErrorEvent("thr_2") },
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
  });

  it("keeps events queued after a post failure and redelivers them on the next flush", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockImplementation(async (events) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await expect(sink.flush()).resolves.toBeUndefined();

    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
  });

  it("drops rejected events with a warning without throwing", async () => {
    const logger = createLogger();
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async () => ({
        acceptedEvents: [],
        rejectedEvents: [
          {
            eventIndex: 0,
            reason: "thread_not_owned_by_host",
            threadId: "thr_1",
          },
        ],
      }),
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger,
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await expect(sink.flush()).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledTimes(1);

    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
  });

  it("drops a permanently rejected event instead of retrying it forever", async () => {
    const logger = createLogger();
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async (events) => {
        if (events.some((event) => event.threadId === "thr_poison")) {
          throw permanentRejection(
            "Cannot append provider/unhandled for turn auto-compact-1 before turn/started is stored",
          );
        }
        return {
          acceptedEvents: events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger,
      postEvents,
    });

    sink.emit({
      threadId: "thr_poison",
      event: systemErrorEvent("thr_poison"),
    });
    await sink.flush();

    postEvents.mockClear();
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("delivers events queued behind a permanently rejected event", async () => {
    const delivered: string[] = [];
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async (events) => {
        if (events.some((event) => event.threadId === "thr_poison")) {
          throw permanentRejection(
            "Cannot append provider/unhandled for turn auto-compact-1 before turn/started is stored",
          );
        }
        delivered.push(...events.map((event) => event.threadId));
        return {
          acceptedEvents: events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    );
    let sessionOpen = false;
    const sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({
      threadId: "thr_poison",
      event: systemErrorEvent("thr_poison"),
    });
    sink.emit({ threadId: "thr_a", event: systemErrorEvent("thr_a") });
    sink.emit({ threadId: "thr_b", event: systemErrorEvent("thr_b") });
    sink.emit({ threadId: "thr_a", event: systemErrorEvent("thr_a") });

    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();

    sessionOpen = true;
    await sink.flush();

    expect(delivered).toEqual(["thr_a", "thr_b", "thr_a"]);

    postEvents.mockClear();
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
  });

  it.each([
    { status: 400, code: "invalid_request", oversizedEvent: false },
    { status: 400, code: "invalid_request", oversizedEvent: true },
    { status: 413, code: null, oversizedEvent: false },
    { status: 413, code: null, oversizedEvent: true },
  ])(
    "drains size-rejected batches in order (status=$status, oversizedEvent=$oversizedEvent)",
    async ({ status, code, oversizedEvent }) => {
      let sessionOpen = false;
      const logger = createLogger();
      const delivered: EventSinkInput[] = [];
      const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
        async (events) => {
          if (Buffer.byteLength(JSON.stringify(events)) > 1_024) {
            throw new ServerResponseError({
              action: "post events",
              bodyMessage: null,
              code,
              retryable: false,
              status,
              statusText: status === 413 ? "Content Too Large" : "Bad Request",
            });
          }
          delivered.push(...events);
          return { acceptedEvents: [], rejectedEvents: [] };
        },
      );
      const sink = createEventSink({
        isSessionOpen: () => sessionOpen,
        logger,
        postEvents,
      });
      const queued = ["first", "middle", "last"].map((message) => ({
        threadId: "thr_delivery",
        event: {
          ...systemErrorEvent("thr_delivery"),
          message: message.padEnd(640, "."),
        },
      }));

      try {
        if (oversizedEvent) {
          sink.emit({
            threadId: "thr_delivery",
            event: {
              ...systemErrorEvent("thr_delivery"),
              message: "oversized".repeat(256),
            },
          });
        }
        for (const envelope of queued) {
          sink.emit(envelope);
        }
        sessionOpen = true;
        await sink.flush();
        await sink.flush();

        expect(delivered).toEqual(queued);
        expect(sink.listUndeliveredThreadIds()).toEqual([]);
        expect(logger.error).toHaveBeenCalledTimes(oversizedEvent ? 1 : 0);
      } finally {
        await sink.dispose();
      }
    },
  );

  it("keeps retrying a batch that fails for a retryable reason", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(
        new ServerResponseError({
          action: "post events",
          bodyMessage: "database is locked",
          code: "internal_error",
          retryable: true,
          status: 500,
          statusText: "Internal Server Error",
        }),
      )
      .mockImplementation(async (events) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
  });

  it("keeps events queued when the session, not the batch, is rejected", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(
        new ServerResponseError({
          action: "post events",
          bodyMessage: "Session is not active",
          code: "inactive_session",
          retryable: false,
          status: 401,
          statusText: "Unauthorized",
        }),
      )
      .mockImplementation(async (events) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(1);

    await sink.flush();
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
      { threadId: "thr_2", event: systemErrorEvent("thr_2") },
    ]);
  });

  it("drains a reconnect backlog in bounded posts and keeps it after a failed post", async () => {
    let sessionOpen = false;
    const postEvents = acceptingPostEvents();
    postEvents.mockRejectedValueOnce(new Error("response lost"));
    const sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });
    const threadIds = ["thr_1", "thr_2", "thr_3"];
    const backlog = 150_000;
    const emitted = new Map(
      threadIds.map((threadId): [string, string[]] => [threadId, []]),
    );
    for (let index = 0; index < backlog; index += 1) {
      const threadId = threadIds[index % threadIds.length] ?? "thr_1";
      emitted.get(threadId)?.push(String(index));
      sink.emit({
        threadId,
        event: {
          type: "item/agentMessage/delta",
          threadId,
          providerThreadId: "provider-1",
          scope: turnScope("turn-1"),
          itemId: "item-1",
          delta: String(index),
        },
      });
    }

    sessionOpen = true;
    await expect(sink.flush()).resolves.toBeUndefined();
    await sink.flush();

    const posts = postEvents.mock.calls.map(([events]) => events);
    expect(
      posts.filter((events) => events.length > MAX_EVENTS_PER_POST),
    ).toEqual([]);
    const delivered = posts.slice(1).flat();
    expect(delivered).toHaveLength(backlog);
    for (const threadId of threadIds) {
      const deltas = delivered.flatMap((envelope) =>
        envelope.threadId === threadId &&
        envelope.event.type === "item/agentMessage/delta"
          ? [envelope.event.delta]
          : [],
      );
      expect(deltas).toEqual(emitted.get(threadId));
    }
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
    await sink.dispose();
  });
});

describe("event sink automatic retries", () => {
  let postEvents: ReturnType<typeof acceptingPostEvents>;
  let sink: EventSink;
  let sessionOpen: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    sessionOpen = true;
    postEvents = acceptingPostEvents();
    sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("delivers a completion queued during a failed upload without new activity", async () => {
    const request = createDeferredPromise<EventPostResult>();
    postEvents.mockImplementationOnce(() => request.promise);
    const flush = sink.flush();
    const completion = {
      type: "turn/completed",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      status: "completed",
    } as const;
    sink.emit({ threadId: "thr_1", event: completion });
    request.reject(new TypeError("fetch failed"));
    await flush;

    await vi.advanceTimersByTimeAsync(1000);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
      { threadId: "thr_1", event: completion },
    ]);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("backs off repeated failures up to a capped interval despite urgent arrivals", async () => {
    postEvents.mockRejectedValue(new Error("offline"));
    await sink.flush();
    let attempts = 1;
    for (const delay of [750, 1500, 3000, 6000, 12000, 22500, 22500]) {
      sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(postEvents).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(postEvents).toHaveBeenCalledTimes(++attempts);
    }
  });

  it("stops retrying while disconnected and resumes on a session-open flush", async () => {
    postEvents.mockRejectedValueOnce(new Error("offline"));
    await sink.flush();
    sessionOpen = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    sessionOpen = true;
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(2);
  });

  it("cancels a scheduled retry when disposed", async () => {
    postEvents.mockRejectedValue(new Error("offline"));
    await sink.flush();
    await sink.dispose();
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resets backoff after the queue drains successfully", async () => {
    postEvents
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"));
    await sink.flush();
    await vi.advanceTimersByTimeAsync(2250);
    expect(postEvents).toHaveBeenCalledTimes(3);
    postEvents.mockRejectedValueOnce(new Error("offline again"));
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    await sink.flush();
    await vi.advanceTimersByTimeAsync(750);
    expect(postEvents).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("posts another thread beside an in-flight retry without reposting it", async () => {
    const request = createDeferredPromise<EventPostResult>();
    postEvents
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => request.promise);
    await sink.flush();
    await vi.advanceTimersByTimeAsync(750);
    expect(postEvents).toHaveBeenCalledTimes(2);
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    const flush = sink.flush();
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_2", event: systemErrorEvent("thr_2") },
    ]);
    request.resolve({ acceptedEvents: [], rejectedEvents: [] });
    await flush;
    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
  });
});

describe("event sink stream tick", () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function textDelta(threadId: string, delta: string) {
    return {
      type: "item/agentMessage/delta",
      threadId,
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      itemId: "item-1",
      delta,
    } as const;
  }

  function postedDeltas(
    postEvents: ReturnType<typeof acceptingPostEvents>,
  ): string[][] {
    return postEvents.mock.calls.map(([events]) =>
      events.map((envelope) =>
        envelope.event.type === "item/agentMessage/delta"
          ? `${envelope.threadId}:${envelope.event.delta}`
          : envelope.event.type,
      ),
    );
  }

  it("keeps a slow thread's POST from holding back another thread", async () => {
    vi.useFakeTimers();
    const slow = createDeferredPromise<EventPostResult>();
    const postEvents = acceptingPostEvents();
    postEvents.mockImplementationOnce(() => slow.promise);
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "a") });
    await vi.advanceTimersByTimeAsync(0);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "b") });
    sink.emit({ threadId: "thr_2", event: textDelta("thr_2", "x") });
    await vi.advanceTimersByTimeAsync(STREAM_TICK_MS);
    expect(postedDeltas(postEvents)).toEqual([["thr_1:a"], ["thr_2:x"]]);
    expect(sink.listUndeliveredThreadIds()).toEqual(["thr_1"]);

    slow.resolve({ acceptedEvents: [], rejectedEvents: [] });
    await vi.advanceTimersByTimeAsync(STREAM_TICK_MS);
    expect(postedDeltas(postEvents)).toEqual([
      ["thr_1:a"],
      ["thr_2:x"],
      ["thr_1:b"],
    ]);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
    await sink.dispose();
  });

  it("flushes the first visible delta after idle and sparse deltas immediately at 0ms", async () => {
    vi.useFakeTimers();
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "first") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postedDeltas(postEvents)).toEqual([["thr_1:first"]]);

    await vi.advanceTimersByTimeAsync(80);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "sparse-80") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postedDeltas(postEvents)).toEqual([
      ["thr_1:first"],
      ["thr_1:sparse-80"],
    ]);

    await vi.advanceTimersByTimeAsync(150);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "sparse-150") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postedDeltas(postEvents)).toEqual([
      ["thr_1:first"],
      ["thr_1:sparse-80"],
      ["thr_1:sparse-150"],
    ]);
    await sink.dispose();
  });

  it("coalesces intermediate item lifecycle, delta, and context usage bursts within STREAM_TICK_MS", async () => {
    vi.useFakeTimers();
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    const turnStarted = {
      type: "turn/started",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
    } as const;
    const toolStarted = {
      type: "item/started",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      item: {
        type: "toolCall",
        id: "tool-1",
        tool: "read_file",
        status: "pending",
      },
    } as const;
    const toolCompleted = {
      type: "item/completed",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      item: {
        type: "toolCall",
        id: "tool-1",
        tool: "read_file",
        status: "completed",
      },
    } as const;
    const usageUpdated = {
      type: "thread/contextWindowUsage/updated",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      contextWindowUsage: {
        usedTokens: 1200,
        modelContextWindow: 128000,
        estimated: false,
      },
    } as const;

    sink.emit({ threadId: "thr_1", event: turnStarted });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10);
    sink.emit({ threadId: "thr_1", event: toolStarted });
    await vi.advanceTimersByTimeAsync(10);
    sink.emit({ threadId: "thr_1", event: toolCompleted });
    await vi.advanceTimersByTimeAsync(10);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "Hello, ") });
    await vi.advanceTimersByTimeAsync(10);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "world!") });
    sink.emit({ threadId: "thr_1", event: usageUpdated });

    await vi.advanceTimersByTimeAsync(STREAM_TICK_MS - 41);
    expect(postEvents).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: toolStarted },
      { threadId: "thr_1", event: toolCompleted },
      { threadId: "thr_1", event: textDelta("thr_1", "Hello, world!") },
      { threadId: "thr_1", event: usageUpdated },
    ]);
    await sink.dispose();
  });

  it("flushes immediately when eligible queued events reach COALESCE_FLUSH_BATCH_SIZE", async () => {
    vi.useFakeTimers();
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "lead") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5);
    for (let index = 0; index < COALESCE_FLUSH_BATCH_SIZE - 1; index += 1) {
      sink.emit({
        threadId: "thr_1",
        event: {
          type: "item/completed",
          threadId: "thr_1",
          providerThreadId: "provider-1",
          scope: turnScope("turn-1"),
          item: {
            type: "toolCall",
            id: `tool-${index}`,
            tool: "read_file",
            status: "completed",
          },
        },
      });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(1);

    sink.emit({
      threadId: "thr_1",
      event: {
        type: "item/completed",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        item: {
          type: "toolCall",
          id: `tool-${COALESCE_FLUSH_BATCH_SIZE - 1}`,
          tool: "read_file",
          status: "completed",
        },
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents.mock.calls[1]?.[0]).toHaveLength(
      COALESCE_FLUSH_BATCH_SIZE,
    );
    await sink.dispose();
  });

  it("flushes terminal turn, approval, and error events immediately alongside buffered events", async () => {
    vi.useFakeTimers();
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    const immediateEvents: EventSinkInput["event"][] = [
      {
        type: "turn/started",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
      },
      {
        type: "turn/completed",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        status: "completed",
      },
      {
        type: "turn/completed",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-2"),
        status: "failed",
      },
      {
        type: "turn/completed",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-3"),
        status: "interrupted",
      },
      {
        type: "item/started",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        item: {
          type: "commandExecution",
          id: "cmd-1",
          command: "rm -rf /tmp/demo",
          cwd: "/tmp",
          status: "pending",
          approvalStatus: "waiting_for_approval",
        },
      },
      {
        type: "item/completed",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        item: {
          type: "fileChange",
          id: "fc-1",
          changes: [],
          status: "pending",
          approvalStatus: "waiting_for_approval",
        },
      },
      {
        type: "provider/error",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        message: "fatal provider error",
        willRetry: false,
      },
      {
        type: "system/thread/interrupted",
        threadId: "thr_1",
        scope: threadScope(),
        reason: "manual-stop",
      },
      systemErrorEvent("thr_1"),
    ];

    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "warmup") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(1);

    for (const [index, urgentEvent] of immediateEvents.entries()) {
      const priorDelta = textDelta("thr_1", `chunk-${index}`);
      await vi.advanceTimersByTimeAsync(5);
      sink.emit({ threadId: "thr_1", event: priorDelta });
      await vi.advanceTimersByTimeAsync(5);
      expect(postEvents).toHaveBeenCalledTimes(index + 1);

      sink.emit({ threadId: "thr_1", event: urgentEvent });
      await vi.advanceTimersByTimeAsync(0);
      expect(postEvents).toHaveBeenCalledTimes(index + 2);
      expect(postEvents).toHaveBeenLastCalledWith([
        { threadId: "thr_1", event: priorDelta },
        { threadId: "thr_1", event: urgentEvent },
      ]);
    }

    const retryingProviderError = {
      type: "provider/error",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      message: "rate limited, retrying",
      willRetry: true,
    } as const;
    await vi.advanceTimersByTimeAsync(5);
    sink.emit({ threadId: "thr_1", event: retryingProviderError });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(immediateEvents.length + 1);
    await vi.advanceTimersByTimeAsync(STREAM_TICK_MS);
    expect(postEvents).toHaveBeenCalledTimes(immediateEvents.length + 2);
    await sink.dispose();
  });

  it("bounds the un-flushed window before an unexpected dispose to at most STREAM_TICK_MS", async () => {
    vi.useFakeTimers();
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "leading") });
    await vi.advanceTimersByTimeAsync(0);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);

    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "in-window") });
    await vi.advanceTimersByTimeAsync(STREAM_TICK_MS - 1);
    expect(sink.listUndeliveredThreadIds()).toEqual(["thr_1"]);

    await vi.advanceTimersByTimeAsync(1);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
    expect(postedDeltas(postEvents)).toEqual([
      ["thr_1:leading"],
      ["thr_1:in-window"],
    ]);
    await sink.dispose();
  });

  it("coalesces matching deltas safely while respecting resets, boundaries, and size caps", async () => {
    vi.useFakeTimers();
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "lead") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(1);

    const firstDelta = {
      type: "item/commandExecution/outputDelta",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      itemId: "cmd-1",
      delta: "line1\n",
    } as const;
    const secondDelta = {
      type: "item/commandExecution/outputDelta",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      itemId: "cmd-1",
      delta: "line2\n",
    } as const;
    const resetDelta = {
      type: "item/commandExecution/outputDelta",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      itemId: "cmd-1",
      delta: "fresh\n",
      reset: true,
    } as const;
    const afterResetDelta = {
      type: "item/commandExecution/outputDelta",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      itemId: "cmd-1",
      delta: "more\n",
    } as const;
    const otherItemDelta = {
      type: "item/commandExecution/outputDelta",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      itemId: "cmd-2",
      delta: "other\n",
    } as const;

    await vi.advanceTimersByTimeAsync(5);
    sink.emit({ threadId: "thr_1", event: firstDelta });
    sink.emit({ threadId: "thr_1", event: secondDelta });
    sink.emit({ threadId: "thr_1", event: resetDelta });
    sink.emit({ threadId: "thr_1", event: afterResetDelta });
    sink.emit({ threadId: "thr_1", event: otherItemDelta });

    await vi.advanceTimersByTimeAsync(STREAM_TICK_MS);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      {
        threadId: "thr_1",
        event: { ...firstDelta, delta: "line1\nline2\n" },
      },
      {
        threadId: "thr_1",
        event: { ...resetDelta, delta: "fresh\nmore\n" },
      },
      {
        threadId: "thr_1",
        event: otherItemDelta,
      },
    ]);
    expect(firstDelta.delta).toBe("line1\n");

    const halfCap = "x".repeat(Math.floor(MAX_COALESCED_DELTA_CHARS * 0.75));
    await vi.advanceTimersByTimeAsync(5);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", halfCap) });
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", halfCap) });
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: textDelta("thr_1", halfCap) },
      { threadId: "thr_1", event: textDelta("thr_1", halfCap) },
    ]);
    await sink.dispose();
  });

  it("does not let an in-flight thread's queued backlog force an immediate flush for another thread", async () => {
    vi.useFakeTimers();
    const slow = createDeferredPromise<EventPostResult>();
    const postEvents = acceptingPostEvents();
    postEvents.mockImplementationOnce(() => slow.promise);
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(1);

    for (let index = 0; index < COALESCE_FLUSH_BATCH_SIZE + 5; index += 1) {
      sink.emit({
        threadId: "thr_1",
        event: {
          type: "item/completed",
          threadId: "thr_1",
          providerThreadId: "provider-1",
          scope: turnScope("turn-1"),
          item: {
            type: "toolCall",
            id: `tool-${index}`,
            tool: "read_file",
            status: "completed",
          },
        },
      });
    }
    sink.emit({ threadId: "thr_2", event: textDelta("thr_2", "hello") });

    await vi.advanceTimersByTimeAsync(STREAM_TICK_MS - 1);
    expect(postEvents).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_2", event: textDelta("thr_2", "hello") },
    ]);

    slow.resolve({ acceptedEvents: [], rejectedEvents: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(postEvents.mock.calls[2]?.[0]).toHaveLength(
      COALESCE_FLUSH_BATCH_SIZE + 5,
    );
    await sink.dispose();
  });
});
