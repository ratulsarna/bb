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

const INCREMENTAL_JS_LIKE_LANGUAGES: ReadonlySet<LanguageName> = new Set([
  "javascript",
  "typescript",
]);

const INCREMENTAL_C_LIKE_LANGUAGES: ReadonlySet<LanguageName> = new Set([
  "c",
  "cpp",
  "csharp",
  "css",
  "glsl",
  "go",
  "java",
  "kotlin",
  "rust",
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

const INCREMENTAL_DASH_COMMENT_LANGUAGES: ReadonlySet<LanguageName> = new Set([
  "sql",
]);

const INCREMENTAL_PLAIN_LANGUAGES: ReadonlySet<LanguageName> = new Set([
  "diff",
  "json",
  "plaintext",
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

type IncrementalSyntaxFamily = "js" | "clike" | "hash" | "sql" | "json" | null;

function resolveIncrementalSyntaxFamily(
  resolved: LanguageName | undefined,
): IncrementalSyntaxFamily {
  if (resolved === undefined) return null;
  if (INCREMENTAL_JS_LIKE_LANGUAGES.has(resolved)) return "js";
  if (INCREMENTAL_C_LIKE_LANGUAGES.has(resolved)) return "clike";
  if (INCREMENTAL_HASH_COMMENT_LANGUAGES.has(resolved)) return "hash";
  if (INCREMENTAL_DASH_COMMENT_LANGUAGES.has(resolved)) return "sql";
  if (INCREMENTAL_PLAIN_LANGUAGES.has(resolved)) return "json";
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

function isUnsafeContinuationStart(
  ch: string,
  family: Exclude<IncrementalSyntaxFamily, null>,
): boolean {
  if (ch === "" || ch === ".") return true;
  if (family === "js" && (ch === "/" || ch === "?" || ch === "`")) return true;
  return false;
}
function findSafeLineBoundary(
  code: string,
  family: Exclude<IncrementalSyntaxFamily, null>,
): number {
  let inBlockComment = false;
  let inLineComment = false;
  let quoteChar = "";
  let tripleQuote = "";
  let templateDepth = 0;
  let templateExprBraceDepth: number[] = [];
  let jsxTagDepth = 0;
  let lastNonSpace = "";
  let lastSafeEnd = 0;

  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i]!;
    const next = code[i + 1] ?? "";
    const next2 = code[i + 2] ?? "";

    if (ch === "\n") {
      const wasLineComment = inLineComment;
      inLineComment = false;
      const inGroundState =
        !inBlockComment &&
        quoteChar === "" &&
        tripleQuote === "" &&
        templateDepth === 0 &&
        jsxTagDepth === 0 &&
        (family === "js" || !wasLineComment) &&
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
        i += 2;
      }
      continue;
    }

    if (quoteChar !== "") {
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
        continue;
      }
      if (ch === "$" && next === "{") {
        templateExprBraceDepth[templateDepth - 1] = 1;
        i += 1;
        continue;
      }
      continue;
    }

    if (ch !== " " && ch !== "\t" && ch !== "\r") {
      lastNonSpace = ch;
    }

    if (family === "js" || family === "clike") {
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
    } else if (family === "hash") {
      if (ch === "#") {
        inLineComment = true;
        continue;
      }
      if ((ch === '"' || ch === "'") && next === ch && next2 === ch) {
        tripleQuote = ch + ch + ch;
        i += 2;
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

    if (family === "js" && ch === "`") {
      templateDepth += 1;
      templateExprBraceDepth.push(0);
      continue;
    }

    if (
      family === "js" &&
      templateDepth > 0 &&
      templateExprBraceDepth[templateDepth - 1]! > 0
    ) {
      if (ch === "{") {
        templateExprBraceDepth[templateDepth - 1]! += 1;
      } else if (ch === "}") {
        templateExprBraceDepth[templateDepth - 1]! -= 1;
      }
    }

    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      continue;
    }

    if (family === "js" && ch === "<" && /[A-Za-z/]/.test(next)) {
      jsxTagDepth += 1;
      continue;
    }
    if (family === "js" && ch === ">" && jsxTagDepth > 0) {
      jsxTagDepth -= 1;
      continue;
    }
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
  const family = resolveIncrementalSyntaxFamily(resolved);
  const langKey = languageCacheKey(args.language);

  if (family !== null) {
    const matched = findMatchingStreamingPrefix(langKey, args.code);
    if (matched !== null) {
      const tail = args.code.slice(matched.safePrefix.length);
      const tailHtml =
        tail.length === 0
          ? EMPTY_HIGHLIGHTED_LINE_HTML
          : highlight(tail, { lang: resolved });
      const html = `${matched.safePrefixHtml}\n${tailHtml}`;
      const tailSafeEnd = findSafeLineBoundary(tail, family);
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
  }

  const html = highlight(args.code, { lang: resolved });
  if (family !== null && args.code.includes("\n")) {
    const safeEnd = findSafeLineBoundary(args.code, family);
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
