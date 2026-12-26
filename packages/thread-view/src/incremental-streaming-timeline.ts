import type { ThreadEvent } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import {
  resumeEventProjectionFold,
  type EventProjectionFold,
} from "./build-event-projection.js";
import {
  convertProjectionMessageToTimelineRows,
  ROOT_TIMELINE_ROW_ID_PREFIX,
  type BuildTimelineRowsOptions,
  type ThreadTimelineFromEventsOptions,
  type ThreadTimelineFromEventsResult,
} from "./build-thread-timeline.js";
import { getEventParentToolCallId, getEventTurnId } from "./event-decode.js";
import { messageId } from "./format-helpers.js";
import type { ThreadEventWithMeta } from "./group-event-projection-turns.js";
import {
  formatItemRecord,
  selectItemRecordActiveThinking,
} from "./item-record-messages.js";
import type { ItemRecord } from "./item-records.js";

const INCREMENTAL_STREAMING_DELTA_EVENT_TYPES: ReadonlySet<
  ThreadEvent["type"]
> = new Set([
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta",
  "item/toolCall/progress",
  "item/mcpToolCall/progress",
]);

export type IncrementalStreamingDeltaEvent = Extract<
  ThreadEvent,
  {
    type:
      | "item/agentMessage/delta"
      | "item/plan/delta"
      | "item/reasoning/summaryTextDelta"
      | "item/reasoning/textDelta"
      | "item/commandExecution/outputDelta"
      | "item/fileChange/outputDelta"
      | "item/toolCall/progress"
      | "item/mcpToolCall/progress";
  }
>;

export interface IncrementalStreamingTimelineState {
  fold: EventProjectionFold;
  lastSeq: number;
  options: ThreadTimelineFromEventsOptions;
  result: ThreadTimelineFromEventsResult;
}

export interface CreateIncrementalStreamingTimelineStateArgs {
  fold: EventProjectionFold;
  options: ThreadTimelineFromEventsOptions;
  result: ThreadTimelineFromEventsResult;
}

export function isIncrementalStreamingDeltaEvent(
  event: ThreadEvent,
): event is IncrementalStreamingDeltaEvent {
  return INCREMENTAL_STREAMING_DELTA_EVENT_TYPES.has(event.type);
}

export function createIncrementalStreamingTimelineState(
  args: CreateIncrementalStreamingTimelineStateArgs,
): IncrementalStreamingTimelineState {
  return {
    fold: args.fold,
    lastSeq: args.fold.events.at(-1)?.meta.seq ?? Number.NEGATIVE_INFINITY,
    options: args.options,
    result: args.result,
  };
}

function visibleStreamingAssistantText(text: string): string {
  return text.slice(0, text.lastIndexOf("\n") + 1);
}

function buildRowOptions(
  options: ThreadTimelineFromEventsOptions,
): BuildTimelineRowsOptions {
  return {
    completedTurnDisplay: options.completedTurnDisplay,
    includeNestedRows: options.includeNestedRows,
    omitSettledDelegationChildRows: options.omitSettledDelegationChildRows,
    rowIdPrefix: ROOT_TIMELINE_ROW_ID_PREFIX,
    summarizeShellCommands: options.summarizeShellCommands,
    workspaceRoot: options.workspaceRoot,
  };
}

interface TailTargetPlan {
  expectedRowId: string | null;
  hadTailRow: boolean;
  record: ItemRecord;
}

function resolveTailTargetPlan(
  event: IncrementalStreamingDeltaEvent,
  record: ItemRecord,
  rows: readonly TimelineRow[],
): TailTargetPlan | null {
  const lastRow = rows[rows.length - 1];
  switch (event.type) {
    case "item/agentMessage/delta":
    case "item/plan/delta": {
      if (record.textKind !== "assistant" || record.textKey === null) {
        return null;
      }
      const expectedRowId = messageId(
        record.threadId,
        "assistant",
        record.textKey,
      );
      if (
        lastRow !== undefined &&
        lastRow.id === expectedRowId &&
        lastRow.kind === "conversation" &&
        lastRow.role === "assistant"
      ) {
        return { expectedRowId, hadTailRow: true, record };
      }
      if (visibleStreamingAssistantText(record.text).trim().length === 0) {
        return { expectedRowId, hadTailRow: false, record };
      }
      return null;
    }
    case "item/commandExecution/outputDelta": {
      if (record.item?.type !== "commandExecution") {
        return null;
      }
      const expectedRowId = messageId(
        record.threadId,
        "command",
        record.itemId,
      );
      if (
        lastRow !== undefined &&
        lastRow.id === expectedRowId &&
        lastRow.kind === "work" &&
        lastRow.workKind === "command"
      ) {
        return { expectedRowId, hadTailRow: true, record };
      }
      return null;
    }
    case "item/toolCall/progress":
    case "item/mcpToolCall/progress": {
      if (record.item?.type !== "toolCall") {
        return null;
      }
      const expectedRowId = messageId(record.threadId, "tool", record.itemId);
      if (
        lastRow !== undefined &&
        lastRow.id === expectedRowId &&
        lastRow.kind === "work" &&
        lastRow.workKind === "tool"
      ) {
        return { expectedRowId, hadTailRow: true, record };
      }
      return null;
    }
    case "item/fileChange/outputDelta": {
      if (
        record.item?.type !== "fileChange" ||
        record.item.changes.length !== 1
      ) {
        return null;
      }
      if (
        lastRow === undefined ||
        lastRow.kind !== "work" ||
        lastRow.workKind !== "file-change" ||
        lastRow.callId !== record.itemId
      ) {
        return null;
      }
      const previousRow = rows[rows.length - 2];
      if (
        previousRow !== undefined &&
        previousRow.kind === "work" &&
        previousRow.workKind === "file-change" &&
        previousRow.callId === record.itemId
      ) {
        return null;
      }
      return { expectedRowId: lastRow.id, hadTailRow: true, record };
    }
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/textDelta":
      return null;
  }
}

export function advanceIncrementalStreamingTimeline(
  state: IncrementalStreamingTimelineState,
  appended: readonly ThreadEventWithMeta[],
): ThreadTimelineFromEventsResult | null {
  if (appended.length === 0) {
    return state.result;
  }
  if (
    state.options.threadStatus !== "active" ||
    state.fold.options.threadStatus !== "active" ||
    state.fold.state.pendingFinalizationByTurnId.size > 0 ||
    state.fold.state.threadInterruptedAt !== null
  ) {
    return null;
  }

  const foldState = state.fold.state;
  let lastSeq = state.lastSeq;
  let hasReasoningDelta = false;
  let tailTarget: TailTargetPlan | null = null;

  for (const { event, meta } of appended) {
    if (meta.seq <= lastSeq || !isIncrementalStreamingDeltaEvent(event)) {
      return null;
    }
    lastSeq = meta.seq;

    if (getEventParentToolCallId(event) !== undefined) {
      return null;
    }
    const turnId = getEventTurnId(event);
    if (
      turnId === undefined ||
      !foldState.openTurnIds.has(turnId) ||
      foldState.closedTurnIds.has(turnId) ||
      foldState.delegationParentToolCallIdsByTurnId.has(turnId)
    ) {
      return null;
    }

    const record = foldState.items.currentByItemId.get(event.itemId);
    if (
      record === undefined ||
      record.dropped ||
      record.finished ||
      record.stop !== null ||
      record.parentToolCallId !== undefined ||
      record.turnId !== turnId
    ) {
      return null;
    }

    if (
      event.type === "item/reasoning/summaryTextDelta" ||
      event.type === "item/reasoning/textDelta"
    ) {
      if (record.textKind !== "reasoning" || record.textKey === null) {
        return null;
      }
      hasReasoningDelta = true;
      continue;
    }

    const plan = resolveTailTargetPlan(event, record, state.result.rows);
    if (plan === null) {
      return null;
    }
    if (tailTarget !== null && tailTarget.record !== plan.record) {
      return null;
    }
    tailTarget ??= plan;
  }

  if (!resumeEventProjectionFold(state.fold, appended)) {
    return null;
  }

  const nextActiveThinking = hasReasoningDelta
    ? selectItemRecordActiveThinking(foldState.items)
    : state.result.activeThinking;

  let nextRows = state.result.rows;
  if (tailTarget !== null) {
    const { expectedRowId, hadTailRow, record } = tailTarget;
    const formattedMessages = formatItemRecord(record, false);
    record.formatted = {
      version: record.version,
      settled: false,
      messages: formattedMessages,
    };

    if (formattedMessages.length === 0) {
      if (hadTailRow) {
        return null;
      }
    } else if (formattedMessages.length === 1) {
      const convertedRows = convertProjectionMessageToTimelineRows(
        formattedMessages[0]!,
        buildRowOptions(state.options),
      );
      if (convertedRows.length !== 1) {
        return null;
      }
      const nextRow = convertedRows[0]!;
      const previousLastRow = state.result.rows[state.result.rows.length - 1];

      if (hadTailRow) {
        if (
          previousLastRow === undefined ||
          nextRow.id !== expectedRowId ||
          nextRow.id !== previousLastRow.id ||
          nextRow.sourceSeqStart !== previousLastRow.sourceSeqStart
        ) {
          return null;
        }
        nextRows = state.result.rows.slice();
        nextRows[nextRows.length - 1] = nextRow;
      } else {
        if (
          nextRow.kind !== "conversation" ||
          nextRow.role !== "assistant" ||
          nextRow.sourceSeqStart <=
            (previousLastRow?.sourceSeqStart ?? Number.NEGATIVE_INFINITY)
        ) {
          return null;
        }
        nextRows = state.result.rows.concat(nextRow);
      }
    } else {
      return null;
    }
  }

  const nextResult: ThreadTimelineFromEventsResult = {
    ...state.result,
    activeThinking: nextActiveThinking,
    rows: nextRows,
  };
  state.lastSeq = lastSeq;
  state.result = nextResult;
  return nextResult;
}
