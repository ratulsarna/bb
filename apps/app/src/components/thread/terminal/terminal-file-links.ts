import type { ILinkProvider, IBufferRange, Terminal } from "@xterm/xterm";
import {
  isAbsoluteHostPath,
  joinHostPath,
  normalizeHostPath,
} from "@bb/domain";
import type { ExperimentalFileOpenOptions } from "@get-bb/plugin-sdk";
import { isTerminalLinkActivation } from "./terminal-links";

export function createTerminalFileLinkProvider({
  terminal,
  getCwd,
  hostId,
  openFile,
}: {
  terminal: Terminal;
  getCwd: () => string;
  hostId: string;
  openFile: (intent: ExperimentalFileOpenOptions) => void;
}): ILinkProvider {
  return {
    provideLinks(lineNumber, callback) {
      const buffer = terminal.buffer.active;
      const targetRow = lineNumber - 1;
      if (targetRow < 0 || !buffer.getLine(targetRow)) {
        callback([]);
        return;
      }
      const minRow = Math.max(0, targetRow - MAX_WRAPPED_ROW_RADIUS);
      const maxRow = Math.min(
        buffer.length - 1,
        targetRow + MAX_WRAPPED_ROW_RADIUS,
      );
      let start = targetRow;
      let backwardChars = 0;
      while (start > minRow && buffer.getLine(start)?.isWrapped) {
        const previous = buffer.getLine(start - 1);
        if (
          !previous ||
          backwardChars + previous.length > MAX_WINDOW_SIDE_CHARS
        ) {
          break;
        }
        backwardChars += previous.length;
        start--;
      }
      const slices: RowCellSlice[] = [];
      let text = "";
      let forwardChars = 0;
      let workCell: ReturnType<typeof buffer.getNullCell> | null = null;
      for (let row = start; row <= maxRow; row++) {
        const line = buffer.getLine(row);
        if (!line) break;
        const wrapped = buffer.getLine(row + 1)?.isWrapped === true;
        const translated = line.translateToString(!wrapped);
        const startOffset = text.length;
        let rowLength = 0;
        if (
          isPlainAscii(translated) &&
          (!wrapped || translated.length === line.length)
        ) {
          text += translated;
          rowLength = translated.length;
          slices.push({
            startOffset,
            endOffset: startOffset + rowLength,
            rowNumber: row + 1,
            cols: null,
          });
        } else {
          workCell ??= buffer.getNullCell();
          const length = wrapped ? line.length : translated.length;
          const cols: number[] = [];
          let rowText = "";
          let used = 0;
          for (let col = 0; col < line.length; col++) {
            const cell = line.getCell(col, workCell);
            if (!cell || cell.getWidth() === 0) continue;
            const chars = cell.getChars() || " ";
            if (!wrapped && used >= length) break;
            for (let index = 0; index < chars.length; index++) {
              cols.push(col + 1);
            }
            rowText += chars;
            used += chars.length;
          }
          text += rowText;
          rowLength = rowText.length;
          slices.push({
            startOffset,
            endOffset: startOffset + rowLength,
            rowNumber: row + 1,
            cols,
          });
        }
        if (row > targetRow) {
          forwardChars += rowLength;
          if (forwardChars >= MAX_WINDOW_SIDE_CHARS) break;
        }
        if (!wrapped) break;
      }
      const links = [];
      for (const match of text.matchAll(LINK_TOKEN_PATTERN)) {
        const raw = match[0].replace(TRAILING_PUNCTUATION_PATTERN, "");
        if (raw.length > 32_768 || URL_SCHEME_PATTERN.test(raw)) continue;
        const parsed = PATH_LOCATION_PATTERN.exec(raw);
        if (!parsed) continue;
        const path = parsed[1]!.replace(EDGE_QUOTE_PATTERN, "");
        if (
          !PATH_SEPARATOR_PATTERN.test(path) &&
          !SIMPLE_FILENAME_PATTERN.test(path) &&
          !parsed[2]
        )
          continue;
        if (
          path.startsWith("~") ||
          (COLON_SCHEME_PATTERN.test(path) && !WINDOWS_DRIVE_PATTERN.test(path))
        )
          continue;
        const resolved = isAbsoluteHostPath(path)
          ? normalizeHostPath(path)
          : joinHostPath({ rootPath: getCwd(), relativePath: path });
        if (!resolved) continue;
        const line = parsed[2] === undefined ? null : Number(parsed[2]);
        const column = parsed[3] === undefined ? null : Number(parsed[3]);
        if (
          (line !== null && (!Number.isSafeInteger(line) || line < 1)) ||
          (column !== null && (!Number.isSafeInteger(column) || column < 1))
        )
          continue;
        const first = resolveCellPosition(slices, match.index);
        const last = resolveCellPosition(slices, match.index + raw.length - 1);
        if (!first || !last || lineNumber < first.y || lineNumber > last.y)
          continue;
        const range: IBufferRange = { start: first, end: last };
        links.push({
          text: raw,
          range,
          activate: (event: MouseEvent) => {
            if (!isTerminalLinkActivation(event)) return;
            openFile({
              target: { kind: "host", hostId, path: resolved },
              location: line === null ? null : { kind: "line", line, column },
            });
          },
        });
      }
      callback(links);
    },
  };
}

const MAX_WRAPPED_ROW_RADIUS = 4;
const MAX_WINDOW_SIDE_CHARS = 2_048;
const LINK_TOKEN_PATTERN =
  /"[^"\r\n]+"(?::\d+){0,2}|'[^'\r\n]+'(?::\d+){0,2}|[^\s"'`<>()[\]{}]+/gu;
const TRAILING_PUNCTUATION_PATTERN = /[.,;:!?]+$/u;
const URL_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:\/\//iu;
const PATH_LOCATION_PATTERN = /^(.*?)(?::(\d+))?(?::(\d+))?$/u;
const EDGE_QUOTE_PATTERN = /^("|')|("|')$/gu;
const PATH_SEPARATOR_PATTERN = /[\\/]/u;
const SIMPLE_FILENAME_PATTERN = /^[\w.-]+\.[\w-]+$/u;
const COLON_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/iu;
const WINDOWS_DRIVE_PATTERN = /^[a-z]:[\\/]/iu;

interface RowCellSlice {
  startOffset: number;
  endOffset: number;
  rowNumber: number;
  cols: number[] | null;
}

function isPlainAscii(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function resolveCellPosition(
  slices: readonly RowCellSlice[],
  offset: number,
): { x: number; y: number } | undefined {
  for (let index = 0; index < slices.length; index++) {
    const slice = slices[index]!;
    if (offset >= slice.startOffset && offset < slice.endOffset) {
      const localOffset = offset - slice.startOffset;
      const x = slice.cols === null ? localOffset + 1 : slice.cols[localOffset];
      return x === undefined ? undefined : { x, y: slice.rowNumber };
    }
  }
  return undefined;
}

export function parseTerminalReportedCwd(data: string): string | null {
  try {
    const url = new URL(data);
    if (url.protocol !== "file:") return null;
    return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/u, "$1");
  } catch {
    return null;
  }
}
