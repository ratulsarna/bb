import type { PromptMentionCommandTrigger } from "./execution-options.js";
import type { PromptInput, PromptTextMention } from "./shared-types.js";

export function flattenPromptInputGroups(
  inputGroups: readonly PromptInput[][],
): PromptInput[] {
  return inputGroups.flatMap((group, index) =>
    index === 0
      ? group
      : [{ type: "text" as const, text: "\n\n", mentions: [] }, ...group],
  );
}

interface PromptCommandSelector {
  trigger: PromptMentionCommandTrigger;
  name: string;
}

type TextPromptInput = Extract<PromptInput, { type: "text" }>;

interface PromptCommandRemovalRange {
  start: number;
  end: number;
}

function isSelectedPromptCommandMention(
  mention: PromptTextMention,
  selector: PromptCommandSelector,
): boolean {
  return (
    mention.resource.kind === "command" &&
    mention.resource.trigger === selector.trigger &&
    mention.resource.name === selector.name
  );
}

function isStandaloneBuiltinCommand(
  input: readonly PromptInput[],
  name: string,
): boolean {
  const selector = { trigger: "/" as const, name };
  const selected = input.flatMap((item) =>
    item.type === "text"
      ? item.mentions
          .filter((mention) =>
            isSelectedPromptCommandMention(mention, selector),
          )
          .map((mention) => ({ mention, text: item.text }))
      : [],
  );
  const standalone = selected[0];
  if (
    selected.length !== 1 ||
    !standalone ||
    input.some((item) => item.type !== "text")
  ) {
    return false;
  }
  const { mention, text } = standalone;
  if (
    mention.resource.kind !== "command" ||
    mention.resource.source !== "command" ||
    mention.resource.origin !== "builtin" ||
    text.slice(mention.start, mention.end) !== `/${name}`
  ) {
    return false;
  }
  return removeCommandMentionsFromPromptInput(input, selector).every(
    (item) => item.type === "text" && item.text.trim() === "",
  );
}

export function isStandaloneBuiltinCompactCommand(
  input: readonly PromptInput[],
): boolean {
  return isStandaloneBuiltinCommand(input, "compact");
}

export function isStandaloneBuiltinClearCommand(
  input: readonly PromptInput[],
): boolean {
  return isStandaloneBuiltinCommand(input, "clear");
}

function createStandaloneBuiltinCommandInput(
  name: "compact" | "clear",
): PromptInput[] {
  return [
    {
      type: "text",
      text: `/${name}`,
      mentions: [
        {
          start: 0,
          end: `/${name}`.length,
          resource: {
            kind: "command",
            trigger: "/",
            name,
            source: "command",
            origin: "builtin",
            label: name,
            argumentHint: null,
          },
        },
      ],
    },
  ];
}

export function createStandaloneBuiltinCompactCommandInput(): PromptInput[] {
  return createStandaloneBuiltinCommandInput("compact");
}

export function createStandaloneBuiltinClearCommandInput(): PromptInput[] {
  return createStandaloneBuiltinCommandInput("clear");
}

const BUILTIN_PLAN_COMMAND_TEXT = "/plan";

export function createBuiltinPlanCommandTextInput(
  text: string,
): TextPromptInput {
  return {
    type: "text",
    text:
      text.length > 0
        ? `${BUILTIN_PLAN_COMMAND_TEXT} ${text}`
        : BUILTIN_PLAN_COMMAND_TEXT,
    mentions: [
      {
        start: 0,
        end: BUILTIN_PLAN_COMMAND_TEXT.length,
        resource: {
          kind: "command",
          trigger: "/",
          name: "plan",
          source: "command",
          origin: "builtin",
          label: "plan",
          argumentHint: null,
        },
      },
    ],
  };
}

export function promptInputHasCommandMention(
  input: readonly PromptInput[],
  selector: PromptCommandSelector,
): boolean {
  return input.some(
    (item) =>
      item.type === "text" &&
      item.mentions.some((mention) =>
        isSelectedPromptCommandMention(mention, selector),
      ),
  );
}

function commandRemovalRanges(
  input: TextPromptInput,
  selector: PromptCommandSelector,
): PromptCommandRemovalRange[] {
  return input.mentions
    .filter((mention) => isSelectedPromptCommandMention(mention, selector))
    .map((mention) => ({
      start: mention.start,
      end:
        input.text[mention.end] === " " && mention.end < input.text.length
          ? mention.end + 1
          : mention.end,
    }))
    .sort((left, right) => left.start - right.start || left.end - right.end);
}

function removedBefore(
  ranges: readonly PromptCommandRemovalRange[],
  position: number,
): number {
  let removed = 0;
  for (const range of ranges) {
    if (range.end <= position) {
      removed += range.end - range.start;
    }
  }
  return removed;
}

function isInsideRemovalRange(
  ranges: readonly PromptCommandRemovalRange[],
  mention: PromptTextMention,
): boolean {
  return ranges.some(
    (range) => mention.start < range.end && mention.end > range.start,
  );
}

function removeCommandMentionsFromTextInput(
  input: TextPromptInput,
  selector: PromptCommandSelector,
): TextPromptInput {
  const ranges = commandRemovalRanges(input, selector);
  if (ranges.length === 0) {
    return input;
  }

  let text = "";
  let cursor = 0;
  for (const range of ranges) {
    text += input.text.slice(cursor, range.start);
    cursor = range.end;
  }
  text += input.text.slice(cursor);

  return {
    ...input,
    text,
    mentions: input.mentions
      .filter(
        (mention) =>
          !isSelectedPromptCommandMention(mention, selector) &&
          !isInsideRemovalRange(ranges, mention),
      )
      .map((mention) => {
        const start = mention.start - removedBefore(ranges, mention.start);
        const end = mention.end - removedBefore(ranges, mention.end);
        return { ...mention, start, end };
      }),
  };
}

export function removeCommandMentionsFromPromptInput(
  input: readonly PromptInput[],
  selector: PromptCommandSelector,
): PromptInput[] {
  return input.map((item) =>
    item.type === "text"
      ? removeCommandMentionsFromTextInput(item, selector)
      : item,
  );
}
