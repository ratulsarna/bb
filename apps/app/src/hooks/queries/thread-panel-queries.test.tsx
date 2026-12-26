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
});
