import { Fzf } from "fzf";
import type { FzfResultItem, Selector } from "fzf";

type FuzzyPathGetter<T> = (item: T) => string;
type FuzzyTextGetter<T> = (item: T) => string;
type FuzzyTextAliasesGetter<T> = (item: T) => readonly string[];
type FuzzyTieComparator<T> = (left: T, right: T) => number;

interface FuzzyMatch<T> {
  item: T;
  score: number;
  positions: number[];
}

interface FuzzyMatchPathsArgs<T> {
  items: readonly T[];
  query: string;
  getPath: FuzzyPathGetter<T>;
  limit: number;
}

interface FuzzyMatchTextArgs<T> {
  items: readonly T[];
  query: string;
  getText: FuzzyTextGetter<T>;
  getAliases?: FuzzyTextAliasesGetter<T>;
  limit: number;
  compareTies?: FuzzyTieComparator<T>;
}

interface RankedPathMatch<T> {
  item: T;
  path: string;
  positions: number[];
  score: number;
  start: number;
}

interface NormalizedPathItem<T> {
  item: T;
  path: string;
}

interface NormalizedTextCandidate<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  isAlias: boolean;
}

interface RankedTextMatch<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  positions: number[];
  score: number;
  start: number;
}

interface PathQueryParts {
  directoryPrefix: string;
  leafQuery: string;
}

interface ComparableValues {
  query: string;
  value: string;
}

interface PreparedPattern {
  raw: string;
  lower: string;
  casing: "smart-case" | "case-insensitive";
  caseSensitive: boolean;
  isAscii: boolean;
  codes: Int32Array;
}

interface RawFuzzyMatch {
  score: number;
  start: number;
  positions: number[];
}

interface DeferredAsciiBacktrack {
  score: number;
  maxScorePos: number;
  f0: number;
  width: number;
  patternLength: number;
  singleChar: boolean;
  hasNormalizedLatin: boolean;
}

export const FUZZY_MATCH_QUERY_MAX_LENGTH = 256;

const STRUCTURED_QUERY_SEGMENT_MAX_COUNT = 8;
const IMPLICIT_DIRECTORY_QUERY_MIN_LENGTH = 2;
const FZF_MAX_SCORE_PER_QUERY_CHAR = 32;

const MAX_ASCII_CODE = 0x7f;
const UPPERCASE_A_CODE = 0x41;
const UPPERCASE_Z_CODE = 0x5a;
const LOWERCASE_A_CODE = 0x61;
const LOWERCASE_Z_CODE = 0x7a;
const DIGIT_ZERO_CODE = 0x30;
const DIGIT_NINE_CODE = 0x39;
const ASCII_CASE_OFFSET = 0x20;
const SLASH_CODE = 47;

const SCORE_MATCH = 16;
const SCORE_GAP_START = -3;
const SCORE_GAP_EXTENSION = -1;
const BONUS_BOUNDARY = 8;
const BONUS_NON_WORD = 8;
const BONUS_CAMEL_123 = 7;
const BONUS_CONSECUTIVE = 4;
const BONUS_FIRST_CHAR_MULTIPLIER = 2;

const SLAB_16_SIZE = 100 * 1024;
const INITIAL_LINE_SLAB = 2048;

const CHAR_CLASS_ASCII = new Uint8Array(128);
for (let code = 0; code < 128; code += 1) {
  if (code >= LOWERCASE_A_CODE && code <= LOWERCASE_Z_CODE) {
    CHAR_CLASS_ASCII[code] = 1;
  } else if (code >= UPPERCASE_A_CODE && code <= UPPERCASE_Z_CODE) {
    CHAR_CLASS_ASCII[code] = 2;
  } else if (code >= DIGIT_ZERO_CODE && code <= DIGIT_NINE_CODE) {
    CHAR_CLASS_ASCII[code] = 4;
  } else {
    CHAR_CLASS_ASCII[code] = 0;
  }
}

const LATIN_NORMALIZE_MAX = 0x0250;
const LATIN_TO_ASCII_CODE = new Uint8Array(LATIN_NORMALIZE_MAX);
for (let diacriticCode = 0x0300; diacriticCode <= 0x036f; diacriticCode += 1) {
  const diacritic = String.fromCodePoint(diacriticCode);
  for (let asciiIdx = 0; asciiIdx < 52; asciiIdx += 1) {
    const asciiCode =
      asciiIdx < 26
        ? UPPERCASE_A_CODE + asciiIdx
        : LOWERCASE_A_CODE + (asciiIdx - 26);
    const composed = (String.fromCodePoint(asciiCode) + diacritic).normalize();
    if (composed.length === 1) {
      const composedCode = composed.charCodeAt(0);
      if (composedCode > 126 && composedCode < LATIN_NORMALIZE_MAX) {
        LATIN_TO_ASCII_CODE[composedCode] = asciiCode;
      }
    }
  }
}
LATIN_TO_ASCII_CODE[216] = 79;
LATIN_TO_ASCII_CODE[223] = 115;
LATIN_TO_ASCII_CODE[248] = 111;
LATIN_TO_ASCII_CODE[273] = 100;
LATIN_TO_ASCII_CODE[295] = 104;
LATIN_TO_ASCII_CODE[305] = 105;
LATIN_TO_ASCII_CODE[320] = 108;
LATIN_TO_ASCII_CODE[322] = 108;
LATIN_TO_ASCII_CODE[359] = 116;

const BONUS_TABLE = new Int16Array(25);
for (let prevClass = 0; prevClass < 5; prevClass += 1) {
  for (let currClass = 0; currClass < 5; currClass += 1) {
    let bonus = 0;
    if (prevClass === 0 && currClass !== 0) {
      bonus = BONUS_BOUNDARY;
    } else if (
      (prevClass === 1 && currClass === 2) ||
      (prevClass !== 4 && currClass === 4)
    ) {
      bonus = BONUS_CAMEL_123;
    } else if (currClass === 0) {
      bonus = BONUS_NON_WORD;
    }
    BONUS_TABLE[prevClass * 5 + currClass] = bonus;
  }
}

let slabH0 = new Int16Array(INITIAL_LINE_SLAB);
let slabC0 = new Int16Array(INITIAL_LINE_SLAB);
let slabB = new Int16Array(INITIAL_LINE_SLAB);
let slabT = new Int32Array(INITIAL_LINE_SLAB);
let slabF = new Int32Array(FUZZY_MATCH_QUERY_MAX_LENGTH + 4);
const slabH = new Int16Array(SLAB_16_SIZE);
const slabC = new Int16Array(SLAB_16_SIZE);
let segmentBounds = new Int32Array(256);

const NON_ASCII_SENTINEL = Symbol("non-ascii");

function ensureLineSlabCapacity(length: number): void {
  if (length <= slabT.length) return;
  let nextSize = slabT.length * 2;
  while (nextSize < length) nextSize *= 2;
  slabH0 = new Int16Array(nextSize);
  slabC0 = new Int16Array(nextSize);
  slabB = new Int16Array(nextSize);
  slabT = new Int32Array(nextSize);
}

function ensureSegmentBoundsCapacity(requiredInts: number): void {
  if (requiredInts <= segmentBounds.length) return;
  let nextSize = segmentBounds.length * 2;
  while (nextSize < requiredInts) nextSize *= 2;
  segmentBounds = new Int32Array(nextSize);
}

enum PathIntentRank {
  PlainFzf = 0,
  DirectorySegmentPrefix = 1,
  StructuredPath = 2,
  ExactDirectoryPrefix = 3,
}

const PATH_INTENT_SCORE = {
  rankUnit: 1_000_000,
  directorySegmentExact: 30_000,
  directorySegmentPrefix: 25_000,
  rootDirectorySegment: 5_000,
  consecutiveSegment: 5_000,
  leafSegment: 50_000,
};

const PATH_RELEVANCE_SCORE = {
  baseNameContains: 10_000,
  baseNameSubsequence: 5_000,
  pathContains: 1_000,
  repeatedPathHit: 500,
};

const TEXT_RELEVANCE_SCORE = {
  exact: 20_000,
  prefix: 15_000,
  contains: 10_000,
  subsequence: 5_000,
};

const PRIMARY_TEXT_SCORE = 1_000_000;

function byPathStartAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
): number {
  return left.start - right.start;
}

function byPathLengthAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
  selector: Selector<T>,
): number {
  return selector(left.item).length - selector(right.item).length;
}

function isAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > MAX_ASCII_CODE) {
      return false;
    }
  }
  return true;
}

function preparePattern(
  query: string,
  casing: "smart-case" | "case-insensitive",
): PreparedPattern {
  const lower = query.toLowerCase();
  const caseSensitive = casing === "smart-case" && query !== lower;
  const ascii = isAscii(query);
  const patternStr = caseSensitive ? query : lower;
  const codes = new Int32Array(ascii ? patternStr.length : 0);
  if (ascii) {
    for (let index = 0; index < patternStr.length; index += 1) {
      codes[index] = patternStr.charCodeAt(index);
    }
  }
  return {
    raw: query,
    lower,
    casing,
    caseSensitive,
    isAscii: ascii,
    codes,
  };
}

function asciiLowerCode(code: number): number {
  return code >= UPPERCASE_A_CODE && code <= UPPERCASE_Z_CODE
    ? code + ASCII_CASE_OFFSET
    : code;
}

function mapCodeToAsciiOrNegative(code: number): number {
  if (code <= MAX_ASCII_CODE) return code;
  if (code < LATIN_NORMALIZE_MAX) {
    const mapped = LATIN_TO_ASCII_CODE[code]!;
    if (mapped !== 0) return mapped;
  }
  return -1;
}

function computeAsciiFuzzyScore(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  pattern: PreparedPattern,
): DeferredAsciiBacktrack | null | typeof NON_ASCII_SENTINEL {
  if (!pattern.isAscii) {
    return NON_ASCII_SENTINEL;
  }
  const patternCodes = pattern.codes;
  const M = patternCodes.length;
  const N = rangeEnd - rangeStart;
  if (M === 0) {
    return {
      score: 0,
      maxScorePos: 0,
      f0: 0,
      width: 0,
      patternLength: 0,
      singleChar: true,
      hasNormalizedLatin: false,
    };
  }
  if (M > N) {
    for (let i = rangeStart; i < rangeEnd; i += 1) {
      const code = text.charCodeAt(i);
      if (code > MAX_ASCII_CODE && mapCodeToAsciiOrNegative(code) === -1) {
        return NON_ASCII_SENTINEL;
      }
    }
    return null;
  }

  const caseSensitive = pattern.caseSensitive;
  const pchar0 = patternCodes[0]!;

  if (M === 1) {
    let prevCharClass = 0;
    let maxScore = 0;
    let maxScorePos = -1;
    let hasNormalizedLatin = false;
    for (let off = 0; off < N; off += 1) {
      const rawCode = text.charCodeAt(rangeStart + off);
      let code = rawCode;
      if (rawCode > MAX_ASCII_CODE) {
        code = mapCodeToAsciiOrNegative(rawCode);
        if (code === -1) {
          return NON_ASCII_SENTINEL;
        }
        hasNormalizedLatin = true;
      }
      const charClass = CHAR_CLASS_ASCII[code]!;
      if (!caseSensitive && charClass === 2) {
        code += ASCII_CASE_OFFSET;
      }
      const bonus = BONUS_TABLE[prevCharClass * 5 + charClass]!;
      prevCharClass = charClass;
      if (code === pchar0) {
        const score = SCORE_MATCH + bonus * BONUS_FIRST_CHAR_MULTIPLIER;
        if (score > maxScore) {
          maxScore = score;
          maxScorePos = off;
          if (bonus === BONUS_BOUNDARY) {
            return {
              score: maxScore,
              maxScorePos,
              f0: maxScorePos,
              width: 1,
              patternLength: 1,
              singleChar: true,
              hasNormalizedLatin,
            };
          }
        }
      }
    }
    if (maxScorePos === -1) {
      return null;
    }
    return {
      score: maxScore,
      maxScorePos,
      f0: maxScorePos,
      width: 1,
      patternLength: 1,
      singleChar: true,
      hasNormalizedLatin,
    };
  }

  let pidx = 0;
  let targetCode = pchar0;
  let firstMatchOffset = -1;
  let hasNormalizedLatin = false;
  for (let off = 0; off < N; off += 1) {
    const rawCode = text.charCodeAt(rangeStart + off);
    let code = rawCode;
    if (rawCode > MAX_ASCII_CODE) {
      code = mapCodeToAsciiOrNegative(rawCode);
      if (code === -1) {
        return NON_ASCII_SENTINEL;
      }
      hasNormalizedLatin = true;
    }
    if (pidx < M) {
      if (!caseSensitive) {
        code = asciiLowerCode(code);
      }
      if (code === targetCode) {
        if (pidx === 0) {
          firstMatchOffset = off;
        }
        pidx += 1;
        if (pidx < M) {
          targetCode = patternCodes[pidx]!;
        }
      }
    }
  }
  if (pidx !== M) {
    return null;
  }

  if (N * M > SLAB_16_SIZE) {
    return NON_ASCII_SENTINEL;
  }

  ensureLineSlabCapacity(N);
  if (M > slabF.length) {
    slabF = new Int32Array(M + 4);
  }

  const idx = firstMatchOffset > 0 ? firstMatchOffset - 1 : 0;
  let maxScore = 0;
  let maxScorePos = 0;
  let fPidx = 0;
  let lastIdx = 0;
  let pchar = pchar0;
  let prevH0 = 0;
  let prevCharClass = 0;
  let inGap = false;

  for (let off = idx; off < N; off += 1) {
    let code = text.charCodeAt(rangeStart + off);
    if (code > MAX_ASCII_CODE) {
      code = LATIN_TO_ASCII_CODE[code]!;
    }
    const charClass = CHAR_CLASS_ASCII[code]!;
    if (!caseSensitive && charClass === 2) {
      code += ASCII_CASE_OFFSET;
    }
    slabT[off] = code;
    const bonus = BONUS_TABLE[prevCharClass * 5 + charClass]!;
    slabB[off] = bonus;
    prevCharClass = charClass;
    if (code === pchar) {
      if (fPidx < M) {
        slabF[fPidx] = off;
        fPidx += 1;
        pchar = patternCodes[fPidx < M ? fPidx : M - 1]!;
      }
      lastIdx = off;
    }
    if (code === pchar0) {
      const score = SCORE_MATCH + bonus * BONUS_FIRST_CHAR_MULTIPLIER;
      slabH0[off] = score;
      slabC0[off] = 1;
      inGap = false;
    } else {
      const gapScore = prevH0 + (inGap ? SCORE_GAP_EXTENSION : SCORE_GAP_START);
      slabH0[off] = gapScore > 0 ? gapScore : 0;
      slabC0[off] = 0;
      inGap = true;
    }
    prevH0 = slabH0[off]!;
  }

  const f0 = slabF[0]!;
  const width = lastIdx - f0 + 1;
  if (width * M > SLAB_16_SIZE) {
    return NON_ASCII_SENTINEL;
  }

  for (let i = 0; i < width; i += 1) {
    slabH[i] = slabH0[f0 + i]!;
    slabC[i] = slabC0[f0 + i]!;
  }

  for (let rowIdx = 1; rowIdx < M; rowIdx += 1) {
    const f = slabF[rowIdx]!;
    const rowPchar = patternCodes[rowIdx]!;
    const row = rowIdx * width;
    const prevRow = row - width;
    let rowInGap = false;
    let prevLeft = 0;
    const fCol = f - f0;
    slabH[row + fCol - 1] = 0;
    const isLastRow = rowIdx === M - 1;

    for (let col = f; col <= lastIdx; col += 1) {
      const colOff = col - f0;
      const char = slabT[col]!;
      const s2: number =
        prevLeft + (rowInGap ? SCORE_GAP_EXTENSION : SCORE_GAP_START);
      let s1 = 0;
      let consecutive = 0;
      if (rowPchar === char) {
        s1 = slabH[prevRow + colOff - 1]! + SCORE_MATCH;
        const baseBonus = slabB[col]!;
        let b = baseBonus;
        consecutive = slabC[prevRow + colOff - 1]! + 1;
        if (b === BONUS_BOUNDARY) {
          consecutive = 1;
        } else if (consecutive > 1) {
          const firstB = slabB[col - consecutive + 1]!;
          const maxB = BONUS_CONSECUTIVE > firstB ? BONUS_CONSECUTIVE : firstB;
          if (maxB > b) b = maxB;
        }
        if (s1 + b < s2) {
          s1 += baseBonus;
          consecutive = 0;
        } else {
          s1 += b;
        }
      }
      slabC[row + colOff] = consecutive;
      rowInGap = s1 < s2;
      let score = s1 > s2 ? s1 : s2;
      if (score < 0) score = 0;
      if (isLastRow && score > maxScore) {
        maxScore = score;
        maxScorePos = col;
      }
      slabH[row + colOff] = score;
      prevLeft = score;
    }
  }

  return {
    score: maxScore,
    maxScorePos,
    f0,
    width,
    patternLength: M,
    singleChar: false,
    hasNormalizedLatin,
  };
}

function backtrackAsciiPositions(
  state: DeferredAsciiBacktrack,
  positionOffset: number,
  withPositions: boolean,
): { start: number; positions: number[] } {
  if (state.patternLength === 0) {
    return { start: 0, positions: [] };
  }
  if (state.singleChar) {
    return {
      start: state.maxScorePos,
      positions: withPositions ? [positionOffset + state.maxScorePos] : [],
    };
  }
  const M = state.patternLength;
  const width = state.width;
  const f0 = state.f0;
  const totalCells = width * M;
  const positions = withPositions ? new Array<number>(M) : [];
  let i = M - 1;
  let j = state.maxScorePos;
  let preferMatch = true;
  for (;;) {
    const rowOffset = i * width;
    const j0 = j - f0;
    const s = slabH[rowOffset + j0]!;
    let s1 = 0;
    let s2 = 0;
    if (i > 0 && j >= slabF[i]!) {
      s1 = slabH[rowOffset - width + j0 - 1]!;
    }
    if (j > slabF[i]!) {
      s2 = slabH[rowOffset + j0 - 1]!;
    }
    if (s > s1 && (s > s2 || (s === s2 && preferMatch))) {
      if (withPositions) {
        positions[i] = positionOffset + j;
      }
      if (i === 0) {
        break;
      }
      i -= 1;
    }
    const nextRowIndex = rowOffset + width + j0 + 1;
    preferMatch =
      slabC[rowOffset + j0]! > 1 ||
      (nextRowIndex < totalCells &&
        i + 1 < M &&
        j + 1 >= slabF[i + 1]! &&
        slabC[nextRowIndex]! > 0);
    j -= 1;
  }
  return { start: j, positions };
}

function matchWithFzfFallback(
  slice: string,
  pattern: PreparedPattern,
  positionOffset: number,
): RawFuzzyMatch | null {
  const matcher = new Fzf([slice], {
    casing: pattern.casing,
    forward: true,
    tiebreakers: [byPathStartAsc, byPathLengthAsc],
  });
  const match = matcher.find(pattern.raw)[0];
  if (!match) {
    return null;
  }
  const positions = [...match.positions].sort((left, right) => left - right);
  if (positionOffset !== 0) {
    for (let index = 0; index < positions.length; index += 1) {
      positions[index] = positions[index]! + positionOffset;
    }
  }
  return {
    score: match.score,
    start: match.start,
    positions,
  };
}

function matchSlice(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  pattern: PreparedPattern,
  positionOffset: number,
  withPositions: boolean,
): RawFuzzyMatch | null {
  const asciiState = computeAsciiFuzzyScore(
    text,
    rangeStart,
    rangeEnd,
    pattern,
  );
  if (asciiState === null) {
    return null;
  }
  if (asciiState === NON_ASCII_SENTINEL) {
    const slice =
      rangeStart === 0 && rangeEnd === text.length
        ? text
        : text.slice(rangeStart, rangeEnd);
    return matchWithFzfFallback(slice, pattern, positionOffset);
  }
  const { start, positions } = backtrackAsciiPositions(
    asciiState,
    positionOffset,
    withPositions,
  );
  return {
    score: asciiState.score,
    start,
    positions,
  };
}

function getBaseName(path: string): string {
  const separatorIndex = path.lastIndexOf("/");
  if (separatorIndex === -1) {
    return path;
  }
  return path.slice(separatorIndex + 1);
}

function getPathQueryParts(query: string): PathQueryParts {
  const lastSlashIndex = query.lastIndexOf("/");
  return {
    directoryPrefix: query.slice(0, lastSlashIndex + 1),
    leafQuery: query.slice(lastSlashIndex + 1),
  };
}

function getComparableValues(query: string, value: string): ComparableValues {
  if (query !== query.toLowerCase()) {
    return { query, value };
  }
  return { query, value: value.toLowerCase() };
}

function getCaseInsensitiveComparableValues(
  query: string,
  value: string,
): ComparableValues {
  return {
    query: query.toLowerCase(),
    value: value.toLowerCase(),
  };
}

function startsWithSliceCase(
  value: string,
  start: number,
  end: number,
  query: string,
  caseSensitive: boolean,
  queryAscii: boolean,
): boolean {
  const qLen = query.length;
  if (end - start < qLen) return false;
  if (queryAscii) {
    for (let i = 0; i < qLen; i += 1) {
      let code = value.charCodeAt(start + i);
      if (code > MAX_ASCII_CODE) {
        const sub =
          start === 0 && end === value.length ? value : value.slice(start, end);
        return getComparableValues(query, sub).value.startsWith(query);
      }
      if (!caseSensitive) {
        code = asciiLowerCode(code);
      }
      if (code !== query.charCodeAt(i)) {
        return false;
      }
    }
    return true;
  }
  const sub =
    start === 0 && end === value.length ? value : value.slice(start, end);
  const comparable = getComparableValues(query, sub);
  return comparable.value.startsWith(comparable.query);
}

function isSubsequence(query: string, value: string): boolean {
  let queryIndex = 0;
  for (const char of value) {
    if (char === query[queryIndex]) {
      queryIndex += 1;
    }
    if (queryIndex === query.length) {
      return true;
    }
  }
  return query.length === 0;
}

function countOccurrences(value: string, query: string): number {
  if (!query) {
    return 0;
  }

  let count = 0;
  let startIndex = 0;
  for (;;) {
    const foundIndex = value.indexOf(query, startIndex);
    if (foundIndex === -1) {
      return count;
    }
    count += 1;
    startIndex = foundIndex + query.length;
  }
}

function indexOfAsciiCase(
  value: string,
  rangeStart: number,
  rangeEnd: number,
  needleCodes: Int32Array,
  caseSensitive: boolean,
): number {
  const m = needleCodes.length;
  if (m === 0) return rangeStart;
  const maxStart = rangeEnd - m;
  const firstCode = needleCodes[0]!;
  for (let i = rangeStart; i <= maxStart; i += 1) {
    let c = value.charCodeAt(i);
    if (!caseSensitive) c = asciiLowerCode(c);
    if (c !== firstCode) continue;
    let matched = true;
    for (let j = 1; j < m; j += 1) {
      let cj = value.charCodeAt(i + j);
      if (!caseSensitive) cj = asciiLowerCode(cj);
      if (cj !== needleCodes[j]!) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

function isAsciiSubsequenceInRange(
  value: string,
  rangeStart: number,
  rangeEnd: number,
  needleCodes: Int32Array,
  caseSensitive: boolean,
): boolean {
  const m = needleCodes.length;
  if (m === 0) return true;
  let qIdx = 0;
  let target = needleCodes[0]!;
  for (let i = rangeStart; i < rangeEnd; i += 1) {
    let c = value.charCodeAt(i);
    if (!caseSensitive) c = asciiLowerCode(c);
    if (c === target) {
      qIdx += 1;
      if (qIdx === m) return true;
      target = needleCodes[qIdx]!;
    }
  }
  return false;
}

function getPathRelevanceBonusRange(
  path: string,
  rangeStart: number,
  rangeEnd: number,
  pattern: PreparedPattern,
): number {
  if (pattern.isAscii) {
    let ascii = true;
    for (let i = rangeStart; i < rangeEnd; i += 1) {
      if (path.charCodeAt(i) > MAX_ASCII_CODE) {
        ascii = false;
        break;
      }
    }
    if (ascii) {
      const m = pattern.codes.length;
      let baseStart = rangeStart;
      for (let i = rangeEnd - 1; i >= rangeStart; i -= 1) {
        if (path.charCodeAt(i) === SLASH_CODE) {
          baseStart = i + 1;
          break;
        }
      }
      let bonus = 0;
      if (
        indexOfAsciiCase(
          path,
          baseStart,
          rangeEnd,
          pattern.codes,
          pattern.caseSensitive,
        ) !== -1
      ) {
        bonus +=
          PATH_RELEVANCE_SCORE.baseNameContains +
          PATH_RELEVANCE_SCORE.baseNameSubsequence;
      } else if (
        isAsciiSubsequenceInRange(
          path,
          baseStart,
          rangeEnd,
          pattern.codes,
          pattern.caseSensitive,
        )
      ) {
        bonus += PATH_RELEVANCE_SCORE.baseNameSubsequence;
      }

      if (m > 0) {
        let count = 0;
        let searchFrom = rangeStart;
        for (;;) {
          const found = indexOfAsciiCase(
            path,
            searchFrom,
            rangeEnd,
            pattern.codes,
            pattern.caseSensitive,
          );
          if (found === -1) break;
          count += 1;
          searchFrom = found + m;
        }
        if (count > 0) {
          bonus +=
            PATH_RELEVANCE_SCORE.pathContains +
            count * PATH_RELEVANCE_SCORE.repeatedPathHit;
        }
      } else {
        bonus += PATH_RELEVANCE_SCORE.pathContains;
      }
      return bonus;
    }
  }

  const slice =
    rangeStart === 0 && rangeEnd === path.length
      ? path
      : path.slice(rangeStart, rangeEnd);
  const comparable = getComparableValues(pattern.raw, slice);
  const baseName = getBaseName(comparable.value);

  let bonus = 0;
  if (baseName.includes(comparable.query)) {
    bonus += PATH_RELEVANCE_SCORE.baseNameContains;
  }
  if (isSubsequence(comparable.query, baseName)) {
    bonus += PATH_RELEVANCE_SCORE.baseNameSubsequence;
  }
  if (comparable.value.includes(comparable.query)) {
    bonus += PATH_RELEVANCE_SCORE.pathContains;
  }

  return (
    bonus +
    countOccurrences(comparable.value, comparable.query) *
      PATH_RELEVANCE_SCORE.repeatedPathHit
  );
}

function getRankedScore(rank: PathIntentRank, score: number): number {
  return rank * PATH_INTENT_SCORE.rankUnit + score;
}

function compareRankedMatches<T>(
  left: RankedPathMatch<T>,
  right: RankedPathMatch<T>,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.path.length !== right.path.length) {
    return left.path.length - right.path.length;
  }
  if (left.path < right.path) {
    return -1;
  }
  if (left.path > right.path) {
    return 1;
  }
  return 0;
}

function scanPathSegmentBounds(path: string): number {
  let segCount = 0;
  let segStart = 0;
  for (let i = 0; i <= path.length; i += 1) {
    if (i === path.length || path.charCodeAt(i) === SLASH_CODE) {
      ensureSegmentBoundsCapacity((segCount + 1) * 2);
      segmentBounds[segCount * 2] = segStart;
      segmentBounds[segCount * 2 + 1] = i;
      segCount += 1;
      segStart = i + 1;
    }
  }
  return segCount;
}

function getPrefixPositions(length: number): number[] {
  const positions = new Array<number>(length);
  for (let index = 0; index < length; index += 1) {
    positions[index] = index;
  }
  return positions;
}

function getDirectorySegmentPrefixPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
): RankedPathMatch<T>[] {
  if (query.length < IMPLICIT_DIRECTORY_QUERY_MIN_LENGTH) {
    return [];
  }
  const pattern = preparePattern(query, "smart-case");
  const qLen = query.length;
  const results: RankedPathMatch<T>[] = [];

  for (const item of items) {
    const path = item.path;
    const segCount = scanPathSegmentBounds(path);
    if (segCount <= 1) continue;

    let bestScore = -1;
    let bestStart = 0;
    for (let segIdx = 0; segIdx < segCount - 1; segIdx += 1) {
      const segStart = segmentBounds[segIdx * 2]!;
      const segEnd = segmentBounds[segIdx * 2 + 1]!;
      const segLen = segEnd - segStart;
      if (
        !startsWithSliceCase(
          path,
          segStart,
          segEnd,
          pattern.caseSensitive ? pattern.raw : pattern.lower,
          pattern.caseSensitive,
          pattern.isAscii,
        )
      ) {
        continue;
      }

      let score =
        segLen === qLen
          ? PATH_INTENT_SCORE.directorySegmentExact
          : PATH_INTENT_SCORE.directorySegmentPrefix -
            Math.max(segLen - qLen, 0);
      if (segStart === 0) {
        score += PATH_INTENT_SCORE.rootDirectorySegment;
      }

      if (
        bestScore === -1 ||
        score > bestScore ||
        (score === bestScore && segStart < bestStart)
      ) {
        bestScore = score;
        bestStart = segStart;
      }
    }

    if (bestScore !== -1) {
      const positions = new Array<number>(qLen);
      for (let i = 0; i < qLen; i += 1) {
        positions[i] = bestStart + i;
      }
      results.push({
        item: item.item,
        path,
        positions,
        score: getRankedScore(PathIntentRank.DirectorySegmentPrefix, bestScore),
        start: bestStart,
      });
    }
  }
  return results;
}

function pushTopKPath<T>(
  heap: RankedPathMatch<T>[],
  candidate: RankedPathMatch<T>,
  limit: number,
): void {
  for (let i = 0; i < heap.length; i += 1) {
    if (heap[i]!.item === candidate.item) {
      if (compareRankedMatches(candidate, heap[i]!) < 0) {
        heap[i] = candidate;
        heap.sort(compareRankedMatches);
        heap.reverse();
      }
      return;
    }
  }
  if (heap.length < limit) {
    heap.push(candidate);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (compareRankedMatches(heap[idx]!, heap[parent]!) > 0) {
        const tmp = heap[parent]!;
        heap[parent] = heap[idx]!;
        heap[idx] = tmp;
        idx = parent;
      } else {
        break;
      }
    }
    return;
  }

  if (compareRankedMatches(candidate, heap[0]!) >= 0) {
    return;
  }

  heap[0] = candidate;
  let idx = 0;
  const len = heap.length;
  for (;;) {
    const left = idx * 2 + 1;
    const right = left + 1;
    let worst = idx;
    if (left < len && compareRankedMatches(heap[left]!, heap[worst]!) > 0) {
      worst = left;
    }
    if (right < len && compareRankedMatches(heap[right]!, heap[worst]!) > 0) {
      worst = right;
    }
    if (worst === idx) break;
    const tmp = heap[idx]!;
    heap[idx] = heap[worst]!;
    heap[worst] = tmp;
    idx = worst;
  }
}

function getExactDirectoryPrefixPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  limit: number,
): RankedPathMatch<T>[] {
  const queryParts = getPathQueryParts(query);
  if (!queryParts.directoryPrefix) {
    return [];
  }
  const prefixPattern = preparePattern(
    queryParts.directoryPrefix,
    "smart-case",
  );
  const prefixComparable = prefixPattern.caseSensitive
    ? prefixPattern.raw
    : prefixPattern.lower;
  const prefixLen = queryParts.directoryPrefix.length;
  const hasLeafQuery = queryParts.leafQuery.length > 0;
  const leafPattern = hasLeafQuery
    ? preparePattern(queryParts.leafQuery, "smart-case")
    : null;
  const useHeap = limit < items.length;
  const matches: RankedPathMatch<T>[] = [];

  for (const item of items) {
    const path = item.path;
    if (
      !startsWithSliceCase(
        path,
        0,
        path.length,
        prefixComparable,
        prefixPattern.caseSensitive,
        prefixPattern.isAscii,
      )
    ) {
      continue;
    }

    if (!hasLeafQuery) {
      const candidate: RankedPathMatch<T> = {
        item: item.item,
        path,
        positions: getPrefixPositions(prefixLen),
        score: getRankedScore(PathIntentRank.ExactDirectoryPrefix, 0),
        start: 0,
      };
      if (useHeap) {
        pushTopKPath(matches, candidate, limit);
      } else {
        matches.push(candidate);
      }
      continue;
    }

    const asciiState = computeAsciiFuzzyScore(
      path,
      prefixLen,
      path.length,
      leafPattern!,
    );
    if (asciiState === null) continue;

    const minScore =
      useHeap && matches.length >= limit
        ? matches[0]!.score
        : Number.NEGATIVE_INFINITY;

    let tailScore: number;
    let tailPositions: number[];
    if (asciiState === NON_ASCII_SENTINEL) {
      const fallback = matchWithFzfFallback(
        path.slice(prefixLen),
        leafPattern!,
        prefixLen,
      );
      if (fallback === null) continue;
      tailScore = fallback.score;
      tailPositions = fallback.positions;
    } else {
      tailScore = asciiState.score;
      const totalScore = getRankedScore(
        PathIntentRank.ExactDirectoryPrefix,
        tailScore +
          getPathRelevanceBonusRange(
            path,
            prefixLen,
            path.length,
            leafPattern!,
          ),
      );
      if (totalScore < minScore) continue;
      tailPositions = backtrackAsciiPositions(
        asciiState,
        prefixLen,
        true,
      ).positions;
      const positions = new Array<number>(prefixLen + tailPositions.length);
      for (let i = 0; i < prefixLen; i += 1) {
        positions[i] = i;
      }
      for (let i = 0; i < tailPositions.length; i += 1) {
        positions[prefixLen + i] = tailPositions[i]!;
      }
      const candidate: RankedPathMatch<T> = {
        item: item.item,
        path,
        positions,
        score: totalScore,
        start: 0,
      };
      if (useHeap) {
        pushTopKPath(matches, candidate, limit);
      } else {
        matches.push(candidate);
      }
      continue;
    }

    const totalScore = getRankedScore(
      PathIntentRank.ExactDirectoryPrefix,
      tailScore +
        getPathRelevanceBonusRange(path, prefixLen, path.length, leafPattern!),
    );
    if (totalScore < minScore) continue;

    const positions = new Array<number>(prefixLen + tailPositions.length);
    for (let i = 0; i < prefixLen; i += 1) {
      positions[i] = i;
    }
    for (let i = 0; i < tailPositions.length; i += 1) {
      positions[prefixLen + i] = tailPositions[i]!;
    }

    const candidate: RankedPathMatch<T> = {
      item: item.item,
      path,
      positions,
      score: totalScore,
      start: 0,
    };
    if (useHeap) {
      pushTopKPath(matches, candidate, limit);
    } else {
      matches.push(candidate);
    }
  }

  return useHeap
    ? matches.sort(compareRankedMatches)
    : mergeRankedMatches(matches);
}

const structuredMatchedSegIndices = new Int32Array(
  STRUCTURED_QUERY_SEGMENT_MAX_COUNT,
);
const structuredMatchedStarts = new Int32Array(
  STRUCTURED_QUERY_SEGMENT_MAX_COUNT,
);
const structuredMatchedScores = new Int32Array(
  STRUCTURED_QUERY_SEGMENT_MAX_COUNT,
);

function selectBestSegmentScoreOnly(
  path: string,
  segCount: number,
  startSegmentIndex: number,
  skipFileName: boolean,
  pattern: PreparedPattern,
): { segmentIndex: number; score: number; startInPath: number } | null {
  const endSegment = skipFileName ? segCount - 1 : segCount;
  if (startSegmentIndex >= endSegment) {
    return null;
  }

  let bestSegmentIndex = -1;
  let bestScore = -1;
  let bestStartInSeg = 0;
  let bestSegLen = 0;

  for (let segIdx = startSegmentIndex; segIdx < endSegment; segIdx += 1) {
    const segStart = segmentBounds[segIdx * 2]!;
    const segEnd = segmentBounds[segIdx * 2 + 1]!;
    const segLen = segEnd - segStart;

    const asciiState = computeAsciiFuzzyScore(path, segStart, segEnd, pattern);
    if (asciiState === null) continue;

    let matchScore: number;
    let matchStart: number;
    if (asciiState === NON_ASCII_SENTINEL) {
      const fallback = matchWithFzfFallback(
        path.slice(segStart, segEnd),
        pattern,
        segStart,
      );
      if (fallback === null) continue;
      matchScore = fallback.score;
      matchStart = fallback.start;
    } else {
      matchScore = asciiState.score;
      if (bestSegmentIndex !== -1 && matchScore < bestScore) {
        continue;
      }
      matchStart = backtrackAsciiPositions(asciiState, segStart, false).start;
    }

    if (
      bestSegmentIndex === -1 ||
      matchScore > bestScore ||
      (matchScore === bestScore &&
        (matchStart < bestStartInSeg ||
          (matchStart === bestStartInSeg && segLen < bestSegLen)))
    ) {
      bestSegmentIndex = segIdx;
      bestScore = matchScore;
      bestStartInSeg = matchStart;
      bestSegLen = segLen;
    }
  }

  if (bestSegmentIndex === -1) {
    return null;
  }

  return {
    segmentIndex: bestSegmentIndex,
    score: bestScore,
    startInPath: segmentBounds[bestSegmentIndex * 2]! + bestStartInSeg,
  };
}

function getStructuredPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  limit: number,
): RankedPathMatch<T>[] {
  const querySegments = query
    .split("/")
    .filter((segment) => segment.length > 0);
  if (
    querySegments.length === 0 ||
    querySegments.length > STRUCTURED_QUERY_SEGMENT_MAX_COUNT
  ) {
    return [];
  }

  const trailingSlash = query.endsWith("/");
  const segmentPatterns = querySegments.map((segment) =>
    preparePattern(segment, "smart-case"),
  );
  const lastQueryIdx = querySegments.length - 1;
  const lastPattern = segmentPatterns[lastQueryIdx]!;
  const lastQueryLen = querySegments[lastQueryIdx]!.length;
  let maxAllSegmentsScore = 0;
  for (let qIdx = 0; qIdx < querySegments.length; qIdx += 1) {
    maxAllSegmentsScore +=
      24 * querySegments[qIdx]!.length +
      8 +
      PATH_INTENT_SCORE.consecutiveSegment;
  }
  const maxWithoutLeafScore = getRankedScore(
    PathIntentRank.StructuredPath,
    maxAllSegmentsScore,
  );
  const maxLeafFzfScore = 24 * lastQueryLen + 8;
  const useHeap = limit < items.length;
  const matches: RankedPathMatch<T>[] = [];

  for (const item of items) {
    const path = item.path;
    let precomputedLeafScore: number | null | undefined;
    if (useHeap && matches.length >= limit) {
      const worstScore = matches[0]!.score;
      if (maxWithoutLeafScore < worstScore) {
        const lastSlash = path.lastIndexOf("/");
        const leafStart = lastSlash + 1;
        const leafLen = path.length - leafStart;
        const leafPenalty = Math.max(leafLen - lastQueryLen, 0);
        const maxWithLeafScore =
          maxWithoutLeafScore +
          PATH_INTENT_SCORE.leafSegment +
          maxLeafFzfScore -
          leafPenalty;
        if (maxWithLeafScore < worstScore) {
          continue;
        }
        const leafAscii = computeAsciiFuzzyScore(
          path,
          leafStart,
          path.length,
          lastPattern,
        );
        if (leafAscii === null) {
          continue;
        }
        if (leafAscii === NON_ASCII_SENTINEL) {
          const fallback = matchWithFzfFallback(
            path.slice(leafStart),
            lastPattern,
            leafStart,
          );
          if (fallback === null) continue;
          precomputedLeafScore = fallback.score;
        } else {
          precomputedLeafScore = leafAscii.score;
        }
        if (
          maxWithoutLeafScore +
            PATH_INTENT_SCORE.leafSegment +
            precomputedLeafScore -
            leafPenalty <
          worstScore
        ) {
          continue;
        }
      }
    }

    const segCount = scanPathSegmentBounds(path);
    let score = 0;
    let firstMatchStart = -1;
    let nextSegmentIndex = 0;
    let matchedAll = true;

    for (let qIdx = 0; qIdx < segmentPatterns.length; qIdx += 1) {
      const segMatch = selectBestSegmentScoreOnly(
        path,
        segCount,
        nextSegmentIndex,
        trailingSlash && qIdx === lastQueryIdx,
        segmentPatterns[qIdx]!,
      );
      if (segMatch === null) {
        matchedAll = false;
        break;
      }

      structuredMatchedSegIndices[qIdx] = segMatch.segmentIndex;
      structuredMatchedStarts[qIdx] = segMatch.startInPath;
      structuredMatchedScores[qIdx] = segMatch.score;
      if (firstMatchStart === -1 || segMatch.startInPath < firstMatchStart) {
        firstMatchStart = segMatch.startInPath;
      }
      score += segMatch.score;
      if (segMatch.segmentIndex === nextSegmentIndex) {
        score += PATH_INTENT_SCORE.consecutiveSegment;
      }
      nextSegmentIndex = segMatch.segmentIndex + 1;
    }

    if (!matchedAll) continue;

    if (segCount > 0) {
      const leafSegIdx = segCount - 1;
      const leafStart = segmentBounds[leafSegIdx * 2]!;
      const leafEnd = segmentBounds[leafSegIdx * 2 + 1]!;
      const leafLen = leafEnd - leafStart;
      let leafScore: number | null = null;
      if (precomputedLeafScore !== undefined) {
        leafScore = precomputedLeafScore;
      } else if (
        !trailingSlash &&
        structuredMatchedSegIndices[lastQueryIdx] === leafSegIdx
      ) {
        leafScore = structuredMatchedScores[lastQueryIdx]!;
      } else {
        const leafAscii = computeAsciiFuzzyScore(
          path,
          leafStart,
          leafEnd,
          lastPattern,
        );
        if (leafAscii === NON_ASCII_SENTINEL) {
          const fallback = matchWithFzfFallback(
            path.slice(leafStart, leafEnd),
            lastPattern,
            leafStart,
          );
          if (fallback !== null) leafScore = fallback.score;
        } else if (leafAscii !== null) {
          leafScore = leafAscii.score;
        }
      }
      if (leafScore !== null) {
        score +=
          PATH_INTENT_SCORE.leafSegment +
          leafScore -
          Math.max(leafLen - lastQueryLen, 0);
      }
    }

    const totalScore = getRankedScore(PathIntentRank.StructuredPath, score);
    const start = firstMatchStart === -1 ? 0 : firstMatchStart;
    if (useHeap && matches.length >= limit) {
      const worst = matches[0]!;
      if (
        totalScore < worst.score ||
        (totalScore === worst.score &&
          (start > worst.start ||
            (start === worst.start &&
              (path.length > worst.path.length ||
                (path.length === worst.path.length && path >= worst.path)))))
      ) {
        continue;
      }
    }

    const positions: number[] = [];
    for (let qIdx = 0; qIdx < segmentPatterns.length; qIdx += 1) {
      const segIdx = structuredMatchedSegIndices[qIdx]!;
      const segStart = segmentBounds[segIdx * 2]!;
      const segEnd = segmentBounds[segIdx * 2 + 1]!;
      const match = matchSlice(
        path,
        segStart,
        segEnd,
        segmentPatterns[qIdx]!,
        segStart,
        true,
      );
      if (match !== null) {
        for (let i = 0; i < match.positions.length; i += 1) {
          positions.push(match.positions[i]!);
        }
      }
    }

    const candidate: RankedPathMatch<T> = {
      item: item.item,
      path,
      positions,
      score: totalScore,
      start,
    };
    if (useHeap) {
      pushTopKPath(matches, candidate, limit);
    } else {
      matches.push(candidate);
    }
  }

  return useHeap
    ? matches.sort(compareRankedMatches)
    : mergeRankedMatches(matches);
}

function isOnlyPathSeparators(query: string): boolean {
  return query.length > 0 && query.split("/").every((segment) => !segment);
}

function getPlainFzfMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  pattern: PreparedPattern,
  relevanceBonus: number,
): RankedPathMatch<T>[] {
  const results: RankedPathMatch<T>[] = [];
  for (const item of items) {
    const match = matchSlice(item.path, 0, item.path.length, pattern, 0, true);
    if (match === null) continue;
    results.push({
      item: item.item,
      path: item.path,
      positions: match.positions,
      score:
        getRankedScore(PathIntentRank.PlainFzf, match.score) + relevanceBonus,
      start: match.start,
    });
  }
  return results;
}

function getMaxFzfScore(query: string): number {
  return query.length * FZF_MAX_SCORE_PER_QUERY_CHAR;
}

function getMaxStructuredPathScore(query: string): number {
  return getRankedScore(
    PathIntentRank.StructuredPath,
    2 * getMaxFzfScore(query) +
      STRUCTURED_QUERY_SEGMENT_MAX_COUNT *
        PATH_INTENT_SCORE.consecutiveSegment +
      PATH_INTENT_SCORE.leafSegment,
  );
}

function isRankedAboveScore<T>(
  matches: readonly RankedPathMatch<T>[],
  limit: number,
  score: number,
): boolean {
  const limitMatch = matches[limit - 1];
  return limitMatch !== undefined && limitMatch.score > score;
}

const PLAIN_RELEVANCE_STATIC_MAX =
  PATH_RELEVANCE_SCORE.baseNameContains +
  PATH_RELEVANCE_SCORE.baseNameSubsequence +
  PATH_RELEVANCE_SCORE.pathContains;

function rankWithPlainQueryMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  limit: number,
  higherTierMatches: readonly RankedPathMatch<T>[],
): RankedPathMatch<T>[] {
  const pattern = preparePattern(query, "smart-case");
  const maxFzfScore = getMaxFzfScore(query);
  let topMatches = mergeRankedMatches(higherTierMatches).slice(0, limit);
  const queryLen = Math.max(query.length, 1);
  const initialThreshold =
    topMatches.length >= limit
      ? topMatches[limit - 1]!.score
      : Number.NEGATIVE_INFINITY;

  const candidates: Array<{
    item: NormalizedPathItem<T>;
    relevanceBonus: number;
  }> = [];
  for (const item of items) {
    if (initialThreshold > Number.NEGATIVE_INFINITY) {
      const upperBound =
        PLAIN_RELEVANCE_STATIC_MAX +
        Math.floor(item.path.length / queryLen) *
          PATH_RELEVANCE_SCORE.repeatedPathHit +
        maxFzfScore;
      if (upperBound < initialThreshold) {
        continue;
      }
    }
    const relevanceBonus = getPathRelevanceBonusRange(
      item.path,
      0,
      item.path.length,
      pattern,
    );
    if (relevanceBonus + maxFzfScore < initialThreshold) {
      continue;
    }
    candidates.push({ item, relevanceBonus });
  }

  if (candidates.length === 0) {
    return topMatches;
  }

  candidates.sort((left, right) => right.relevanceBonus - left.relevanceBonus);

  let groupStart = 0;
  while (groupStart < candidates.length) {
    const { relevanceBonus } = candidates[groupStart]!;
    if (isRankedAboveScore(topMatches, limit, relevanceBonus + maxFzfScore)) {
      break;
    }
    let groupEnd = groupStart + 1;
    while (
      groupEnd < candidates.length &&
      candidates[groupEnd]!.relevanceBonus === relevanceBonus
    ) {
      groupEnd += 1;
    }
    const groupItems: NormalizedPathItem<T>[] = [];
    for (let i = groupStart; i < groupEnd; i += 1) {
      groupItems.push(candidates[i]!.item);
    }
    const groupMatches = getPlainFzfMatches(
      groupItems,
      pattern,
      relevanceBonus,
    );
    topMatches = mergeRankedMatches(groupMatches.concat(topMatches)).slice(
      0,
      limit,
    );
    groupStart = groupEnd;
  }

  return topMatches;
}

function rankPathQueryMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  limit: number,
): RankedPathMatch<T>[] {
  if (isOnlyPathSeparators(query)) {
    return [];
  }

  if (query.includes("/")) {
    const exactPrefixMatches = getExactDirectoryPrefixPathMatches(
      items,
      query,
      limit,
    );
    if (exactPrefixMatches.length > 0 && query.endsWith("/")) {
      return exactPrefixMatches;
    }

    if (exactPrefixMatches.length > 0) {
      if (
        isRankedAboveScore(
          exactPrefixMatches,
          limit,
          getMaxStructuredPathScore(query),
        )
      ) {
        return exactPrefixMatches;
      }
      return mergeRankedMatches(
        exactPrefixMatches.concat(
          getStructuredPathMatches(items, query, limit),
        ),
      );
    }

    return rankWithPlainQueryMatches(
      items,
      query,
      limit,
      getStructuredPathMatches(items, query, limit),
    );
  }

  return rankWithPlainQueryMatches(
    items,
    query,
    limit,
    getDirectorySegmentPrefixPathMatches(items, query),
  );
}

function mergeRankedMatches<T>(
  matches: readonly RankedPathMatch<T>[],
): RankedPathMatch<T>[] {
  const matchesByItem = new Map<T, RankedPathMatch<T>>();

  for (const match of matches) {
    const existing = matchesByItem.get(match.item);
    if (!existing || compareRankedMatches(match, existing) < 0) {
      matchesByItem.set(match.item, match);
    }
  }

  return [...matchesByItem.values()].sort(compareRankedMatches);
}

function rankedMatchesToFuzzyMatches<T>(
  matches: readonly FuzzyMatch<T>[],
  limit: number,
): FuzzyMatch<T>[] {
  return matches.slice(0, limit).map((match) => ({
    item: match.item,
    score: match.score,
    positions: match.positions,
  }));
}

function getAsciiTextRelevanceBonus(
  text: string,
  pattern: PreparedPattern,
  firstMatchPos: number,
): number {
  const m = pattern.codes.length;
  const n = text.length;
  if (n === m) {
    return TEXT_RELEVANCE_SCORE.exact;
  }
  if (firstMatchPos === 0) {
    let isPrefix = true;
    for (let i = 1; i < m; i += 1) {
      if (asciiLowerCode(text.charCodeAt(i)) !== pattern.codes[i]!) {
        isPrefix = false;
        break;
      }
    }
    if (isPrefix) {
      return TEXT_RELEVANCE_SCORE.prefix;
    }
  }
  if (m === 1) {
    return TEXT_RELEVANCE_SCORE.contains;
  }
  if (indexOfAsciiCase(text, firstMatchPos, n, pattern.codes, false) !== -1) {
    return TEXT_RELEVANCE_SCORE.contains;
  }
  return TEXT_RELEVANCE_SCORE.subsequence;
}

function getTextRelevanceBonus(text: string, query: string): number {
  const comparable = getCaseInsensitiveComparableValues(query, text);

  if (comparable.value === comparable.query) {
    return TEXT_RELEVANCE_SCORE.exact;
  }
  if (comparable.value.startsWith(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.prefix;
  }
  if (comparable.value.includes(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.contains;
  }
  if (isSubsequence(comparable.query, comparable.value)) {
    return TEXT_RELEVANCE_SCORE.subsequence;
  }

  return 0;
}

function getTextCandidates<T>(
  items: readonly T[],
  getText: FuzzyTextGetter<T>,
  getAliases: FuzzyTextAliasesGetter<T> | undefined,
): NormalizedTextCandidate<T>[] {
  const candidates: NormalizedTextCandidate<T>[] = [];
  let itemIndex = 0;
  for (const item of items) {
    const text = getText(item);
    if (text.length > 0) {
      candidates.push({
        item,
        itemIndex,
        text,
        textIndex: 0,
        isAlias: false,
      });
    }
    const aliases = getAliases?.(item) ?? [];
    let aliasIndex = 0;
    for (const alias of aliases) {
      if (alias.length > 0) {
        candidates.push({
          item,
          itemIndex,
          text: alias,
          textIndex: aliasIndex + 1,
          isAlias: true,
        });
      }
      aliasIndex += 1;
    }
    itemIndex += 1;
  }
  return candidates;
}

function compareRankedTextMatches<T>(
  left: RankedTextMatch<T>,
  right: RankedTextMatch<T>,
  compareTies?: FuzzyTieComparator<T>,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  if (compareTies !== undefined) {
    const tieDiff = compareTies(left.item, right.item);
    if (tieDiff !== 0) {
      return tieDiff;
    }
  }
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.textIndex !== right.textIndex) {
    return left.textIndex - right.textIndex;
  }
  if (left.text.length !== right.text.length) {
    return left.text.length - right.text.length;
  }
  if (left.text < right.text) {
    return -1;
  }
  if (left.text > right.text) {
    return 1;
  }
  return left.itemIndex - right.itemIndex;
}

function scoreSingleTextCandidate<T>(
  item: T,
  itemIndex: number,
  text: string,
  textIndex: number,
  isAlias: boolean,
  pattern: PreparedPattern,
  minAcceptedScore: number,
): RankedTextMatch<T> | null {
  if (text.length === 0) return null;
  const primaryBonus = isAlias ? 0 : PRIMARY_TEXT_SCORE;
  if (pattern.isAscii && minAcceptedScore > Number.NEGATIVE_INFINITY) {
    const m = pattern.codes.length;
    const maxFzfScore = 24 * m + 8;
    const requiredRelevance = minAcceptedScore - primaryBonus - maxFzfScore;
    if (requiredRelevance > TEXT_RELEVANCE_SCORE.exact) {
      return null;
    }
    if (requiredRelevance > TEXT_RELEVANCE_SCORE.contains) {
      if (text.length < m) return null;
      const firstRaw = text.charCodeAt(0);
      if (firstRaw <= MAX_ASCII_CODE) {
        if (asciiLowerCode(firstRaw) !== pattern.codes[0]!) {
          return null;
        }
        for (let i = 1; i < m; i += 1) {
          const c = text.charCodeAt(i);
          if (c > MAX_ASCII_CODE) break;
          if (asciiLowerCode(c) !== pattern.codes[i]!) {
            return null;
          }
        }
      }
    } else if (requiredRelevance > TEXT_RELEVANCE_SCORE.subsequence) {
      if (text.length < m) return null;
      let asciiOnly = true;
      for (let i = 0; i < text.length; i += 1) {
        if (text.charCodeAt(i) > MAX_ASCII_CODE) {
          asciiOnly = false;
          break;
        }
      }
      if (
        asciiOnly &&
        indexOfAsciiCase(text, 0, text.length, pattern.codes, false) === -1
      ) {
        return null;
      }
    }
  }
  const asciiState = computeAsciiFuzzyScore(text, 0, text.length, pattern);
  if (asciiState === null) {
    return null;
  }
  if (asciiState === NON_ASCII_SENTINEL) {
    const fallback = matchWithFzfFallback(text, pattern, 0);
    if (fallback === null) return null;
    const score =
      fallback.score + getTextRelevanceBonus(text, pattern.raw) + primaryBonus;
    if (score < minAcceptedScore) return null;
    return {
      item,
      itemIndex,
      text,
      textIndex,
      positions: fallback.positions,
      score,
      start: fallback.start,
    };
  }
  const relevanceBonus = asciiState.hasNormalizedLatin
    ? getTextRelevanceBonus(text, pattern.raw)
    : getAsciiTextRelevanceBonus(text, pattern, asciiState.f0);
  const score = asciiState.score + relevanceBonus + primaryBonus;
  if (score < minAcceptedScore) {
    return null;
  }
  const { start, positions } = backtrackAsciiPositions(asciiState, 0, true);
  return {
    item,
    itemIndex,
    text,
    textIndex,
    positions,
    score,
    start,
  };
}

function pushTopK<T>(
  heap: RankedTextMatch<T>[],
  candidate: RankedTextMatch<T>,
  limit: number,
  compare: (left: RankedTextMatch<T>, right: RankedTextMatch<T>) => number,
): void {
  if (heap.length < limit) {
    heap.push(candidate);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (compare(heap[idx]!, heap[parent]!) > 0) {
        const tmp = heap[parent]!;
        heap[parent] = heap[idx]!;
        heap[idx] = tmp;
        idx = parent;
      } else {
        break;
      }
    }
    return;
  }

  if (compare(candidate, heap[0]!) >= 0) {
    return;
  }

  heap[0] = candidate;
  let idx = 0;
  const len = heap.length;
  for (;;) {
    const left = idx * 2 + 1;
    const right = left + 1;
    let worst = idx;
    if (left < len && compare(heap[left]!, heap[worst]!) > 0) {
      worst = left;
    }
    if (right < len && compare(heap[right]!, heap[worst]!) > 0) {
      worst = right;
    }
    if (worst === idx) break;
    const tmp = heap[idx]!;
    heap[idx] = heap[worst]!;
    heap[worst] = tmp;
    idx = worst;
  }
}

function rankTextItems<T>(
  items: readonly T[],
  query: string,
  getText: FuzzyTextGetter<T>,
  getAliases: FuzzyTextAliasesGetter<T> | undefined,
  limit: number,
  compareTies: FuzzyTieComparator<T> | undefined,
): RankedTextMatch<T>[] {
  const pattern = preparePattern(query, "case-insensitive");
  const useBoundedHeap = limit < items.length;
  const compare = (left: RankedTextMatch<T>, right: RankedTextMatch<T>) =>
    compareRankedTextMatches(left, right, compareTies);
  const matches: RankedTextMatch<T>[] = [];

  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex]!;
    const minAcceptedScore =
      useBoundedHeap && matches.length >= limit
        ? matches[0]!.score
        : Number.NEGATIVE_INFINITY;

    let bestForItem: RankedTextMatch<T> | null = scoreSingleTextCandidate(
      item,
      itemIndex,
      getText(item),
      0,
      false,
      pattern,
      minAcceptedScore,
    );

    if (
      bestForItem === null &&
      getAliases !== undefined &&
      minAcceptedScore < PRIMARY_TEXT_SCORE
    ) {
      const aliases = getAliases(item);
      for (let aliasIndex = 0; aliasIndex < aliases.length; aliasIndex += 1) {
        const aliasMinScore: number =
          bestForItem !== null
            ? Math.max(minAcceptedScore, bestForItem.score)
            : minAcceptedScore;
        const aliasMatch: RankedTextMatch<T> | null = scoreSingleTextCandidate(
          item,
          itemIndex,
          aliases[aliasIndex]!,
          aliasIndex + 1,
          true,
          pattern,
          aliasMinScore,
        );
        if (
          aliasMatch !== null &&
          (bestForItem === null || compare(aliasMatch, bestForItem) < 0)
        ) {
          bestForItem = aliasMatch;
        }
      }
    }

    if (bestForItem === null) continue;

    if (useBoundedHeap) {
      pushTopK(matches, bestForItem, limit, compare);
    } else {
      matches.push(bestForItem);
    }
  }

  return matches.sort(compare);
}

function rankTextQueryMatches<T>(
  candidates: readonly NormalizedTextCandidate<T>[],
  query: string,
): RankedTextMatch<T>[] {
  const pattern = preparePattern(query, "case-insensitive");
  const matches: RankedTextMatch<T>[] = [];
  for (const candidate of candidates) {
    const match = scoreSingleTextCandidate(
      candidate.item,
      candidate.itemIndex,
      candidate.text,
      candidate.textIndex,
      candidate.isAlias,
      pattern,
      Number.NEGATIVE_INFINITY,
    );
    if (match !== null) {
      matches.push(match);
    }
  }
  return matches.sort((left, right) => compareRankedTextMatches(left, right));
}

function mergeRankedTextMatches<T>(
  matches: readonly RankedTextMatch<T>[],
): RankedTextMatch<T>[] {
  const matchesByItemIndex = new Map<number, RankedTextMatch<T>>();

  for (const match of matches) {
    const existing = matchesByItemIndex.get(match.itemIndex);
    if (!existing || compareRankedTextMatches(match, existing) < 0) {
      matchesByItemIndex.set(match.itemIndex, match);
    }
  }

  return [...matchesByItemIndex.values()].sort((left, right) =>
    compareRankedTextMatches(left, right),
  );
}

function getPathCandidateNeedle(query: string): string | null {
  const needle = query.replaceAll("/", "").toLowerCase();
  if (needle.length === 0 || !isAscii(needle)) {
    return null;
  }
  return needle;
}

function mayContainPathCandidateNeedle(needle: string, path: string): boolean {
  let needleIndex = 0;
  for (
    let pathIndex = 0;
    pathIndex < path.length && needleIndex < needle.length;
    pathIndex += 1
  ) {
    let code = path.charCodeAt(pathIndex);
    if (code > MAX_ASCII_CODE) {
      return true;
    }
    if (code >= UPPERCASE_A_CODE && code <= UPPERCASE_Z_CODE) {
      code += ASCII_CASE_OFFSET;
    }
    if (code === needle.charCodeAt(needleIndex)) {
      needleIndex += 1;
    }
  }
  return needleIndex === needle.length;
}

export function fuzzyMatchPaths<T>(
  args: FuzzyMatchPathsArgs<T>,
): FuzzyMatch<T>[] {
  if (args.limit <= 0) {
    return [];
  }

  if (!args.query) {
    return args.items.slice(0, args.limit).map((item) => ({
      item,
      score: 0,
      positions: [],
    }));
  }

  const pathQuery = args.query.replaceAll("\\", "/");
  const normalizedQuery = /[A-Z]/.test(pathQuery)
    ? pathQuery
    : pathQuery.toLowerCase();
  if (normalizedQuery.length > FUZZY_MATCH_QUERY_MAX_LENGTH) {
    return [];
  }

  const candidateNeedle = getPathCandidateNeedle(normalizedQuery);
  const normalizedItems: NormalizedPathItem<T>[] = [];
  for (const item of args.items) {
    const rawPath = args.getPath(item);
    const path = rawPath.includes("\\")
      ? rawPath.replaceAll("\\", "/")
      : rawPath;
    if (
      candidateNeedle === null ||
      mayContainPathCandidateNeedle(candidateNeedle, path)
    ) {
      normalizedItems.push({ item, path });
    }
  }

  return rankedMatchesToFuzzyMatches(
    rankPathQueryMatches(normalizedItems, normalizedQuery, args.limit),
    args.limit,
  );
}

export function fuzzyMatchText<T>(
  args: FuzzyMatchTextArgs<T>,
): FuzzyMatch<T>[] {
  if (args.limit <= 0) {
    return [];
  }

  const query = args.query.trim();
  if (!query) {
    return args.items.slice(0, args.limit).map((item) => ({
      item,
      score: 0,
      positions: [],
    }));
  }

  if (query.length > FUZZY_MATCH_QUERY_MAX_LENGTH) {
    return [];
  }

  return rankedMatchesToFuzzyMatches(
    rankTextItems(
      args.items,
      query,
      args.getText,
      args.getAliases,
      args.limit,
      args.compareTies,
    ),
    args.limit,
  );
}

interface SearchPickerOptionsArgs<T> {
  options: readonly T[];
  query: string;
  getLabel: (option: T) => string;
  getAliases?: (option: T) => readonly string[];
}

interface PickerTermMatch {
  score: number;
  typoCount: number;
}

function isWithinOnePickerEdit(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;

  let index = 0;
  while (index < left.length && left[index] === right[index]) index += 1;

  if (left.length !== right.length) {
    const [longer, shorter] =
      left.length > right.length ? [left, right] : [right, left];
    return longer.slice(index + 1) === shorter.slice(index);
  }

  return (
    left.slice(index + 1) === right.slice(index + 1) ||
    (left[index] === right[index + 1] &&
      left[index + 1] === right[index] &&
      left.slice(index + 2) === right.slice(index + 2))
  );
}

function rankPickerTermMatches<T>(
  candidates: readonly NormalizedTextCandidate<T>[],
  term: string,
): Map<number, PickerTermMatch> {
  const matches = new Map<number, PickerTermMatch>();
  for (const match of mergeRankedTextMatches(
    rankTextQueryMatches(candidates, term),
  )) {
    matches.set(match.itemIndex, { score: match.score, typoCount: 0 });
  }

  if (/^\p{L}{5,}$/u.test(term)) {
    for (const { itemIndex, text } of candidates) {
      if (matches.has(itemIndex)) continue;
      const words = text.toLowerCase().match(/\p{L}+/gu);
      if (words?.some((word) => isWithinOnePickerEdit(word, term))) {
        matches.set(itemIndex, { score: 0, typoCount: 1 });
      }
    }
  }
  return matches;
}

export function searchPickerOptions<T>({
  options,
  query,
  getLabel,
  getAliases,
}: SearchPickerOptionsArgs<T>): readonly T[] {
  const normalizedQuery = query.trim();
  if (normalizedQuery.length === 0) {
    return options;
  }
  if (
    options.length === 0 ||
    normalizedQuery.length > FUZZY_MATCH_QUERY_MAX_LENGTH
  ) {
    return [];
  }

  const terms = [...new Set(normalizedQuery.toLowerCase().split(/\s+/u))];
  const candidates = getTextCandidates(options, getLabel, getAliases);
  const matches = rankPickerTermMatches(candidates, terms[0]!);
  if (terms.length === 1) {
    return [...matches.keys()].map((index) => options[index]!);
  }

  for (const term of terms.slice(1)) {
    if (matches.size === 0) return [];
    const termMatches = rankPickerTermMatches(
      candidates.filter(({ itemIndex }) => matches.has(itemIndex)),
      term,
    );
    for (const [index, match] of matches) {
      const next = termMatches.get(index);
      if (next) {
        match.score += next.score;
        match.typoCount += next.typoCount;
      } else {
        matches.delete(index);
      }
    }
  }

  return [...matches]
    .sort(
      ([leftIndex, left], [rightIndex, right]) =>
        left.typoCount - right.typoCount ||
        right.score - left.score ||
        leftIndex - rightIndex,
    )
    .map(([index]) => options[index]!);
}
