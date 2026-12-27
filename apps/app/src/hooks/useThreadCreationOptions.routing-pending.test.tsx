// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { SystemExecutionOptionsResponse } from "@bb/server-contract";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderRouting } from "./thread-creation-options/selection-state";
import { useThreadCreationOptions } from "./useThreadCreationOptions";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: {
      list: vi.fn().mockResolvedValue([]),
    },
    system: {
      config: vi.fn().mockResolvedValue({
        primaryHostId: "host_local",
        generalSettings: { allowFastServiceTier: true },
      }),
      executionOptions: vi.fn(),
      providerStates: vi.fn().mockResolvedValue({ providers: [] }),
    },
  },
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useHostListRealtimeSubscription: () => undefined,
  useSystemRealtimeSubscription: () => undefined,
}));

const EXECUTION_OPTIONS_RESPONSE: SystemExecutionOptionsResponse = {
  providers: [
    makeProviderInfo({
      id: "claude-code",
      displayName: "Claude Code",
      logoUrl: null,
    }),
  ],
  models: [
    {
      model: "claude-sonnet",
      displayName: "Claude Sonnet",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [
        { reasoningEffort: "medium", description: "Medium" },
        { reasoningEffort: "high", description: "High" },
      ],
      reasoningDiscovery: "known",
      isDefault: true,
    },
  ],
  selectedOnlyModels: [],
  permissionCeiling: "full",
  modelLoadError: null,
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("useThreadCreationOptions pending routing gate", () => {
  it("waits until provider routing resolves before fetching execution options once", async () => {
    vi.mocked(sdk.system.executionOptions).mockResolvedValue(
      EXECUTION_OPTIONS_RESPONSE,
    );

    let currentRouting: ProviderRouting = {
      query: {},
      newMachine: false,
      pending: true,
    };

    const harness = createQueryClientTestHarness();
    const { result, rerender } = renderHook(
      ({ routing }: { routing: ProviderRouting }) =>
        useThreadCreationOptions({
          scope: "new-thread",
          resolveProviderRouting: () => routing,
        }),
      {
        initialProps: { routing: currentRouting },
        wrapper: harness.wrapper,
      },
    );

    expect(sdk.system.executionOptions).not.toHaveBeenCalled();
    expect(result.current.isLoadingModels).toBe(true);
    expect(result.current.modelCatalogIsSettled).toBe(false);

    currentRouting = {
      query: { hostId: "host_local" },
      newMachine: false,
    };
    rerender({ routing: currentRouting });

    await waitFor(() =>
      expect(result.current.modelCatalogIsSettled).toBe(true),
    );
    expect(sdk.system.executionOptions).toHaveBeenCalledTimes(1);
    expect(sdk.system.executionOptions).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host_local" }),
    );
  });
});
