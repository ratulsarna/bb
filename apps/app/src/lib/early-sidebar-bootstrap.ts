import {
  APP_SURFACE_DESKTOP,
  APP_SURFACE_HEADER_NAME,
  APP_SURFACE_WEB,
  type RequestAppSurface,
} from "@bb/config/app-surface";
import type { QueryOptions } from "@/hooks/queries/query-helpers";
import { useSystemConfig } from "@/hooks/queries/system-queries";

export const EARLY_SIDEBAR_BOOTSTRAP_GLOBAL = "__bbEarlySidebarBootstrap";
export const APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID =
  "bb-sidebar-bootstrap-hint";
const APP_SHELL_ACCESS_ELEMENT_ID = "bb-access";
const APP_SHELL_BOOT_CONFIG_ELEMENT_ID = "bb-boot-config";
const SIDEBAR_BOOTSTRAP_PATHNAME = "/api/v1/sidebar-bootstrap";
const THREAD_WORKSPACE_PATH_PATTERN = /^\/threads\/[^/]+(?:\/.*)?$/u;
const PROJECT_WORKSPACE_PATH_PATTERN =
  /^\/projects\/[^/]+(?:\/threads\/[^/]+(?:\/.*)?)?\/?$/u;

export interface EarlySidebarBootstrapEntry {
  url: string;
  promise?: Promise<Response>;
  cancel?: () => void;
}

interface EarlySidebarBootstrapWindow extends Window {
  __bbEarlySidebarBootstrap?: EarlySidebarBootstrapEntry;
  bb?: { native?: { post?: unknown } };
  __BB_MOBILE_BRIDGE__?: { native?: { post?: unknown } };
}

interface SidebarBootstrapShellHint {
  sidebarPagination: boolean;
  childrenSummary: boolean;
}

interface FetchPriorityRequestInit extends RequestInit {
  priority?: "high" | "low" | "auto";
}

let cachedSidebarPaginationHint: boolean | null | undefined;

function getEarlyBootstrapWindow(): EarlySidebarBootstrapWindow | undefined {
  return typeof window === "undefined"
    ? undefined
    : (window as EarlySidebarBootstrapWindow);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonScriptElement(
  doc: Document,
  elementId: string,
): Record<string, unknown> | null {
  const element = doc.getElementById(elementId);
  if (element === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(element.textContent ?? "");
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function shouldPreloadSidebarBootstrapPath(pathname: string): boolean {
  if (pathname === "/" || pathname === "") {
    return true;
  }
  return (
    THREAD_WORKSPACE_PATH_PATTERN.test(pathname) ||
    PROJECT_WORKSPACE_PATH_PATTERN.test(pathname)
  );
}

export function resolveEarlyAppSurface(
  win: EarlySidebarBootstrapWindow | undefined = getEarlyBootstrapWindow(),
): RequestAppSurface {
  if (win !== undefined && win.bbDesktop !== undefined) {
    return APP_SURFACE_DESKTOP;
  }
  const mobileBridge = win?.bb ?? win?.__BB_MOBILE_BRIDGE__;
  if (
    mobileBridge?.native !== undefined &&
    typeof mobileBridge.native.post === "function"
  ) {
    return "mobile";
  }
  return APP_SURFACE_WEB;
}

export function readSidebarBootstrapShellHint(
  doc: Document | undefined = typeof document === "undefined"
    ? undefined
    : document,
): SidebarBootstrapShellHint | null {
  if (doc === undefined) {
    return null;
  }
  const boot = parseJsonScriptElement(doc, APP_SHELL_BOOT_CONFIG_ELEMENT_ID);
  const bootExperiments =
    boot !== null && isRecord(boot.experiments) ? boot.experiments : null;
  const bootSidebarPagination =
    bootExperiments !== null &&
    typeof bootExperiments.sidebarPagination === "boolean"
      ? bootExperiments.sidebarPagination
      : null;

  const hint = parseJsonScriptElement(
    doc,
    APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID,
  );
  const hintSidebarPagination =
    hint !== null && typeof hint.sidebarPagination === "boolean"
      ? hint.sidebarPagination
      : null;
  const childrenSummary = hint?.childrenSummary === true;

  const sidebarPagination = bootSidebarPagination ?? hintSidebarPagination;
  if (sidebarPagination === null) {
    return null;
  }
  return { sidebarPagination, childrenSummary };
}

export function getSidebarPaginationShellHint(
  doc: Document | undefined = typeof document === "undefined"
    ? undefined
    : document,
): boolean | null {
  if (cachedSidebarPaginationHint !== undefined) {
    return cachedSidebarPaginationHint;
  }
  const hint = readSidebarBootstrapShellHint(doc);
  if (doc !== undefined) {
    doc.getElementById(APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID)?.remove();
  }
  cachedSidebarPaginationHint = hint?.sidebarPagination ?? null;
  return cachedSidebarPaginationHint;
}

export function buildEarlySidebarBootstrapUrl(args: {
  sidebarPagination: boolean;
  childrenSummary?: boolean;
  desktopAttentionIds?: boolean;
}): string {
  const params: string[] = [];
  if (args.childrenSummary === true) {
    params.push("children=summary");
  }
  if (args.sidebarPagination) {
    params.push("view=compact");
    if (args.desktopAttentionIds === true) {
      params.push("attention=ids");
    }
  }
  return params.length > 0
    ? `${SIDEBAR_BOOTSTRAP_PATHNAME}?${params.join("&")}`
    : SIDEBAR_BOOTSTRAP_PATHNAME;
}

export function normalizeSidebarBootstrapUrl(
  rawUrl: string,
  origin: string = typeof window === "undefined"
    ? "http://localhost"
    : window.location.origin,
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, origin);
  } catch {
    return null;
  }
  if (parsed.pathname !== SIDEBAR_BOOTSTRAP_PATHNAME) {
    return null;
  }
  const entries = [...parsed.searchParams.entries()].sort(
    ([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
  );
  if (entries.length === 0) {
    return SIDEBAR_BOOTSTRAP_PATHNAME;
  }
  return `${SIDEBAR_BOOTSTRAP_PATHNAME}?${new URLSearchParams(entries).toString()}`;
}

export function startEarlySidebarBootstrapPreload(args?: {
  doc?: Document;
  win?: EarlySidebarBootstrapWindow;
  pathname?: string;
  fetchImpl?: typeof fetch;
}): EarlySidebarBootstrapEntry | null {
  const win = args?.win ?? getEarlyBootstrapWindow();
  const doc =
    args?.doc ?? (typeof document === "undefined" ? undefined : document);
  const fetchImpl =
    args?.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (win === undefined || doc === undefined || fetchImpl === undefined) {
    return null;
  }
  const pathname = args?.pathname ?? win.location.pathname;
  if (!shouldPreloadSidebarBootstrapPath(pathname)) {
    return null;
  }
  const access = parseJsonScriptElement(doc, APP_SHELL_ACCESS_ELEMENT_ID);
  if (access?.authenticated !== true) {
    return null;
  }
  const hint = readSidebarBootstrapShellHint(doc);
  const url = buildEarlySidebarBootstrapUrl({
    sidebarPagination: hint?.sidebarPagination === true,
    childrenSummary: hint?.childrenSummary === true,
    desktopAttentionIds:
      win.bbDesktop !== undefined &&
      win.bbDesktop.setAttentionThreads !== undefined,
  });
  const init: FetchPriorityRequestInit = {
    cache: "no-cache",
    priority: "low",
    headers: { [APP_SURFACE_HEADER_NAME]: resolveEarlyAppSurface(win) },
  };
  const promise = fetchImpl(url, init);
  promise.catch(() => {});
  const entry: EarlySidebarBootstrapEntry = { url, promise };
  win[EARLY_SIDEBAR_BOOTSTRAP_GLOBAL] = entry;
  return entry;
}

function createAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) {
    return signal.reason;
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

function raceWithAbortSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | null | undefined,
): Promise<T> {
  if (signal === null || signal === undefined) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function resolveRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function resolveRequestMethod(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): string {
  if (init?.method !== undefined) {
    return init.method.toUpperCase();
  }
  if (typeof input !== "string" && !(input instanceof URL)) {
    return input.method.toUpperCase();
  }
  return "GET";
}

export function consumeEarlySidebarBootstrap(
  expectedUrl: string,
  signal?: AbortSignal | null,
): Promise<Response> | null {
  const win = getEarlyBootstrapWindow();
  if (win === undefined) {
    return null;
  }
  const entry = win[EARLY_SIDEBAR_BOOTSTRAP_GLOBAL];
  if (entry === undefined) {
    return null;
  }
  const normalizedExpected = normalizeSidebarBootstrapUrl(expectedUrl);
  if (normalizedExpected === null) {
    return null;
  }
  delete win[EARLY_SIDEBAR_BOOTSTRAP_GLOBAL];
  if (entry.promise === undefined) {
    entry.cancel?.();
    return null;
  }
  if (signal?.aborted) {
    return null;
  }
  const normalizedActual = normalizeSidebarBootstrapUrl(entry.url);
  if (normalizedActual === null || normalizedActual !== normalizedExpected) {
    return null;
  }
  return raceWithAbortSignal(entry.promise, signal);
}

export function createEarlySidebarBootstrapFetch(
  fallbackFetch: typeof fetch,
): typeof fetch {
  return (input, init) => {
    if (resolveRequestMethod(input, init) !== "GET") {
      return fallbackFetch(input, init);
    }
    const signal =
      init?.signal ??
      (typeof input !== "string" && !(input instanceof URL)
        ? input.signal
        : undefined);
    const early = consumeEarlySidebarBootstrap(
      resolveRequestUrl(input),
      signal,
    );
    if (early === null) {
      return fallbackFetch(input, init);
    }
    return early.catch((error) => {
      if (signal?.aborted) {
        throw error;
      }
      return fallbackFetch(input, init);
    });
  };
}

export interface SidebarBootstrapSystemConfigState {
  readonly isPending: boolean;
  readonly data:
    | { readonly experiments: { readonly sidebarPagination: boolean } }
    | undefined;
}

export function useSidebarBootstrapSystemConfig(
  options?: QueryOptions,
): SidebarBootstrapSystemConfigState {
  const config = useSystemConfig(options);
  if (config.data !== undefined) {
    return config;
  }
  const hint = getSidebarPaginationShellHint();
  if (hint === null) {
    return config;
  }
  return {
    isPending: false,
    data: {
      experiments: {
        sidebarPagination: hint,
      },
    },
  };
}

export function resetEarlySidebarBootstrapForTest(): void {
  cachedSidebarPaginationHint = undefined;
  const win = getEarlyBootstrapWindow();
  if (win !== undefined) {
    win[EARLY_SIDEBAR_BOOTSTRAP_GLOBAL]?.cancel?.();
    delete win[EARLY_SIDEBAR_BOOTSTRAP_GLOBAL];
  }
}
