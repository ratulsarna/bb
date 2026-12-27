import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ExperimentalConversationOutlineItem,
  ExperimentalThreadRailOutlineProps,
  ExperimentalTimelineViewport,
} from "@get-bb/plugin-sdk";
import {
  experimental_describePromptMention,
  experimental_PromptMentionIcon as PromptMentionIcon,
  experimental_useConversationOutline as useConversationOutline,
  experimental_useThread as useThread,
  experimental_useThreadTitleDisplayText as useThreadTitleDisplayText,
  experimental_useTimelineViewport as useTimelineViewport,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { cn } from "@bb/shared-ui/lib/utils";
import { useScrollOverflowState } from "@bb/shared-ui/use-scroll-overflow-state";

type OutlineTab = "user" | "agent";

const MIN_USER_MESSAGES = 3;
const MAX_RAIL_TICKS = 20;
const VIRTUALIZE_OUTLINE_THRESHOLD = 40;
const ESTIMATED_OUTLINE_ROW_HEIGHT = 36;
const FALLBACK_OUTLINE_VIEWPORT_HEIGHT = 256;
const OUTLINE_OVERSCAN_ROWS = 6;

const itemIdSets = new WeakMap<
  readonly ExperimentalConversationOutlineItem[],
  ReadonlySet<string>
>();

function getItemIdSet(
  items: readonly ExperimentalConversationOutlineItem[],
): ReadonlySet<string> {
  let ids = itemIdSets.get(items);
  if (ids === undefined) {
    ids = new Set(items.map((item) => item.id));
    itemIdSets.set(items, ids);
  }
  return ids;
}

function computeOutlineWindow(
  scrollTop: number,
  viewportHeight: number,
  itemCount: number,
): { start: number; end: number } {
  if (itemCount === 0) return { start: 0, end: 0 };
  const effectiveViewport =
    viewportHeight > 0 ? viewportHeight : FALLBACK_OUTLINE_VIEWPORT_HEIGHT;
  const visibleCount = Math.ceil(
    effectiveViewport / ESTIMATED_OUTLINE_ROW_HEIGHT,
  );
  const maxFirstVisible = Math.max(0, itemCount - visibleCount);
  const firstVisible = Math.min(
    maxFirstVisible,
    Math.max(0, Math.floor(scrollTop / ESTIMATED_OUTLINE_ROW_HEIGHT)),
  );
  const start = Math.max(0, firstVisible - OUTLINE_OVERSCAN_ROWS);
  const end = Math.min(
    itemCount,
    firstVisible + visibleCount + OUTLINE_OVERSCAN_ROWS,
  );
  return { start, end };
}

function attachmentLabel(
  summary: ExperimentalConversationOutlineItem["attachmentSummary"],
): string {
  if (summary === null) return "Message";
  const { imageCount, fileCount } = summary;
  const total = imageCount + fileCount;
  if (total === 1) {
    return imageCount === 1 ? "Image attachment" : "File attachment";
  }
  return `${total} attachments`;
}

function itemLabel(item: ExperimentalConversationOutlineItem): string {
  if (item.preview) return item.preview;
  return item.senderThreadId === null
    ? attachmentLabel(item.attachmentSummary)
    : "Message";
}

function selectRailItems(
  items: readonly ExperimentalConversationOutlineItem[],
  activeId: string | null,
): readonly ExperimentalConversationOutlineItem[] {
  if (items.length <= MAX_RAIL_TICKS) return items;
  const maxIndex = items.length - 1;
  const activeIndex =
    activeId === null ? -1 : items.findIndex((item) => item.id === activeId);
  const sampled = new Set<number>();
  for (let slot = 0; slot < MAX_RAIL_TICKS; slot += 1) {
    sampled.add(Math.round((slot * maxIndex) / (MAX_RAIL_TICKS - 1)));
  }
  if (activeIndex >= 0) {
    sampled.add(activeIndex);
    if (sampled.size > MAX_RAIL_TICKS) {
      let removable: number | null = null;
      let removableDistance = Number.POSITIVE_INFINITY;
      for (const index of sampled) {
        if (index === activeIndex || index === 0 || index === maxIndex) {
          continue;
        }
        const distance = Math.abs(index - activeIndex);
        if (distance < removableDistance) {
          removable = index;
          removableDistance = distance;
        }
      }
      if (removable !== null) sampled.delete(removable);
    }
  }
  return Array.from(sampled)
    .sort((left, right) => left - right)
    .map((index) => items[index]);
}

function activeItemId(
  items: readonly ExperimentalConversationOutlineItem[],
  viewport: ExperimentalTimelineViewport | null,
): string | null {
  if (viewport === null || items.length === 0) return null;
  const ids = getItemIdSet(items);
  const visible = viewport.visibleMessageIds;
  if (viewport.atLatest) {
    for (let index = visible.length - 1; index >= 0; index -= 1) {
      const id = visible[index]!;
      if (ids.has(id)) return id;
    }
    return null;
  }
  for (let index = 0; index < visible.length; index += 1) {
    const id = visible[index]!;
    if (ids.has(id)) return id;
  }
  return null;
}

function senderTitle(state: ReturnType<typeof useThread>): string | null {
  if (state.status !== "ready") return null;
  return (
    state.thread.title?.trim() || state.thread.titleFallback?.trim() || null
  );
}

function SenderMention({ threadId }: { threadId: string }) {
  const label = useThreadTitleDisplayText(
    senderTitle(useThread(threadId)) ?? "Agent",
  );
  const mention = { kind: "thread", threadId, label } as const;
  return (
    <span
      className={cn(
        experimental_describePromptMention(mention).className,
        "max-w-32 shrink-0 bg-surface-raised/50 text-foreground",
      )}
      title={`Thread: ${label}`}
    >
      <PromptMentionIcon
        mention={mention}
        className="size-3 shrink-0 self-center text-muted-foreground"
      />
      <span className="truncate">{label}</span>
    </span>
  );
}

function ItemPreview({ item }: { item: ExperimentalConversationOutlineItem }) {
  if (item.senderThreadId === null) {
    return <span className="line-clamp-2">{itemLabel(item)}</span>;
  }
  return (
    <span className="flex min-w-0 items-start gap-1">
      <SenderMention threadId={item.senderThreadId} />
      <span className="line-clamp-2 min-w-0">{itemLabel(item)}</span>
    </span>
  );
}

function OutlineTabButton({
  label,
  active,
  onSelect,
}: {
  label: string;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={cn(
        "flex h-7 flex-1 cursor-pointer items-center justify-center rounded-md text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        active
          ? "bg-state-hover text-foreground"
          : "text-muted-foreground hover:bg-state-hover",
      )}
    >
      {label}
    </button>
  );
}

interface OutlinePanelProps {
  threadId: string;
  visible: boolean;
  tab: OutlineTab;
  onTabChange: (tab: OutlineTab) => void;
  userItems: readonly ExperimentalConversationOutlineItem[];
  activeUserId: string | null;
  viewport: ExperimentalTimelineViewport | null;
}

function OutlinePanel({
  threadId,
  visible,
  tab,
  onTabChange,
  userItems,
  activeUserId,
  viewport,
}: OutlinePanelProps) {
  const navigate = useBbNavigate();
  const agentItems = useConversationOutline(threadId, "assistant", {
    enabled: visible && tab === "agent",
  }).items;
  const activeAgentId = activeItemId(agentItems, viewport);
  const {
    aboveOverflow,
    belowOverflow,
    bottomSentinelRef,
    scrollRef,
    topSentinelRef,
  } = useScrollOverflowState<HTMLDivElement>({ measureOverflow: true });
  const itemElements = useRef(new Map<string, HTMLElement>());
  const hasAgentMessages = agentItems.length > 0;
  const activeTab = tab === "agent" && hasAgentMessages ? "agent" : "user";
  const items = activeTab === "user" ? userItems : agentItems;
  const activeId = activeTab === "user" ? activeUserId : activeAgentId;
  const isVirtualized = items.length >= VIRTUALIZE_OUTLINE_THRESHOLD;
  const [scrollMetrics, setScrollMetrics] = useState({
    scrollTop: 0,
    viewportHeight: FALLBACK_OUTLINE_VIEWPORT_HEIGHT,
  });
  const effectiveRange = isVirtualized
    ? computeOutlineWindow(
        scrollMetrics.scrollTop,
        scrollMetrics.viewportHeight,
        items.length,
      )
    : { start: 0, end: items.length };
  const visibleItems = isVirtualized
    ? items.slice(effectiveRange.start, effectiveRange.end)
    : items;
  const topSpacerHeight = isVirtualized
    ? effectiveRange.start * ESTIMATED_OUTLINE_ROW_HEIGHT
    : 0;
  const bottomSpacerHeight = isVirtualized
    ? (items.length - effectiveRange.end) * ESTIMATED_OUTLINE_ROW_HEIGHT
    : 0;

  const handleScroll = useCallback(() => {
    if (!isVirtualized) return;
    const container = scrollRef.current;
    if (!container) return;
    const nextScrollTop = container.scrollTop;
    const nextViewportHeight =
      container.clientHeight || FALLBACK_OUTLINE_VIEWPORT_HEIGHT;
    setScrollMetrics((current) => {
      const prevWindow = computeOutlineWindow(
        current.scrollTop,
        current.viewportHeight,
        items.length,
      );
      const nextWindow = computeOutlineWindow(
        nextScrollTop,
        nextViewportHeight,
        items.length,
      );
      if (
        prevWindow.start === nextWindow.start &&
        prevWindow.end === nextWindow.end
      ) {
        return current;
      }
      return {
        scrollTop: nextScrollTop,
        viewportHeight: nextViewportHeight,
      };
    });
  }, [isVirtualized, items.length, scrollRef]);

  useEffect(() => {
    if (!visible) return;
    const container = scrollRef.current;
    if (!container) return;
    if (isVirtualized && activeId !== null) {
      const activeIndex = items.findIndex((item) => item.id === activeId);
      if (
        activeIndex >= 0 &&
        (activeIndex < effectiveRange.start ||
          activeIndex >= effectiveRange.end)
      ) {
        const viewportHeight =
          container.clientHeight || FALLBACK_OUTLINE_VIEWPORT_HEIGHT;
        const targetScrollTop = Math.max(
          0,
          activeIndex * ESTIMATED_OUTLINE_ROW_HEIGHT -
            Math.floor(viewportHeight / 2),
        );
        container.scrollTop = targetScrollTop;
        setScrollMetrics({
          scrollTop: targetScrollTop,
          viewportHeight,
        });
        return;
      }
    }
    const element = activeId ? itemElements.current.get(activeId) : null;
    if (!element) return;
    const containerRect = container.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    if (containerRect.height === 0 && elementRect.height === 0) return;
    const pad = 8;
    const nextTop =
      elementRect.top < containerRect.top + pad
        ? container.scrollTop - (containerRect.top + pad - elementRect.top)
        : elementRect.bottom > containerRect.bottom - pad
          ? container.scrollTop +
            (elementRect.bottom - (containerRect.bottom - pad))
          : null;
    if (nextTop !== null) {
      if (typeof container.scrollTo === "function") {
        container.scrollTo({ top: nextTop });
      } else {
        container.scrollTop = nextTop;
      }
    }
  }, [
    activeId,
    effectiveRange.end,
    effectiveRange.start,
    isVirtualized,
    items,
    scrollRef,
    visible,
  ]);

  return (
    <div
      id={`thread-toc-panel-${threadId}`}
      className="pointer-events-auto absolute right-full top-0 w-[18.25rem] max-w-[calc(100vw-3rem)] pr-1"
    >
      <div className="rounded-lg border border-border bg-popover p-1 shadow-lg">
        <div className="flex items-center gap-1 pb-1">
          {hasAgentMessages ? (
            <OutlineTabButton
              label="Agent messages"
              active={activeTab === "agent"}
              onSelect={() => onTabChange("agent")}
            />
          ) : null}
          <OutlineTabButton
            label="Your messages"
            active={activeTab === "user"}
            onSelect={() => onTabChange("user")}
          />
        </div>
        <div className="relative isolate">
          <div
            ref={scrollRef}
            onScroll={isVirtualized ? handleScroll : undefined}
            className="max-h-64 overflow-y-auto overflow-x-hidden"
          >
            <div ref={topSentinelRef} aria-hidden className="h-px w-full" />
            <ul className="flex flex-col">
              {topSpacerHeight > 0 ? (
                <li
                  aria-hidden
                  data-outline-spacer="top"
                  style={{ height: topSpacerHeight }}
                />
              ) : null}
              {visibleItems.map((item) => {
                const active = item.id === activeId;
                return (
                  <li key={item.id}>
                    <button
                      ref={(node) => {
                        if (node) itemElements.current.set(item.id, node);
                        else itemElements.current.delete(item.id);
                      }}
                      type="button"
                      onClick={() =>
                        navigate.toThread(threadId, {
                          messageSeq: item.messageSeq,
                        })
                      }
                      className={cn(
                        "flex w-full cursor-pointer rounded-md px-2 py-1.5 text-left transition-colors",
                        active ? "bg-state-hover" : "hover:bg-state-hover",
                      )}
                    >
                      <span
                        className={cn(
                          "text-xs leading-snug",
                          active ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        <ItemPreview item={item} />
                      </span>
                    </button>
                  </li>
                );
              })}
              {bottomSpacerHeight > 0 ? (
                <li
                  aria-hidden
                  data-outline-spacer="bottom"
                  style={{ height: bottomSpacerHeight }}
                />
              ) : null}
            </ul>
            <div ref={bottomSentinelRef} aria-hidden className="h-px w-full" />
          </div>
          {aboveOverflow ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 z-10 h-8 bg-gradient-to-b from-popover/90 via-popover/60 to-transparent"
            />
          ) : null}
          {belowOverflow ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-8 bg-gradient-to-t from-popover/90 via-popover/60 to-transparent"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default function ThreadOutline({
  threadId,
  visible,
}: ExperimentalThreadRailOutlineProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<OutlineTab>("user");
  const userItems = useConversationOutline(threadId, "user", {
    enabled: visible,
  }).items;
  const viewport = useTimelineViewport();
  const activeUserId = activeItemId(userItems, viewport);
  const railItems = useMemo(
    () => selectRailItems(userItems, activeUserId),
    [activeUserId, userItems],
  );

  if (userItems.length < MIN_USER_MESSAGES) return null;

  return (
    <div
      data-thread-toc=""
      className="group/toc relative w-8"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={(event) => {
        if (event.currentTarget.contains(document.activeElement)) return;
        setOpen(false);
      }}
      onFocusCapture={() => setOpen(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) {
          setOpen(false);
        }
      }}
    >
      <div className="relative">
        <button
          type="button"
          aria-label="Thread table of contents"
          aria-expanded={open}
          aria-controls={`thread-toc-panel-${threadId}`}
          onClick={() => setOpen(true)}
          className="no-scrollbar flex max-h-[calc(100vh-7rem)] w-8 cursor-pointer flex-col items-center gap-2 overflow-y-auto py-2"
        >
          <span aria-hidden className="flex w-full flex-col items-center gap-2">
            {railItems.map((item) => (
              <span
                key={item.id}
                className={cn(
                  "h-[3px] shrink-0 rounded-full transition-all duration-150",
                  item.id === activeUserId
                    ? "w-5 bg-foreground/30 group-hover/toc:bg-foreground/70"
                    : "w-3 bg-foreground/5 group-hover/toc:bg-foreground/20",
                )}
              />
            ))}
          </span>
        </button>
        {open ? (
          <OutlinePanel
            threadId={threadId}
            visible={visible}
            tab={tab}
            onTabChange={setTab}
            userItems={userItems}
            activeUserId={activeUserId}
            viewport={viewport}
          />
        ) : null}
      </div>
    </div>
  );
}
