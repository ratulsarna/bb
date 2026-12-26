import { HOST_TAILWIND_CSS } from "./generated/plugin-theme.generated.js";

const NESTED_STYLE_RULE_AT_RULES = new Set([
  "media",
  "supports",
  "container",
  "layer",
  "scope",
  "starting-style",
]);

interface Statement {
  prelude: string;
  body: string | null;
}

export function pluginScopeRoots(pluginId: string): string {
  return `[data-bb-plugin="${pluginId}"], [data-bb-plugin-root]:not([data-bb-plugin])`;
}

export function scopePluginUtilities(css: string, scopeRoots: string): string {
  const scope = `:where(${scopeRoots})`;

  return splitStatements(css)
    .map((statement) => {
      if (statement.body === null) return statement.prelude;
      if (isUtilitiesLayer(statement.prelude)) {
        return `${statement.prelude}{${scopeStatements(statement.body, scope)}}`;
      }
      assertNoUnscopedClassRule(statement);
      return `${statement.prelude}{${statement.body}}`;
    })
    .join("");
}

const PLUGIN_ROOT_MARKER = /data-bb-plugin-root/g;
const PLUGIN_NAME_MARKER = /data-bb-plugin(?![-\w])/g;
const PLUGIN_NAME_SEARCH_RADIUS = 120;

export function findUnnamedPluginRoots(js: string): number[] {
  const names = [...js.matchAll(PLUGIN_NAME_MARKER)].map(
    (match) => match.index,
  );
  const claimed = new Set<number>();
  return [...js.matchAll(PLUGIN_ROOT_MARKER)]
    .map((match) => match.index)
    .filter((root) => {
      let nearest: number | undefined;
      for (const name of names) {
        const distance = Math.abs(name - root);
        if (
          distance <= PLUGIN_NAME_SEARCH_RADIUS &&
          !claimed.has(name) &&
          (nearest === undefined || distance < Math.abs(nearest - root))
        ) {
          nearest = name;
        }
      }
      if (nearest === undefined) return true;
      claimed.add(nearest);
      return false;
    });
}

const ANONYMOUS_PLUGIN_ROOT_ARM =
  /,\s*\[data-bb-plugin-root\]:not\(\[data-bb-plugin\]\)/g;
const NAMED_PLUGIN_ROOT = /\[data-bb-plugin=("?)([a-z0-9][a-z0-9-]*)\1\]/g;

export function dropAnonymousPluginRootScope(css: string): string {
  return rewriteUtilitiesLayers(css, (body) =>
    body.replace(ANONYMOUS_PLUGIN_ROOT_ARM, ""),
  );
}

export function keyPluginScopeOnAttribute(css: string): string {
  return rewriteUtilitiesLayers(css, (body) =>
    body
      .replace(ANONYMOUS_PLUGIN_ROOT_ARM, "")
      .replace(
        NAMED_PLUGIN_ROOT,
        (_match, _quote, pluginId: string) =>
          `[data-bb-plugin-scope-${pluginId}]`,
      ),
  );
}

function rewriteUtilitiesLayers(
  css: string,
  rewrite: (body: string) => string,
): string {
  return splitStatements(css)
    .map((statement) => {
      if (statement.body === null) return statement.prelude;
      const body = isUtilitiesLayer(statement.prelude)
        ? rewrite(statement.body)
        : statement.body;
      return `${statement.prelude}{${body}}`;
    })
    .join("");
}

interface HostProvidedTailwind {
  source: string;
  registrations: Set<string>;
  themeDeclarations: Set<string>;
}

interface HostUtilitiesIndex {
  source: string;
  rules: Map<string, number>;
}

let hostProvided: HostProvidedTailwind | null = null;
let cachedHostUtilities: HostUtilitiesIndex | null = null;

function hostProvidedTailwind(hostCss: string): HostProvidedTailwind {
  if (hostProvided?.source === hostCss) return hostProvided;
  const statements = splitStatements(hostCss);
  hostProvided = {
    source: hostCss,
    registrations: new Set(
      statements.flatMap((statement) => {
        const registration = propertyRegistration(statement);
        return registration === null ? [] : [registration.key];
      }),
    ),
    themeDeclarations: new Set(
      statements
        .filter((statement) => isLayer(statement, "theme"))
        .flatMap((statement) => declarationsIn(statement.body ?? "")),
    ),
  };
  return hostProvided;
}

function hostUtilitiesIndex(
  hostCss: string,
  hostUtilitiesCss?: string,
): Map<string, number> | null {
  const source =
    hostUtilitiesCss !== undefined && hostUtilitiesCss.length > 0
      ? hostUtilitiesCss
      : hostCss.includes("@layer utilities")
        ? hostCss
        : null;
  if (source === null) return null;
  if (cachedHostUtilities?.source === source) return cachedHostUtilities.rules;
  const rules = new Map<string, number>();
  let ordinal = 0;
  const indexBody = (css: string, atStack: string[]): void => {
    for (const statement of splitStatements(css)) {
      if (statement.body === null) continue;
      const prelude = statement.prelude.trim();
      if (prelude.startsWith("@")) {
        const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
        if (NESTED_STYLE_RULE_AT_RULES.has(name)) {
          indexBody(statement.body, [...atStack, normalizeAtRule(prelude)]);
        }
        continue;
      }
      const body = normalizeUtilityBody(statement.body);
      const context = atStack.join("||");
      const currentOrdinal = ordinal;
      ordinal += 1;
      for (const selector of splitSelectorList(prelude)) {
        rules.set(
          `${context}||${normalizeUtilitySelector(selector)}||${body}`,
          currentOrdinal,
        );
      }
    }
  };
  for (const statement of splitStatements(source)) {
    if (statement.body !== null && isUtilitiesLayer(statement.prelude)) {
      indexBody(statement.body, []);
    }
  }
  if (rules.size === 0) return null;
  cachedHostUtilities = { source, rules };
  return rules;
}

export function dropHostProvidedTailwind(
  css: string,
  hostCss: string = HOST_TAILWIND_CSS,
  hostUtilitiesCss?: string,
): string {
  const {
    registrations: hostRegistrations,
    themeDeclarations: hostThemeDeclarations,
  } = hostProvidedTailwind(hostCss);
  const hostUtilities = hostUtilitiesIndex(hostCss, hostUtilitiesCss);
  const dropped = new Set<string>();
  const kept = splitStatements(css).filter((statement) => {
    const registration = propertyRegistration(statement);
    if (registration === null || !hostRegistrations.has(registration.key))
      return true;
    dropped.add(registration.name);
    return false;
  });
  return kept
    .map((statement) => {
      if (statement.body === null) return statement.prelude;
      const body = isLayer(statement, "properties")
        ? dropDeclarations(statement.body, (declaration) =>
            dropped.has(declaration.slice(0, declaration.indexOf(":"))),
          )
        : isLayer(statement, "theme")
          ? dropDeclarations(statement.body, (declaration) =>
              hostThemeDeclarations.has(declaration),
            )
          : hostUtilities !== null && isUtilitiesLayer(statement.prelude)
            ? dropHostUtilities(statement.body, hostUtilities)
            : statement.body;
      return body === null ? "" : `${statement.prelude}{${body}}`;
    })
    .join("");
}

const SINGLE_COLON_PSEUDO_ELEMENTS = new Set([
  "before",
  "after",
  "first-line",
  "first-letter",
]);

const SHORTHAND_LONGHANDS: Readonly<Record<string, readonly string[]>> = {
  padding: ["padding-top", "padding-right", "padding-bottom", "padding-left"],
  "padding-inline": ["padding-left", "padding-right"],
  "padding-inline-start": ["padding-left", "padding-right"],
  "padding-inline-end": ["padding-left", "padding-right"],
  "padding-block": ["padding-top", "padding-bottom"],
  "padding-block-start": ["padding-top", "padding-bottom"],
  "padding-block-end": ["padding-top", "padding-bottom"],
  margin: ["margin-top", "margin-right", "margin-bottom", "margin-left"],
  "margin-inline": ["margin-left", "margin-right"],
  "margin-inline-start": ["margin-left", "margin-right"],
  "margin-inline-end": ["margin-left", "margin-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  "margin-block-start": ["margin-top", "margin-bottom"],
  "margin-block-end": ["margin-top", "margin-bottom"],
  inset: ["top", "right", "bottom", "left"],
  "inset-inline": ["left", "right"],
  "inset-inline-start": ["left", "right"],
  "inset-inline-end": ["left", "right"],
  "inset-block": ["top", "bottom"],
  "inset-block-start": ["top", "bottom"],
  "inset-block-end": ["top", "bottom"],
  "inline-size": ["width"],
  "min-inline-size": ["min-width"],
  "max-inline-size": ["max-width"],
  "block-size": ["height"],
  "min-block-size": ["min-height"],
  "max-block-size": ["max-height"],
  gap: ["row-gap", "column-gap"],
  overflow: ["overflow-x", "overflow-y"],
  "overscroll-behavior": ["overscroll-behavior-x", "overscroll-behavior-y"],
  "border-radius": [
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-right-radius",
    "border-bottom-left-radius",
  ],
  "border-start-start-radius": [
    "border-top-left-radius",
    "border-top-right-radius",
  ],
  "border-start-end-radius": [
    "border-top-left-radius",
    "border-top-right-radius",
  ],
  "border-end-start-radius": [
    "border-bottom-left-radius",
    "border-bottom-right-radius",
  ],
  "border-end-end-radius": [
    "border-bottom-left-radius",
    "border-bottom-right-radius",
  ],
  "border-width": [
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
  ],
  "border-inline-width": ["border-left-width", "border-right-width"],
  "border-inline-start-width": ["border-left-width", "border-right-width"],
  "border-inline-end-width": ["border-left-width", "border-right-width"],
  "border-block-width": ["border-top-width", "border-bottom-width"],
  "border-block-start-width": ["border-top-width", "border-bottom-width"],
  "border-block-end-width": ["border-top-width", "border-bottom-width"],
  "border-style": [
    "border-top-style",
    "border-right-style",
    "border-bottom-style",
    "border-left-style",
  ],
  "border-inline-style": ["border-left-style", "border-right-style"],
  "border-inline-start-style": ["border-left-style", "border-right-style"],
  "border-inline-end-style": ["border-left-style", "border-right-style"],
  "border-block-style": ["border-top-style", "border-bottom-style"],
  "border-block-start-style": ["border-top-style", "border-bottom-style"],
  "border-block-end-style": ["border-top-style", "border-bottom-style"],
  "border-color": [
    "border-top-color",
    "border-right-color",
    "border-bottom-color",
    "border-left-color",
  ],
  "border-inline-color": ["border-left-color", "border-right-color"],
  "border-inline-start-color": ["border-left-color", "border-right-color"],
  "border-inline-end-color": ["border-left-color", "border-right-color"],
  "border-block-color": ["border-top-color", "border-bottom-color"],
  "border-block-start-color": ["border-top-color", "border-bottom-color"],
  "border-block-end-color": ["border-top-color", "border-bottom-color"],
  "border-top": ["border-top-width", "border-top-style", "border-top-color"],
  "border-right": [
    "border-right-width",
    "border-right-style",
    "border-right-color",
  ],
  "border-bottom": [
    "border-bottom-width",
    "border-bottom-style",
    "border-bottom-color",
  ],
  "border-left": [
    "border-left-width",
    "border-left-style",
    "border-left-color",
  ],
  "border-inline": [
    "border-left-width",
    "border-left-style",
    "border-left-color",
    "border-right-width",
    "border-right-style",
    "border-right-color",
  ],
  "border-inline-start": [
    "border-left-width",
    "border-left-style",
    "border-left-color",
    "border-right-width",
    "border-right-style",
    "border-right-color",
  ],
  "border-inline-end": [
    "border-left-width",
    "border-left-style",
    "border-left-color",
    "border-right-width",
    "border-right-style",
    "border-right-color",
  ],
  "border-block": [
    "border-top-width",
    "border-top-style",
    "border-top-color",
    "border-bottom-width",
    "border-bottom-style",
    "border-bottom-color",
  ],
  "border-block-start": [
    "border-top-width",
    "border-top-style",
    "border-top-color",
    "border-bottom-width",
    "border-bottom-style",
    "border-bottom-color",
  ],
  "border-block-end": [
    "border-top-width",
    "border-top-style",
    "border-top-color",
    "border-bottom-width",
    "border-bottom-style",
    "border-bottom-color",
  ],
  border: [
    "border-top-width",
    "border-top-style",
    "border-top-color",
    "border-right-width",
    "border-right-style",
    "border-right-color",
    "border-bottom-width",
    "border-bottom-style",
    "border-bottom-color",
    "border-left-width",
    "border-left-style",
    "border-left-color",
  ],
  background: [
    "background-color",
    "background-image",
    "background-position",
    "background-size",
    "background-repeat",
    "background-origin",
    "background-clip",
    "background-attachment",
  ],
  font: [
    "font-style",
    "font-variant",
    "font-weight",
    "font-stretch",
    "font-size",
    "line-height",
    "font-family",
  ],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  "flex-flow": ["flex-direction", "flex-wrap"],
  outline: ["outline-width", "outline-style", "outline-color"],
  "place-items": ["align-items", "justify-items"],
  "place-content": ["align-content", "justify-content"],
  "place-self": ["align-self", "justify-self"],
  transition: [
    "transition-property",
    "transition-duration",
    "transition-timing-function",
    "transition-delay",
    "transition-behavior",
  ],
  animation: [
    "animation-name",
    "animation-duration",
    "animation-timing-function",
    "animation-delay",
    "animation-iteration-count",
    "animation-direction",
    "animation-fill-mode",
    "animation-play-state",
  ],
  "text-decoration": [
    "text-decoration-line",
    "text-decoration-color",
    "text-decoration-style",
    "text-decoration-thickness",
  ],
  "scroll-margin": [
    "scroll-margin-top",
    "scroll-margin-right",
    "scroll-margin-bottom",
    "scroll-margin-left",
  ],
  "scroll-margin-inline": ["scroll-margin-left", "scroll-margin-right"],
  "scroll-margin-inline-start": ["scroll-margin-left", "scroll-margin-right"],
  "scroll-margin-inline-end": ["scroll-margin-left", "scroll-margin-right"],
  "scroll-margin-block": ["scroll-margin-top", "scroll-margin-bottom"],
  "scroll-margin-block-start": ["scroll-margin-top", "scroll-margin-bottom"],
  "scroll-margin-block-end": ["scroll-margin-top", "scroll-margin-bottom"],
  "scroll-padding": [
    "scroll-padding-top",
    "scroll-padding-right",
    "scroll-padding-bottom",
    "scroll-padding-left",
  ],
  "scroll-padding-inline": ["scroll-padding-left", "scroll-padding-right"],
  "scroll-padding-inline-start": [
    "scroll-padding-left",
    "scroll-padding-right",
  ],
  "scroll-padding-inline-end": ["scroll-padding-left", "scroll-padding-right"],
  "scroll-padding-block": ["scroll-padding-top", "scroll-padding-bottom"],
  "scroll-padding-block-start": ["scroll-padding-top", "scroll-padding-bottom"],
  "scroll-padding-block-end": ["scroll-padding-top", "scroll-padding-bottom"],
  "grid-column": ["grid-column-start", "grid-column-end"],
  "grid-row": ["grid-row-start", "grid-row-end"],
  "grid-area": [
    "grid-row-start",
    "grid-column-start",
    "grid-row-end",
    "grid-column-end",
  ],
  "grid-template": [
    "grid-template-rows",
    "grid-template-columns",
    "grid-template-areas",
  ],
  grid: [
    "grid-template-rows",
    "grid-template-columns",
    "grid-template-areas",
    "grid-auto-rows",
    "grid-auto-columns",
    "grid-auto-flow",
  ],
  "list-style": ["list-style-type", "list-style-position", "list-style-image"],
  columns: ["column-width", "column-count"],
  container: ["container-name", "container-type"],
  mask: [
    "mask-image",
    "mask-mode",
    "mask-repeat",
    "mask-position",
    "mask-clip",
    "mask-origin",
    "mask-size",
    "mask-composite",
  ],
};

function expandProperty(property: string): readonly string[] {
  const lowered = property.toLowerCase();
  if (lowered === "all") return ["*"];
  return SHORTHAND_LONGHANDS[lowered] ?? [lowered];
}

function normalizeAtRule(prelude: string): string {
  return prelude
    .trim()
    .replace(/\s+/g, " ")
    .replace(
      /\(\s*min-width\s*:\s*([^)]+)\)/g,
      (_match, value: string) => `(width>=${value.trim()})`,
    )
    .replace(
      /\(\s*max-width\s*:\s*([^)]+)\)/g,
      (_match, value: string) => `(width<=${value.trim()})`,
    )
    .replace(
      /\(\s*min-height\s*:\s*([^)]+)\)/g,
      (_match, value: string) => `(height>=${value.trim()})`,
    )
    .replace(
      /\(\s*max-height\s*:\s*([^)]+)\)/g,
      (_match, value: string) => `(height<=${value.trim()})`,
    )
    .replace(
      /\(\s*width\s*>=\s*([^)]+)\)/g,
      (_match, value: string) => `(width>=${value.trim()})`,
    )
    .replace(
      /\(\s*width\s*<\s*([^)]+)\)/g,
      (_match, value: string) => `(width<${value.trim()})`,
    )
    .replace(
      /\(\s*width\s*<=\s*([^)]+)\)/g,
      (_match, value: string) => `(width<=${value.trim()})`,
    )
    .replace(
      /\(\s*height\s*>=\s*([^)]+)\)/g,
      (_match, value: string) => `(height>=${value.trim()})`,
    )
    .replace(
      /\(\s*height\s*<\s*([^)]+)\)/g,
      (_match, value: string) => `(height<${value.trim()})`,
    )
    .replace(
      /\(\s*height\s*<=\s*([^)]+)\)/g,
      (_match, value: string) => `(height<=${value.trim()})`,
    )
    .replace(/\(\s*hover\s*:\s*hover\s*\)/g, "(hover:hover)")
    .replace(/:\s+/g, ":");
}

function normalizeUtilityBody(body: string): string {
  return body
    .replace(/\s+/g, " ")
    .trim()
    .replace(/;\s*$/, "")
    .replace(/:\s+/g, ":")
    .replace(/;\s+/g, ";")
    .replace(/\s*!\s*important/gi, "!important")
    .replace(/border-radius:3\.40282e38px/g, "border-radius:2147483647px");
}

function normalizeUtilitySelector(selector: string): string {
  return selector
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*([>+~])\s*/g, "$1")
    .replace(/,\s+/g, ",")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/::(before|after)/g, ":$1");
}

function findMatchingDelimiter(
  text: string,
  openIndex: number,
  openChar: string,
  closeChar: string,
): number {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      index = findStringEnd(text, index);
      continue;
    }
    if (char === openChar) depth += 1;
    else if (char === closeChar) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function isPluginScopeInner(inner: string): boolean {
  const trimmed = inner.trim();
  return (
    /^\[data-bb-plugin=(?:"?[a-z0-9][a-z0-9-]*"?)\](?:\s*,\s*\[data-bb-plugin-root\]:not\(\[data-bb-plugin\]\))?$/.test(
      trimmed,
    ) || /^\[data-bb-plugin-scope-[a-z0-9][a-z0-9-]*\]$/.test(trimmed)
  );
}

function unwrapPluginScopeSelector(
  selector: string,
): { selector: string; arm: "d" | "s" } | null {
  const trimmed = selector.trim();
  if (!trimmed.startsWith(":where(")) return null;
  const closeIndex = findMatchingDelimiter(trimmed, 6, "(", ")");
  if (closeIndex < 0) return null;
  const inner = trimmed.slice(7, closeIndex);
  if (isPluginScopeInner(inner)) {
    const after = trimmed.slice(closeIndex + 1);
    const arm: "d" | "s" = /^\s/.test(after) ? "d" : "s";
    const rest = after.trim();
    return rest.length > 0 ? { selector: rest, arm } : null;
  }
  if (closeIndex === trimmed.length - 1) {
    const unwrapped = unwrapPluginScopeSelector(inner);
    if (unwrapped !== null) {
      return { selector: `:where(${unwrapped.selector})`, arm: unwrapped.arm };
    }
  }
  return null;
}

function readSelectorIdentifier(selector: string, start: number): number {
  let index = start;
  while (index < selector.length) {
    const char = selector[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char !== undefined && /[\w-]/.test(char)) {
      index += 1;
      continue;
    }
    break;
  }
  return index;
}

type Specificity = readonly [number, number, number];

function compareSpecificity(left: Specificity, right: Specificity): number {
  if (left[0] !== right[0]) return left[0] - right[0];
  if (left[1] !== right[1]) return left[1] - right[1];
  return left[2] - right[2];
}

function maxSelectorListSpecificity(list: string): Specificity | null {
  let max: Specificity = [0, 0, 0];
  for (const part of splitSelectorList(list)) {
    const specificity = computeSpecificity(part);
    if (specificity === null) return null;
    if (compareSpecificity(specificity, max) > 0) max = specificity;
  }
  return max;
}

function computeSpecificity(selector: string): Specificity | null {
  let ids = 0;
  let classes = 0;
  let elements = 0;
  let index = 0;
  while (index < selector.length) {
    const char = selector[index];
    if (char === undefined) break;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === '"' || char === "'") {
      index = findStringEnd(selector, index) + 1;
      continue;
    }
    if (
      char === " " ||
      char === "\t" ||
      char === "\n" ||
      char === ">" ||
      char === "+" ||
      char === "~" ||
      char === "*" ||
      char === "&"
    ) {
      index += 1;
      continue;
    }
    if (char === "#") {
      ids += 1;
      index = readSelectorIdentifier(selector, index + 1);
      continue;
    }
    if (char === ".") {
      classes += 1;
      index = readSelectorIdentifier(selector, index + 1);
      continue;
    }
    if (char === "[") {
      const closeIndex = findMatchingDelimiter(selector, index, "[", "]");
      if (closeIndex < 0) return null;
      classes += 1;
      index = closeIndex + 1;
      continue;
    }
    if (char === ":") {
      const isDouble = selector[index + 1] === ":";
      const nameStart = isDouble ? index + 2 : index + 1;
      const nameEnd = readSelectorIdentifier(selector, nameStart);
      const name = selector.slice(nameStart, nameEnd).toLowerCase();
      if (selector[nameEnd] === "(") {
        const closeParen = findMatchingDelimiter(selector, nameEnd, "(", ")");
        if (closeParen < 0) return null;
        const inner = selector.slice(nameEnd + 1, closeParen);
        if (!isDouble && name === "where") {
          index = closeParen + 1;
          continue;
        }
        if (!isDouble && (name === "is" || name === "not" || name === "has")) {
          const max = maxSelectorListSpecificity(inner);
          if (max === null) return null;
          ids += max[0];
          classes += max[1];
          elements += max[2];
        } else if (
          !isDouble &&
          (name === "nth-child" || name === "nth-last-child")
        ) {
          classes += 1;
          const ofMatch = /\bof\s+/i.exec(inner);
          if (ofMatch !== null) {
            const max = maxSelectorListSpecificity(
              inner.slice(ofMatch.index + ofMatch[0].length),
            );
            if (max === null) return null;
            ids += max[0];
            classes += max[1];
            elements += max[2];
          }
        } else if (isDouble) {
          elements += 1;
        } else {
          classes += 1;
        }
        index = closeParen + 1;
        continue;
      }
      if (isDouble || SINGLE_COLON_PSEUDO_ELEMENTS.has(name)) elements += 1;
      else classes += 1;
      index = nameEnd;
      continue;
    }
    if (/[a-zA-Z_-]/.test(char)) {
      elements += 1;
      index = readSelectorIdentifier(selector, index);
      continue;
    }
    index += 1;
  }
  return [ids, classes, elements];
}

function trailingPseudoElement(selector: string): string {
  let depth = 0;
  let pseudo = "";
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      index = findStringEnd(selector, index);
      continue;
    }
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (depth === 0 && char === ":") {
      const isDouble = selector[index + 1] === ":";
      const start = isDouble ? index + 2 : index + 1;
      const end = readSelectorIdentifier(selector, start);
      const name = selector.slice(start, end).toLowerCase();
      if (isDouble || SINGLE_COLON_PSEUDO_ELEMENTS.has(name)) {
        pseudo = `::${name}`;
      }
    }
  }
  return pseudo;
}

interface ParsedLonghand {
  longhand: string;
  important: boolean;
}

function parseBodyLonghands(body: string): ParsedLonghand[] | null {
  const result: ParsedLonghand[] = [];
  for (const statement of splitStatements(body)) {
    if (statement.body !== null) return null;
    const text = statement.prelude.trim().replace(/;$/, "");
    if (text.length === 0) continue;
    const colon = text.indexOf(":");
    if (colon <= 0) return null;
    const property = text.slice(0, colon).trim();
    const value = text.slice(colon + 1).trim();
    const important = /!\s*important$/i.test(value);
    for (const longhand of expandProperty(property)) {
      result.push({ longhand, important });
    }
  }
  return result;
}

function dropHostUtilities(
  utilitiesBody: string,
  hostUtilities: ReadonlyMap<string, number>,
): string | null {
  const keptCascadeKeys = new Set<string>();
  const maxStrippedHostOrdinal = new Map<string, number>();

  const filterBlock = (css: string, atStack: string[]): string | null => {
    const kept: string[] = [];
    for (const statement of splitStatements(css)) {
      if (statement.body === null) {
        kept.push(statement.prelude);
        continue;
      }
      const prelude = statement.prelude.trim();
      if (prelude.startsWith("@")) {
        const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
        if (NESTED_STYLE_RULE_AT_RULES.has(name)) {
          const inner = filterBlock(statement.body, [
            ...atStack,
            normalizeAtRule(prelude),
          ]);
          if (inner !== null) kept.push(`${statement.prelude}{${inner}}`);
        } else {
          kept.push(`${statement.prelude}{${statement.body}}`);
        }
        continue;
      }

      const normalizedBody = normalizeUtilityBody(statement.body);
      const context = atStack.join("||");
      const selectors = splitSelectorList(prelude);
      const longhands = parseBodyLonghands(statement.body);
      const keptSelectors: string[] = [];

      for (const selector of selectors) {
        const unwrapped = unwrapPluginScopeSelector(selector);
        const hostOrdinal =
          unwrapped === null
            ? undefined
            : hostUtilities.get(
                `${context}||${normalizeUtilitySelector(unwrapped.selector)}||${normalizedBody}`,
              );
        const specificity =
          unwrapped === null ? null : computeSpecificity(unwrapped.selector);
        const pseudo =
          unwrapped === null ? "" : trailingPseudoElement(unwrapped.selector);
        const arm = unwrapped?.arm ?? "d";
        const specificityKey =
          specificity === null
            ? ""
            : `${specificity[0]},${specificity[1]},${specificity[2]}`;

        let canStrip =
          hostOrdinal !== undefined &&
          longhands !== null &&
          specificity !== null;

        if (canStrip && longhands !== null && hostOrdinal !== undefined) {
          for (const { longhand, important } of longhands) {
            const importanceFlag = important ? "1" : "0";
            const cascadeKey = `${arm}|${pseudo}|${longhand}|${importanceFlag}|${specificityKey}`;
            const wildcardKey = `${arm}|${pseudo}|*|${importanceFlag}|${specificityKey}`;
            if (
              longhand === "*" ||
              keptCascadeKeys.has(cascadeKey) ||
              keptCascadeKeys.has(wildcardKey)
            ) {
              canStrip = false;
              break;
            }
            const previousOrdinal = maxStrippedHostOrdinal.get(cascadeKey);
            if (
              previousOrdinal !== undefined &&
              hostOrdinal < previousOrdinal
            ) {
              canStrip = false;
              break;
            }
          }
        }

        if (canStrip && longhands !== null && hostOrdinal !== undefined) {
          for (const { longhand, important } of longhands) {
            const cascadeKey = `${arm}|${pseudo}|${longhand}|${important ? "1" : "0"}|${specificityKey}`;
            const previousOrdinal =
              maxStrippedHostOrdinal.get(cascadeKey) ?? -1;
            if (hostOrdinal > previousOrdinal) {
              maxStrippedHostOrdinal.set(cascadeKey, hostOrdinal);
            }
          }
        } else {
          keptSelectors.push(selector);
          if (longhands !== null && specificity !== null) {
            for (const { longhand, important } of longhands) {
              keptCascadeKeys.add(
                `${arm}|${pseudo}|${longhand}|${important ? "1" : "0"}|${specificityKey}`,
              );
            }
          }
        }
      }

      if (keptSelectors.length > 0) {
        kept.push(`${keptSelectors.join(",")}{${statement.body}}`);
      }
    }
    return kept.length === 0 ? null : kept.join("");
  };

  return filterBlock(utilitiesBody, []);
}

function isLayer(statement: Statement, name: string): boolean {
  return (
    statement.body !== null &&
    statement.prelude.trim().replace(/\s+/g, " ") === `@layer ${name}`
  );
}

function propertyRegistration(
  statement: Statement,
): { name: string; key: string } | null {
  if (statement.body === null) return null;
  const name = /^@property\s+(--[\w-]+)$/.exec(statement.prelude.trim())?.[1];
  if (name === undefined) return null;
  return { name, key: `${name}{${declarationsIn(statement.body).join(";")}}` };
}

function normalizeDeclaration(declaration: string): string | null {
  const text = declaration.replace(/\s+/g, " ").trim().replace(/;$/, "");
  const colon = text.indexOf(":");
  if (colon <= 0) return null;
  return `${text.slice(0, colon).trim()}:${text.slice(colon + 1).trim()}`;
}

function declarationsIn(css: string): string[] {
  return splitStatements(css).flatMap((statement) => {
    if (statement.body !== null) return declarationsIn(statement.body);
    const declaration = normalizeDeclaration(statement.prelude);
    return declaration === null ? [] : [declaration];
  });
}

function dropDeclarations(
  css: string,
  drop: (declaration: string) => boolean,
): string | null {
  const kept = splitStatements(css).flatMap((statement) => {
    if (statement.body === null) {
      const declaration = normalizeDeclaration(statement.prelude);
      return declaration !== null && drop(declaration)
        ? []
        : [statement.prelude];
    }
    const body = dropDeclarations(statement.body, drop);
    return body === null ? [] : [`${statement.prelude}{${body}}`];
  });
  return kept.length === 0 ? null : kept.join("");
}

function assertNoUnscopedClassRule(statement: Statement): void {
  if (statement.body === null) return;
  const prelude = statement.prelude.trim();

  if (!prelude.startsWith("@")) {
    if (!prelude.includes(".")) return;
    throw new Error(
      `Compiled plugin CSS has a class rule outside the utilities layer ` +
        `(${prelude.slice(0, 80)}). Its utilities would leak into the host ` +
        `page; check the Tailwind version against buildTailwindCss()'s input.`,
    );
  }

  const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
  if (!NESTED_STYLE_RULE_AT_RULES.has(name)) return;
  for (const nested of splitStatements(statement.body)) {
    assertNoUnscopedClassRule(nested);
  }
}

function isUtilitiesLayer(prelude: string): boolean {
  return /^@layer\s+utilities$/.test(prelude.trim());
}

function scopeStatements(css: string, scope: string): string {
  return splitStatements(css)
    .map((statement) => {
      if (statement.body === null) return statement.prelude;

      const prelude = statement.prelude.trim();
      if (prelude.startsWith("@")) {
        const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
        const body = NESTED_STYLE_RULE_AT_RULES.has(name)
          ? scopeStatements(statement.body, scope)
          : statement.body;
        return `${statement.prelude}{${body}}`;
      }

      const nestedSibling = hasNestedSiblingRule(statement.body);
      const originalSelectors = splitSelectorList(prelude);
      const selectors = originalSelectors.flatMap((selector) =>
        nestedSibling || hasSiblingCombinator(selector)
          ? [`${scope} ${selector}`]
          : [`${scope} ${selector}`, `${scope}${selector}`],
      );
      return (
        originalSelectors.length === 1 ? selectors : [selectors.join(",")]
      )
        .map((selector) => `${selector}{${statement.body}}`)
        .join("");
    })
    .join("");
}

function splitStatements(css: string): Statement[] {
  const statements: Statement[] = [];
  let preludeStart = 0;
  let parenDepth = 0;

  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    if (char === "/" && css[index + 1] === "*") {
      const end = css.indexOf("*/", index + 2);
      if (end < 0)
        throw new Error("Unterminated comment in compiled plugin CSS.");
      if (
        parenDepth === 0 &&
        css.slice(preludeStart, index).trim().length === 0
      ) {
        statements.push({
          prelude: css.slice(preludeStart, end + 2),
          body: null,
        });
        preludeStart = end + 2;
      }
      index = end + 1;
      continue;
    }
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      index = findStringEnd(css, index);
      continue;
    }
    if (char === "(") parenDepth += 1;
    else if (char === ")") parenDepth -= 1;
    else if (parenDepth === 0 && char === ";") {
      statements.push({
        prelude: css.slice(preludeStart, index + 1),
        body: null,
      });
      preludeStart = index + 1;
    } else if (parenDepth === 0 && char === "{") {
      const blockEnd = findBlockEnd(css, index);
      statements.push({
        prelude: css.slice(preludeStart, index),
        body: css.slice(index + 1, blockEnd),
      });
      index = blockEnd;
      preludeStart = index + 1;
    }
  }

  const tail = css.slice(preludeStart);
  if (tail.trim().length > 0) statements.push({ prelude: tail, body: null });
  return statements;
}

function splitSelectorList(selectors: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;

  for (let index = 0; index < selectors.length; index += 1) {
    const char = selectors[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      index = findStringEnd(selectors, index);
      continue;
    }
    if (char === "(") parenDepth += 1;
    else if (char === ")") parenDepth -= 1;
    else if (char === "," && parenDepth === 0) {
      parts.push(selectors.slice(start, index));
      start = index + 1;
    }
  }

  parts.push(selectors.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

function hasNestedSiblingRule(body: string): boolean {
  return splitStatements(body).some((statement) => {
    if (statement.body === null) return false;
    const prelude = statement.prelude.trim();
    if (prelude.startsWith("@")) {
      const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
      return (
        NESTED_STYLE_RULE_AT_RULES.has(name) &&
        hasNestedSiblingRule(statement.body)
      );
    }
    return (
      splitSelectorList(prelude).some(hasSiblingCombinator) ||
      hasNestedSiblingRule(statement.body)
    );
  });
}

function hasSiblingCombinator(selector: string): boolean {
  let depth = 0;
  let found = false;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      index = findStringEnd(selector, index);
      continue;
    }
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (depth === 0 && char === "&") found = false;
    else if (depth === 0 && (char === "+" || char === "~")) found = true;
  }
  return found;
}

function findBlockEnd(css: string, openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < css.length; index += 1) {
    const char = css[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      index = findStringEnd(css, index);
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error("Unbalanced braces in compiled plugin CSS.");
}

function findStringEnd(css: string, openIndex: number): number {
  const quote = css[openIndex];
  for (let index = openIndex + 1; index < css.length; index += 1) {
    const char = css[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === quote) return index;
  }
  throw new Error("Unterminated string in compiled plugin CSS.");
}
