import { memo, useMemo, useState } from "react";
import Convert from "ansi-to-html";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  sanitizeTerminalOutputChunk,
  type SanitizeTerminalChunkResult,
  type TerminalStyleState,
} from "@bb/text-utils";
import { getDetailScrollMaxHeightClass } from "../../ui/detail-scroll-size.js";
import { TimelineDetailScroll } from "./TimelineDetailScroll.js";

export interface TerminalOutputBlockProps {
  output: string;
  commandLine: string;
  exitCode: number | null;
  metadataLines: readonly string[];
  streaming: boolean;
}

export interface TerminalOutputHtmlChunk {
  readonly key: number;
  readonly html: string;
}

export interface TerminalOutputStreamState {
  readonly rawOutput: string;
  readonly chunks: readonly TerminalOutputHtmlChunk[];
  readonly activeHtml: string;
  readonly uncommittedTail: string;
  readonly committedStyle: TerminalStyleState | undefined;
  readonly nextChunkKey: number;
  readonly fullEmulationOnly: boolean;
}

const ANSI_THEME_COLORS: Record<number, string> = {
  0: "var(--ansi-0)",
  1: "var(--ansi-1)",
  2: "var(--ansi-2)",
  3: "var(--ansi-3)",
  4: "var(--ansi-4)",
  5: "var(--ansi-5)",
  6: "var(--ansi-6)",
  7: "var(--ansi-7)",
  8: "var(--ansi-8)",
  9: "var(--ansi-9)",
  10: "var(--ansi-10)",
  11: "var(--ansi-11)",
  12: "var(--ansi-12)",
  13: "var(--ansi-13)",
  14: "var(--ansi-14)",
  15: "var(--ansi-15)",
};

const BACKGROUND_CONTRAST_REPLACEMENTS: Record<string, string> = {
  "background-color:var(--background)":
    "background-color:var(--background);color:var(--foreground)",
};
for (let colorIndex = 0; colorIndex < 16; colorIndex += 1) {
  const style = `background-color:var(--ansi-${colorIndex})`;
  BACKGROUND_CONTRAST_REPLACEMENTS[style] =
    `${style};color:var(--ansi-bg-fg-${colorIndex})`;
}
const BACKGROUND_CONTRAST_PATTERN =
  /background-color:var\(--(?:ansi-(?:1[0-5]|[0-9])|background)\)/g;

export function addBackgroundContrastColors(html: string): string {
  if (!html.includes("background-color:")) return html;
  return html.replace(
    BACKGROUND_CONTRAST_PATTERN,
    (match) => BACKGROUND_CONTRAST_REPLACEMENTS[match] ?? match,
  );
}

const ANSI_TO_HTML = new Convert({
  escapeXML: true,
  newline: false,
  stream: false,
  fg: "var(--muted-foreground)",
  bg: "var(--background)",
  colors: ANSI_THEME_COLORS,
});

function renderSanitizedHtml(sanitized: string): string {
  if (sanitized.length === 0) return "";
  return addBackgroundContrastColors(ANSI_TO_HTML.toHtml(sanitized));
}

function buildFullEmulationState(
  output: string,
  nextChunkKey: number,
  precomputed?: SanitizeTerminalChunkResult,
): TerminalOutputStreamState {
  const full = precomputed ?? sanitizeTerminalOutputChunk(output);
  const html = renderSanitizedHtml(full.output);
  const chunks: TerminalOutputHtmlChunk[] =
    html.length > 0 ? [{ key: nextChunkKey, html }] : [];
  const nextKey = chunks.length > 0 ? nextChunkKey + 1 : nextChunkKey;
  if (output.endsWith("\n") && full.atEmptyBottomLine) {
    return {
      rawOutput: output,
      chunks,
      activeHtml: "",
      uncommittedTail: "",
      committedStyle: full.nextStyle,
      nextChunkKey: nextKey,
      fullEmulationOnly: false,
    };
  }
  return {
    rawOutput: output,
    chunks,
    activeHtml: "",
    uncommittedTail: "",
    committedStyle: undefined,
    nextChunkKey: nextKey,
    fullEmulationOnly: true,
  };
}

export function advanceTerminalOutputStreamState(
  prev: TerminalOutputStreamState | null,
  output: string,
): TerminalOutputStreamState {
  if (output.length === 0) {
    if (prev !== null && prev.rawOutput.length === 0) return prev;
    return {
      rawOutput: "",
      chunks: [],
      activeHtml: "",
      uncommittedTail: "",
      committedStyle: undefined,
      nextChunkKey: prev?.nextChunkKey ?? 0,
      fullEmulationOnly: false,
    };
  }
  if (prev !== null && prev.rawOutput === output) {
    return prev;
  }

  const isAppend =
    prev !== null &&
    prev.rawOutput.length > 0 &&
    output.length > prev.rawOutput.length &&
    output.startsWith(prev.rawOutput);

  if (isAppend && prev.fullEmulationOnly) {
    return buildFullEmulationState(output, prev.nextChunkKey);
  }

  const base: TerminalOutputStreamState = isAppend
    ? prev
    : {
        rawOutput: "",
        chunks: [],
        activeHtml: "",
        uncommittedTail: "",
        committedStyle: undefined,
        nextChunkKey: prev?.nextChunkKey ?? 0,
        fullEmulationOnly: false,
      };

  const delta = isAppend ? output.slice(prev.rawOutput.length) : output;
  const combined = base.uncommittedTail + delta;
  const lastNewline = combined.lastIndexOf("\n");

  if (lastNewline === -1) {
    const tailResult = sanitizeTerminalOutputChunk(
      combined,
      base.committedStyle,
    );
    if (tailResult.requiresFullReemulation) {
      return buildFullEmulationState(
        output,
        base.nextChunkKey,
        isAppend ? undefined : tailResult,
      );
    }
    return {
      rawOutput: output,
      chunks: base.chunks,
      activeHtml: renderSanitizedHtml(tailResult.output),
      uncommittedTail: combined,
      committedStyle: base.committedStyle,
      nextChunkKey: base.nextChunkKey,
      fullEmulationOnly: false,
    };
  }

  const completeSegment = combined.slice(0, lastNewline + 1);
  const nextTail = combined.slice(lastNewline + 1);
  const committedResult = sanitizeTerminalOutputChunk(
    completeSegment,
    base.committedStyle,
  );
  if (
    committedResult.requiresFullReemulation ||
    !committedResult.atEmptyBottomLine
  ) {
    return buildFullEmulationState(
      output,
      base.nextChunkKey,
      !isAppend && nextTail.length === 0 ? committedResult : undefined,
    );
  }

  const tailResult = sanitizeTerminalOutputChunk(
    nextTail,
    committedResult.nextStyle,
  );
  if (tailResult.requiresFullReemulation) {
    return buildFullEmulationState(output, base.nextChunkKey);
  }

  const chunkHtml = renderSanitizedHtml(committedResult.output);
  const nextChunks =
    chunkHtml.length > 0
      ? [...base.chunks, { key: base.nextChunkKey, html: chunkHtml }]
      : base.chunks;
  const nextKey =
    chunkHtml.length > 0 ? base.nextChunkKey + 1 : base.nextChunkKey;

  return {
    rawOutput: output,
    chunks: nextChunks,
    activeHtml: renderSanitizedHtml(tailResult.output),
    uncommittedTail: nextTail,
    committedStyle: committedResult.nextStyle,
    nextChunkKey: nextKey,
    fullEmulationOnly: false,
  };
}

const STREAM_STATE_CACHE = new WeakMap<object, TerminalOutputStreamState>();

function getNextTerminalOutputStreamState(
  streamToken: object,
  output: string,
): TerminalOutputStreamState {
  const prev = STREAM_STATE_CACHE.get(streamToken) ?? null;
  const next = advanceTerminalOutputStreamState(prev, output);
  STREAM_STATE_CACHE.set(streamToken, next);
  return next;
}

const TerminalOutputHtmlSpan = memo(function TerminalOutputHtmlSpan({
  html,
}: {
  html: string;
}) {
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
});

export function TerminalOutputBlock({
  commandLine,
  exitCode,
  metadataLines,
  output,
  streaming,
}: TerminalOutputBlockProps) {
  const [streamToken] = useState<object>(() => ({}));
  const renderedOutput = useMemo(
    () => getNextTerminalOutputStreamState(streamToken, output),
    [streamToken, output],
  );

  const hasRenderedOutput =
    renderedOutput.chunks.length > 0 || renderedOutput.activeHtml.length > 0;
  const showExitCode = exitCode !== null;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="px-4 py-3 font-mono text-xs leading-tight text-foreground opacity-70">
        {commandLine ? (
          <div
            className={cn(
              "overflow-auto whitespace-pre-wrap break-words",
              getDetailScrollMaxHeightClass("base"),
            )}
          >
            {commandLine}
          </div>
        ) : null}
        {metadataLines.map((line, index) => (
          <div key={`${index}:${line}`} className="mt-1 text-muted-foreground">
            {line}
          </div>
        ))}
        {hasRenderedOutput ? (
          <TimelineDetailScroll
            size="base"
            streaming={streaming}
            className="mt-1.5"
            scrollClassName="whitespace-pre leading-tight text-muted-foreground"
          >
            <div>
              {renderedOutput.chunks.map((chunk) => (
                <TerminalOutputHtmlSpan key={chunk.key} html={chunk.html} />
              ))}
              {renderedOutput.activeHtml ? (
                <TerminalOutputHtmlSpan html={renderedOutput.activeHtml} />
              ) : null}
            </div>
          </TimelineDetailScroll>
        ) : null}
        {showExitCode ? (
          <div className="mt-1.5 font-mono text-xs leading-tight text-muted-foreground">
            exit code {exitCode}
          </div>
        ) : null}
      </div>
    </div>
  );
}
