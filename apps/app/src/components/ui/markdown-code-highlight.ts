import { highlight, type LanguageName } from "sugar-high";
import { lang } from "sugar-high/lang";

const EXTRA_LANGUAGE_ALIASES: Record<string, LanguageName> = {
  console: "shell",
  shellscript: "shell",
  h: "c",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  less: "css",
};

const HIGHLIGHT_CACHE_MAX_ENTRIES = 128;
const HIGHLIGHT_CACHE_MAX_CHARS = 4_000_000;
const HIGHLIGHT_CACHE_MAX_CODE_LENGTH = 128_000;
const STREAMING_PREFIX_CACHE_MAX_ENTRIES = 8;
const EMPTY_HIGHLIGHTED_LINE_HTML = '<span class="sh__line"></span>';

const INCREMENTAL_C_LIKE_LANGUAGES: ReadonlySet<LanguageName> = new Set([
  "c",
  "cpp",
  "csharp",
  "glsl",
  "java",
  "json",
  "kotlin",
  "swift",
  "zig",
]);

const INCREMENTAL_HASH_COMMENT_LANGUAGES: ReadonlySet<LanguageName> = new Set([
  "dockerfile",
  "python",
  "ruby",
  "shell",
  "toml",
  "yaml",
]);

const INCREMENTAL_PLAIN_LANGUAGES: ReadonlySet<LanguageName> = new Set([
  "diff",
  "plaintext",
]);

const JS_REGEX_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

const JS_REGEX_PREFIX_SIGNS: ReadonlySet<string> = new Set([
  "",
  "=",
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "!",
  "?",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
]);

const JS_JSX_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  "await",
  "case",
  "default",
  "else",
  "return",
  "throw",
  "yield",
]);

const JS_JSX_PREFIX_SIGNS: ReadonlySet<string> = new Set([
  "",
  "=",
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "?",
  "!",
  "&",
  "|",
  ">",
]);

const highlightCache = new Map<string, string>();
let highlightCacheChars = 0;

interface StreamingPrefixEntry {
  languageKey: string;
  safePrefix: string;
  safePrefixHtml: string;
}

const streamingPrefixCache: StreamingPrefixEntry[] = [];

interface HighlightMarkdownCodeArgs {
  code: string;
  language: string | null;
  streaming?: boolean;
}

function resolveLanguage(language: string | null): LanguageName | undefined {
  return language === null
    ? undefined
    : (lang(language) ?? EXTRA_LANGUAGE_ALIASES[language]);
}

function highlightUncached({
  code,
  language,
}: HighlightMarkdownCodeArgs): string {
  return highlight(code, { lang: resolveLanguage(language) });
}

function highlightCacheKey({
  code,
  language,
}: HighlightMarkdownCodeArgs): string {
  return language === null
    ? `:${code}`
    : `${language.length}:${language}:${code}`;
}

function languageCacheKey(language: string | null): string {
  return language === null ? "" : `${language.length}:${language}`;
}

type IncrementalSyntaxFamily =
  | "js"
  | "clike"
  | "rust"
  | "go"
  | "css"
  | "hash"
  | "sql"
  | "plain"
  | null;

function hasLikelyTypeScriptSyntax(code: string): boolean {
  return (
    /\b(?:interface|enum|implements|readonly|declare|namespace|satisfies|infer|keyof|asserts)\b/.test(
      code,
    ) ||
    /\btype\s+[A-Za-z_$][\w$]*\s*=/.test(code) ||
    /:\s*[A-Za-z_$][\w$]*(?:<[^>\n]+>)?(?:\[\])?(?=\s*[,)=;{])/m.test(code) ||
    /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*:\s*/.test(code)
  );
}

function resolveIncrementalSyntaxFamily(
  resolved: LanguageName | undefined,
  code: string,
): IncrementalSyntaxFamily {
  if (resolved === undefined) return null;
  if (resolved === "typescript") return "js";
  if (resolved === "javascript") {
    return hasLikelyTypeScriptSyntax(code) ? null : "js";
  }
  if (resolved === "rust") return "rust";
  if (resolved === "go") return "go";
  if (resolved === "css") return "css";
  if (resolved === "sql") return "sql";
  if (INCREMENTAL_C_LIKE_LANGUAGES.has(resolved)) return "clike";
  if (INCREMENTAL_HASH_COMMENT_LANGUAGES.has(resolved)) return "hash";
  if (INCREMENTAL_PLAIN_LANGUAGES.has(resolved)) return "plain";
  return null;
}

function nextLineFirstNonSpace(code: string, startIndex: number): string {
  for (let j = startIndex; j < code.length; j += 1) {
    const ch = code[j]!;
    if (ch === "\n") return "\n";
    if (ch !== " " && ch !== "\t" && ch !== "\r") {
      return ch;
    }
  }
  return "";
}

function isWordChar(ch: string): boolean {
  if (ch.length === 0) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  );
}

function isUnsafeContinuationStart(
  ch: string,
  family: Exclude<IncrementalSyntaxFamily, null>,
): boolean {
  if (family === "plain") return ch === "";
  if (ch === "" || ch === ".") return true;
  if (
    family === "js" &&
    (ch === "/" || ch === "?" || ch === "`" || ch === "<")
  ) {
    return true;
  }
  return false;
}

function canStartJsRegex(lastToken: string): boolean {
  return (
    JS_REGEX_PREFIX_SIGNS.has(lastToken) ||
    JS_REGEX_PREFIX_KEYWORDS.has(lastToken)
  );
}

function canStartJsxTag(lastToken: string): boolean {
  return (
    JS_JSX_PREFIX_SIGNS.has(lastToken) || JS_JSX_PREFIX_KEYWORDS.has(lastToken)
  );
}

function matchRustRawStringStart(code: string, index: number): number | null {
  let cursor = index;
  const ch = code[cursor];
  if (ch === "b" || ch === "c") {
    cursor += 1;
  }
  if (code[cursor] !== "r") return null;
  if (index > 0 && isWordChar(code[index - 1]!)) return null;
  cursor += 1;
  let hashes = 0;
  while (code[cursor] === "#") {
    hashes += 1;
    cursor += 1;
  }
  if (code[cursor] !== '"') return null;
  return hashes;
}

function scanRustRawString(
  code: string,
  startIndex: number,
  hashes: number,
): { endIndex: number; containsQuote: boolean } | null {
  let cursor = startIndex;
  if (code[cursor] === "b" || code[cursor] === "c") cursor += 1;
  cursor += 1 + hashes + 1;
  let containsQuote = false;
  while (cursor < code.length) {
    if (code[cursor] === '"') {
      let closingHashes = 0;
      while (
        closingHashes < hashes &&
        code[cursor + 1 + closingHashes] === "#"
      ) {
        closingHashes += 1;
      }
      if (closingHashes === hashes) {
        return { endIndex: cursor + hashes, containsQuote };
      }
      containsQuote = true;
    }
    cursor += 1;
  }
  return null;
}

function matchRustSingleQuoteToken(code: string, index: number): number {
  let cursor = index + 1;
  if (cursor >= code.length) return index;
  if (code[cursor] === "\\") {
    cursor += 1;
    while (
      cursor < code.length &&
      code[cursor] !== "\n" &&
      code[cursor] !== "'"
    ) {
      cursor += 1;
    }
    return code[cursor] === "'" ? cursor : cursor - 1;
  }
  if (isWordChar(code[cursor]!)) {
    while (cursor < code.length && isWordChar(code[cursor]!)) {
      cursor += 1;
    }
    return code[cursor] === "'" ? cursor : cursor - 1;
  }
  return index;
}

function findSafeLineBoundary(
  code: string,
  family: Exclude<IncrementalSyntaxFamily, null>,
  resolved: LanguageName,
): number {
  if (family === "plain") {
    const lastNl = code.lastIndexOf("\n");
    return lastNl >= 0 && lastNl + 1 < code.length ? lastNl + 1 : 0;
  }

  let inBlockComment = false;
  let inLineComment = false;
  let quoteChar = "";
  let tripleQuote = "";
  let tripleQuoteInnerCount = 0;
  let inGoRawString = false;
  let goRawInnerDoubleQuotes = 0;
  let goRawInnerSingleQuotes = 0;
  let templateDepth = 0;
  const templateExprBraceDepth: number[] = [];
  let inJsRegex = false;
  let inJsRegexCharClass = false;
  let jsxElementDepth = 0;
  let inJsxTag: "none" | "open" | "close" = "none";
  let jsxTagExprDepth = 0;
  let cssBlockDepth = 0;
  let lastNonSpace = "";
  let lastToken = "";
  let lastSafeEnd = 0;

  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i]!;
    const next = code[i + 1] ?? "";
    const next2 = code[i + 2] ?? "";

    if (ch === "\n") {
      if (inJsRegex) {
        return -1;
      }
      const wasLineComment = inLineComment;
      inLineComment = false;
      const inGroundState =
        !inBlockComment &&
        !wasLineComment &&
        quoteChar === "" &&
        tripleQuote === "" &&
        !inGoRawString &&
        templateDepth === 0 &&
        jsxElementDepth === 0 &&
        inJsxTag === "none" &&
        (family !== "css" || cssBlockDepth === 0) &&
        lastNonSpace !== "." &&
        lastNonSpace !== "\\";
      if (inGroundState) {
        const nextLineFirst = nextLineFirstNonSpace(code, i + 1);
        if (!isUnsafeContinuationStart(nextLineFirst, family)) {
          lastSafeEnd = i + 1;
        }
      }
      continue;
    }

    if (inLineComment) {
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (inJsRegex) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "[") {
        inJsRegexCharClass = true;
        continue;
      }
      if (ch === "]" && inJsRegexCharClass) {
        inJsRegexCharClass = false;
        continue;
      }
      if (ch === "/" && !inJsRegexCharClass) {
        inJsRegex = false;
        lastNonSpace = "/";
        lastToken = "/regex/";
      }
      continue;
    }

    if (inGoRawString) {
      if (ch === "`") {
        inGoRawString = false;
        if (
          goRawInnerDoubleQuotes % 2 !== 0 ||
          goRawInnerSingleQuotes % 2 !== 0
        ) {
          return -1;
        }
        lastNonSpace = "`";
        lastToken = "`";
        continue;
      }
      if (ch === '"') goRawInnerDoubleQuotes += 1;
      else if (ch === "'") goRawInnerSingleQuotes += 1;
      continue;
    }

    if (tripleQuote !== "") {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (
        ch === tripleQuote[0] &&
        next === tripleQuote[0] &&
        next2 === tripleQuote[0]
      ) {
        tripleQuote = "";
        if (tripleQuoteInnerCount % 2 !== 0) {
          return -1;
        }
        i += 2;
        continue;
      }
      if (ch === tripleQuote[0]) {
        tripleQuoteInnerCount += 1;
      }
      continue;
    }

    if (quoteChar !== "") {
      if (family === "sql" && ch === quoteChar && next === quoteChar) {
        i += 1;
        continue;
      }
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quoteChar) {
        quoteChar = "";
      }
      continue;
    }

    if (templateDepth > 0 && templateExprBraceDepth[templateDepth - 1] === 0) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "`") {
        templateDepth -= 1;
        templateExprBraceDepth.pop();
        lastNonSpace = "`";
        lastToken = "`";
        continue;
      }
      if (ch === "$" && next === "{") {
        templateExprBraceDepth[templateDepth - 1] = 1;
        lastNonSpace = "{";
        lastToken = "{";
        i += 1;
        continue;
      }
      continue;
    }

    if (inJsxTag !== "none") {
      if (jsxTagExprDepth > 0) {
        if (ch === "{") {
          jsxTagExprDepth += 1;
        } else if (ch === "}") {
          jsxTagExprDepth -= 1;
        } else if (ch === '"' || ch === "'") {
          quoteChar = ch;
        } else if (ch === "`") {
          templateDepth += 1;
          templateExprBraceDepth.push(0);
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quoteChar = ch;
        continue;
      }
      if (ch === "{") {
        jsxTagExprDepth = 1;
        continue;
      }
      if (ch === "/" && next === ">" && inJsxTag === "open") {
        inJsxTag = "none";
        lastNonSpace = ">";
        lastToken = ">";
        i += 1;
        continue;
      }
      if (ch === ">") {
        if (inJsxTag === "open") {
          jsxElementDepth += 1;
        } else {
          if (jsxElementDepth === 0) {
            return -1;
          }
          jsxElementDepth -= 1;
        }
        inJsxTag = "none";
        lastNonSpace = ">";
        lastToken = ">";
      }
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      continue;
    }

    if (family === "js") {
      if (ch === "/" && next === "/") {
        inLineComment = true;
        i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (ch === "<" && next === "!" && code.startsWith("<!--", i)) {
        return -1;
      }
      if (ch === "/" && canStartJsRegex(lastToken)) {
        inJsRegex = true;
        inJsRegexCharClass = false;
        continue;
      }
      if (ch === "`") {
        templateDepth += 1;
        templateExprBraceDepth.push(0);
        lastNonSpace = ch;
        lastToken = ch;
        continue;
      }
      if (templateDepth > 0 && templateExprBraceDepth[templateDepth - 1]! > 0) {
        if (ch === "{") {
          templateExprBraceDepth[templateDepth - 1]! += 1;
        } else if (ch === "}") {
          templateExprBraceDepth[templateDepth - 1]! -= 1;
        }
      }
      if (ch === "<" && next === "/") {
        inJsxTag = "close";
        jsxTagExprDepth = 0;
        i += 1;
        continue;
      }
      if (
        ch === "<" &&
        (next === ">" || /[A-Za-z_]/.test(next)) &&
        canStartJsxTag(lastToken)
      ) {
        inJsxTag = "open";
        jsxTagExprDepth = 0;
        continue;
      }
    } else if (family === "clike" || family === "rust" || family === "go") {
      if (ch === "/" && next === "/") {
        inLineComment = true;
        i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (family === "rust") {
        const rawHashes = matchRustRawStringStart(code, i);
        if (rawHashes !== null) {
          const scanned = scanRustRawString(code, i, rawHashes);
          if (scanned === null) {
            return lastSafeEnd;
          }
          if (scanned.containsQuote) {
            return -1;
          }
          i = scanned.endIndex;
          lastNonSpace = '"';
          lastToken = '"';
          continue;
        }
        if (ch === "'") {
          i = matchRustSingleQuoteToken(code, i);
          lastNonSpace = "'";
          lastToken = "'";
          continue;
        }
      }
      if (family === "go" && ch === "`") {
        inGoRawString = true;
        goRawInnerDoubleQuotes = 0;
        goRawInnerSingleQuotes = 0;
        lastNonSpace = "`";
        lastToken = "`";
        continue;
      }
    } else if (family === "css") {
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (ch === "{") {
        cssBlockDepth += 1;
      } else if (ch === "}") {
        cssBlockDepth = Math.max(0, cssBlockDepth - 1);
      }
    } else if (family === "hash") {
      if (ch === "#") {
        inLineComment = true;
        continue;
      }
      if (resolved === "shell" && ch === "<" && next === "<") {
        return -1;
      }
      if (
        resolved === "python" &&
        (ch === '"' || ch === "'") &&
        next === ch &&
        next2 === ch
      ) {
        tripleQuote = ch + ch + ch;
        tripleQuoteInnerCount = 0;
        i += 2;
        continue;
      }
      if (
        resolved === "yaml" &&
        ch === "'" &&
        i > 0 &&
        isWordChar(code[i - 1]!)
      ) {
        lastNonSpace = ch;
        lastToken = ch;
        continue;
      }
    } else if (family === "sql") {
      if (ch === "-" && next === "-") {
        inLineComment = true;
        i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
    }

    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      lastNonSpace = ch;
      lastToken = ch;
      continue;
    }

    if (isWordChar(ch)) {
      const start = i;
      while (i + 1 < code.length && isWordChar(code[i + 1]!)) {
        i += 1;
      }
      lastToken = code.slice(start, i + 1);
      lastNonSpace = code[i]!;
      continue;
    }

    lastNonSpace = ch;
    lastToken = ch;
  }

  return lastSafeEnd;
}

function sliceLeadingHtmlLines(html: string, lineCount: number): string | null {
  if (lineCount <= 0) return "";
  let seen = 0;
  let searchFrom = 0;
  while (seen < lineCount) {
    const nl = html.indexOf("\n", searchFrom);
    if (nl === -1) {
      return null;
    }
    seen += 1;
    if (seen === lineCount) {
      return html.slice(0, nl);
    }
    searchFrom = nl + 1;
  }
  return null;
}

function countNewlines(text: string, end: number): number {
  let count = 0;
  for (let i = 0; i < end; i += 1) {
    if (text.charCodeAt(i) === 10) {
      count += 1;
    }
  }
  return count;
}

function rememberStreamingPrefix(entry: StreamingPrefixEntry): void {
  const existingIndex = streamingPrefixCache.indexOf(entry);
  if (existingIndex !== -1) {
    streamingPrefixCache.splice(existingIndex, 1);
  }
  streamingPrefixCache.push(entry);
  while (streamingPrefixCache.length > STREAMING_PREFIX_CACHE_MAX_ENTRIES) {
    streamingPrefixCache.shift();
  }
}

function forgetStreamingPrefix(entry: StreamingPrefixEntry): void {
  const existingIndex = streamingPrefixCache.indexOf(entry);
  if (existingIndex !== -1) {
    streamingPrefixCache.splice(existingIndex, 1);
  }
}

function findMatchingStreamingPrefix(
  languageKey: string,
  code: string,
): StreamingPrefixEntry | null {
  let best: StreamingPrefixEntry | null = null;
  for (let i = streamingPrefixCache.length - 1; i >= 0; i -= 1) {
    const entry = streamingPrefixCache[i]!;
    if (
      entry.languageKey === languageKey &&
      entry.safePrefix.length < code.length &&
      (best === null || entry.safePrefix.length > best.safePrefix.length) &&
      code.startsWith(entry.safePrefix)
    ) {
      best = entry;
    }
  }
  return best;
}

function storeHighlightCache(key: string, html: string): void {
  const entryChars = key.length + html.length;
  if (entryChars > HIGHLIGHT_CACHE_MAX_CHARS) {
    return;
  }
  highlightCache.set(key, html);
  highlightCacheChars += entryChars;
  for (const [oldestKey, oldestHtml] of highlightCache) {
    if (
      highlightCache.size <= HIGHLIGHT_CACHE_MAX_ENTRIES &&
      highlightCacheChars <= HIGHLIGHT_CACHE_MAX_CHARS
    ) {
      break;
    }
    highlightCache.delete(oldestKey);
    highlightCacheChars -= oldestKey.length + oldestHtml.length;
  }
}

export function highlightMarkdownCode(args: HighlightMarkdownCodeArgs): string {
  if (args.code.length > HIGHLIGHT_CACHE_MAX_CODE_LENGTH) {
    return highlightUncached(args);
  }
  const key = highlightCacheKey(args);
  const cached = highlightCache.get(key);
  if (cached !== undefined) {
    highlightCache.delete(key);
    highlightCache.set(key, cached);
    return cached;
  }

  const resolved = resolveLanguage(args.language);
  const streaming = args.streaming ?? true;
  const family =
    streaming && resolved !== undefined
      ? resolveIncrementalSyntaxFamily(resolved, args.code)
      : null;
  const langKey = languageCacheKey(args.language);

  if (family !== null && resolved !== undefined) {
    const matched = findMatchingStreamingPrefix(langKey, args.code);
    if (matched !== null) {
      const tail = args.code.slice(matched.safePrefix.length);
      const tailSafeEnd = findSafeLineBoundary(tail, family, resolved);
      if (tailSafeEnd >= 0) {
        const tailHtml =
          tail.length === 0
            ? EMPTY_HIGHLIGHTED_LINE_HTML
            : highlight(tail, { lang: resolved });
        const html = `${matched.safePrefixHtml}\n${tailHtml}`;
        if (tailSafeEnd > 0) {
          const addedLines = countNewlines(tail, tailSafeEnd);
          const addedHtml = sliceLeadingHtmlLines(tailHtml, addedLines);
          if (addedHtml !== null) {
            matched.safePrefix = args.code.slice(
              0,
              matched.safePrefix.length + tailSafeEnd,
            );
            matched.safePrefixHtml = `${matched.safePrefixHtml}\n${addedHtml}`;
          }
        }
        rememberStreamingPrefix(matched);
        storeHighlightCache(key, html);
        return html;
      }
      forgetStreamingPrefix(matched);
    }
  }

  const html = highlight(args.code, { lang: resolved });
  if (family !== null && resolved !== undefined && args.code.includes("\n")) {
    const safeEnd = findSafeLineBoundary(args.code, family, resolved);
    if (safeEnd > 0) {
      const lineCount = countNewlines(args.code, safeEnd);
      const safePrefixHtml = sliceLeadingHtmlLines(html, lineCount);
      if (safePrefixHtml !== null) {
        rememberStreamingPrefix({
          languageKey: langKey,
          safePrefix: args.code.slice(0, safeEnd),
          safePrefixHtml,
        });
      }
    }
  }
  storeHighlightCache(key, html);
  return html;
}
