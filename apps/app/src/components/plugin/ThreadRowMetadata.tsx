import { memo, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type {
  ExperimentalThreadRowMetadataLineProps,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { compareGroupedPlacement } from "@/lib/grouped-placement";
import {
  createAccessTracker,
  createSlotSubscription,
  slotKey,
  trackCollectedData,
  useRegisterLineThread,
} from "@/lib/thread-row-metadata-store";
import {
  usePluginSlotKind,
  type PluginThreadRowMetadataSlot,
} from "@/lib/plugin-slots";

const sortedSlotsCache = new WeakMap<
  readonly PluginThreadRowMetadataSlot[],
  readonly PluginThreadRowMetadataSlot[]
>();

function sortThreadRowMetadata(
  slots: readonly PluginThreadRowMetadataSlot[],
): readonly PluginThreadRowMetadataSlot[] {
  const cached = sortedSlotsCache.get(slots);
  if (cached !== undefined) return cached;
  const sorted = slots
    .map((slot, index) => ({ slot, index }))
    .sort((left, right) =>
      compareGroupedPlacement(
        { group: "", order: left.slot.order },
        left.index,
        { group: "", order: right.slot.order },
        right.index,
      ),
    )
    .map(({ slot }) => slot);
  sortedSlotsCache.set(slots, sorted);
  return sorted;
}

const PlainThreadRowMetadataItem = memo(function PlainThreadRowMetadataItem({
  slot,
  thread,
}: {
  slot: PluginThreadRowMetadataSlot;
  thread: PluginSidebarThread;
}) {
  const Component = slot.component;
  return (
    <PluginSlotMount
      pluginId={slot.pluginId}
      slotKind="threadRowMetadata"
      slotId={slot.id}
      instanceId={thread.id}
      crashFallback={null}
    >
      <Component thread={thread} data={undefined} />
    </PluginSlotMount>
  );
});

const CollectedThreadRowMetadataItem = memo(
  function CollectedThreadRowMetadataItem({
    slot,
    thread,
  }: {
    slot: PluginThreadRowMetadataSlot;
    thread: PluginSidebarThread;
  }) {
    const key = slotKey(slot);
    const subscription = useMemo(() => createSlotSubscription(key), [key]);
    const entry = useSyncExternalStore(
      subscription.subscribe,
      subscription.getSnapshot,
    );
    const tracker = entry === undefined ? null : createAccessTracker();
    const data =
      entry === undefined || tracker === null
        ? undefined
        : trackCollectedData(entry.data, tracker);
    useLayoutEffect(() => {
      subscription.commitAccess(entry, tracker);
    });
    if (entry === undefined) return null;
    const Component = slot.component;
    return (
      <PluginSlotMount
        pluginId={slot.pluginId}
        slotKind="threadRowMetadata"
        slotId={slot.id}
        instanceId={thread.id}
        crashFallback={null}
      >
        <Component thread={thread} data={data} />
      </PluginSlotMount>
    );
  },
);

const MountedThreadRowMetadata = memo(function MountedThreadRowMetadata({
  thread,
  slots,
}: {
  thread: PluginSidebarThread;
  slots: readonly PluginThreadRowMetadataSlot[];
}) {
  useRegisterLineThread(thread);
  return (
    <span
      data-thread-row-metadata=""
      className="pointer-events-auto relative z-[31] hidden min-w-0 flex-1 items-center gap-2 overflow-hidden has-[>[data-bb-plugin-root]:not(:empty)]:flex"
    >
      {slots.map((slot) =>
        slot.useData === undefined ? (
          <PlainThreadRowMetadataItem
            key={slotKey(slot)}
            slot={slot}
            thread={thread}
          />
        ) : (
          <CollectedThreadRowMetadataItem
            key={slotKey(slot)}
            slot={slot}
            thread={thread}
          />
        ),
      )}
    </span>
  );
});

export const ThreadRowMetadata = memo(function ThreadRowMetadata({
  thread,
}: ExperimentalThreadRowMetadataLineProps) {
  const threadRowMetadata = usePluginSlotKind("threadRowMetadata");
  if (threadRowMetadata.length === 0) return null;
  return (
    <MountedThreadRowMetadata
      thread={thread}
      slots={sortThreadRowMetadata(threadRowMetadata)}
    />
  );
});
