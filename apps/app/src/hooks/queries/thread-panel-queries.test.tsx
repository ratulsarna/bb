// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadConversationOutlineResponse } from "@bb/server-contract";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { threadConversationOutlineQueryKeyPrefix } from "./query-keys";
import { useThreadConversationOutline } from "./thread-panel-queries";

const conversationOutlineMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/sdk", () => ({
  sdk: {
    threads: {
      conversationOutline: conversationOutlineMock,
    },
  },
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useThreadDetailRealtimeSubscription: () => {},
}));

function makeOutline(maxSeq: number): ThreadConversationOutlineResponse {
  return {
    maxSeq,
    items: [
      {
        id: `msg_${maxSeq}`,
        messageSeq: maxSeq,
        role: "user",
        preview: `Prompt ${maxSeq}`,
        attachmentSummary: null,
      },
    ],
  };
}

afterEach(() => {
  cleanup();
  conversationOutlineMock.mockReset();
});

describe("useThreadConversationOutline", () => {
  it("serves revisited threads from cache without refetching and refreshes after WS invalidation", async () => {
    conversationOutlineMock.mockResolvedValueOnce(makeOutline(1));
    const { queryClient, wrapper } = createQueryClientTestHarness();

    const firstVisit = renderHook(
      () => useThreadConversationOutline("thr_cached", "user"),
      { wrapper },
    );
    await waitFor(() => expect(firstVisit.result.current.data?.maxSeq).toBe(1));
    expect(conversationOutlineMock).toHaveBeenCalledTimes(1);

    firstVisit.unmount();

    const revisit = renderHook(
      () => useThreadConversationOutline("thr_cached", "user"),
      { wrapper },
    );
    expect(revisit.result.current.data?.maxSeq).toBe(1);
    await act(async () => {
      await Promise.resolve();
    });
    expect(conversationOutlineMock).toHaveBeenCalledTimes(1);

    conversationOutlineMock.mockResolvedValueOnce(makeOutline(2));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: threadConversationOutlineQueryKeyPrefix("thr_cached"),
      });
    });

    await waitFor(() => expect(revisit.result.current.data?.maxSeq).toBe(2));
    expect(conversationOutlineMock).toHaveBeenCalledTimes(2);
  });

  it("refetches on A -> B -> A revisit when an inactive WS invalidation fires while on B", async () => {
    conversationOutlineMock
      .mockResolvedValueOnce(makeOutline(1))
      .mockResolvedValueOnce(makeOutline(10))
      .mockResolvedValueOnce(makeOutline(2));
    const { queryClient, wrapper } = createQueryClientTestHarness();

    const view = renderHook(
      ({ threadId }: { threadId: string }) =>
        useThreadConversationOutline(threadId, "user"),
      { initialProps: { threadId: "thr_a" }, wrapper },
    );
    await waitFor(() => expect(view.result.current.data?.maxSeq).toBe(1));

    view.rerender({ threadId: "thr_b" });
    await waitFor(() => expect(view.result.current.data?.maxSeq).toBe(10));

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: threadConversationOutlineQueryKeyPrefix("thr_a"),
        refetchType: "none",
      });
    });

    view.rerender({ threadId: "thr_a" });
    await waitFor(() => expect(view.result.current.data?.maxSeq).toBe(2));
    expect(conversationOutlineMock).toHaveBeenCalledTimes(3);
  });

  it("fetches cleanly on B -> A when the first A fetch was aborted mid-flight on switch to B", async () => {
    let firstSignal: AbortSignal | undefined;
    conversationOutlineMock
      .mockImplementationOnce(
        ({ signal }: { signal?: AbortSignal }) =>
          new Promise<ThreadConversationOutlineResponse>((_resolve, reject) => {
            firstSignal = signal;
            signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      )
      .mockResolvedValueOnce(makeOutline(10))
      .mockResolvedValueOnce(makeOutline(3));
    const { wrapper } = createQueryClientTestHarness();

    const view = renderHook(
      ({ threadId }: { threadId: string }) =>
        useThreadConversationOutline(threadId, "user"),
      { initialProps: { threadId: "thr_a" }, wrapper },
    );
    await waitFor(() =>
      expect(conversationOutlineMock).toHaveBeenCalledTimes(1),
    );

    view.rerender({ threadId: "thr_b" });
    await waitFor(() => expect(view.result.current.data?.maxSeq).toBe(10));
    expect(firstSignal?.aborted).toBe(true);

    view.rerender({ threadId: "thr_a" });
    await waitFor(() => expect(view.result.current.data?.maxSeq).toBe(3));
    expect(conversationOutlineMock).toHaveBeenCalledTimes(3);
  });
});
