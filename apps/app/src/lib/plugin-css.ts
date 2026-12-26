import { HOST_TAILWIND_VERSION } from "@bb/plugin-build/host-tailwind-version";
import { useInsertionEffect } from "react";
import { keepPluginScopeAttributes } from "./plugin-scope-attributes";

const CSS_MARKER = "data-bb-plugin-css";
const CSS_PRELOAD_MARKER = "data-bb-plugin-css-preload";
const CSS_PREFETCH_MARKER = "data-bb-plugin-css-prefetch";
const CSS_PENDING_HIDE_MARKER = "data-bb-plugin-css-pending";
const CSS_RELEASE_GRACE_MS = 1_500;
const CSS_PENDING_HIDE_TIMEOUT_MS = 1_500;

interface PluginCssRecord {
  consumers: number;
  cleanupEpoch: number;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  lazyCss: boolean;
  loadedUrl: string | null;
  pendingHideStyle: HTMLStyleElement | null;
  pendingHideTimer: ReturnType<typeof setTimeout> | null;
  pendingStylesheet: HTMLLinkElement | null;
  preload: HTMLLinkElement | null;
  stylesheet: HTMLLinkElement | null;
  url: string | null;
  settleWaiters: Array<{ url: string; resolve: () => void }>;
}

interface PrefetchedCssEntry {
  link: HTMLLinkElement | null;
  status: "pending" | "loaded" | "failed";
  waiters: Array<() => void>;
}

const recordsByPluginId = new Map<string, PluginCssRecord>();
const prefetchedByScopedUrl = new Map<string, PrefetchedCssEntry>();

function recordFor(pluginId: string): PluginCssRecord {
  const existing = recordsByPluginId.get(pluginId);
  if (existing !== undefined) return existing;
  const created: PluginCssRecord = {
    consumers: 0,
    cleanupEpoch: 0,
    cleanupTimer: null,
    lazyCss: false,
    loadedUrl: null,
    pendingHideStyle: null,
    pendingHideTimer: null,
    pendingStylesheet: null,
    preload: null,
    stylesheet: null,
    url: null,
    settleWaiters: [],
  };
  recordsByPluginId.set(pluginId, created);
  return created;
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

function clearPendingHide(record: PluginCssRecord): void {
  if (record.pendingHideTimer !== null) {
    clearTimeout(record.pendingHideTimer);
    record.pendingHideTimer = null;
  }
  record.pendingHideStyle?.remove();
  record.pendingHideStyle = null;
}

function installPendingHide(pluginId: string, record: PluginCssRecord): void {
  if (record.pendingHideStyle !== null) return;
  const style = document.createElement("style");
  style.setAttribute(CSS_PENDING_HIDE_MARKER, pluginId);
  style.textContent = `[data-bb-plugin="${escapeAttributeValue(pluginId)}"]{visibility:hidden!important}`;
  record.pendingHideStyle = style;
  document.head.appendChild(style);
  record.pendingHideTimer = setTimeout(() => {
    clearPendingHide(record);
  }, CSS_PENDING_HIDE_TIMEOUT_MS);
}

function linkUrl(link: HTMLLinkElement | null): string | null {
  return link?.getAttribute("href") ?? null;
}

function removeLink(link: HTMLLinkElement | null): void {
  link?.remove();
}

function warnLoadFailure(pluginId: string, url: string): void {
  console.warn(`bb plugin "${pluginId}": failed to load stylesheet ${url}`);
}

function settle(
  record: PluginCssRecord,
  matches: (url: string) => boolean,
): void {
  const settled = record.settleWaiters.filter((waiter) => matches(waiter.url));
  record.settleWaiters = record.settleWaiters.filter(
    (waiter) => !matches(waiter.url),
  );
  for (const waiter of settled) waiter.resolve();
}

function whenStylesheetSettled(
  record: PluginCssRecord,
  url: string,
): Promise<void> {
  if (record.loadedUrl === url) return Promise.resolve();
  return new Promise((resolve) => {
    record.settleWaiters.push({ url, resolve });
  });
}

function startPreload(
  pluginId: string,
  record: PluginCssRecord,
  url: string,
  speculative = false,
): void {
  if (record.loadedUrl === url || linkUrl(record.preload) === url) return;
  removeLink(record.preload);
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "style";
  if (speculative) link.fetchPriority = "low";
  link.href = url;
  link.setAttribute(CSS_PRELOAD_MARKER, pluginId);
  record.preload = link;
  link.onload = () => {
    link.remove();
    if (record.preload === link) record.preload = null;
    if (record.url === url) {
      record.loadedUrl = url;
      if (record.consumers > 0) activateStylesheet(pluginId, record, url);
    }
    settle(record, (waiting) => waiting === url);
  };
  link.onerror = () => {
    link.remove();
    if (record.preload === link) record.preload = null;
    if (record.url === url) warnLoadFailure(pluginId, url);
    settle(record, (waiting) => waiting === url);
  };
  document.head.appendChild(link);
}

function activateStylesheet(
  pluginId: string,
  record: PluginCssRecord,
  url: string,
): void {
  if (linkUrl(record.pendingStylesheet) === url) return;
  if (linkUrl(record.stylesheet) === url) {
    record.loadedUrl = url;
    removeLink(record.preload);
    record.preload = null;
    return;
  }

  removeLink(record.preload);
  record.preload = null;
  removeLink(record.pendingStylesheet);

  const previous = record.stylesheet;
  if (previous === null && record.lazyCss && record.loadedUrl !== url) {
    installPendingHide(pluginId, record);
  }
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  link.setAttribute(CSS_MARKER, pluginId);
  record.pendingStylesheet = link;
  link.onload = () => {
    if (record.pendingStylesheet === link && record.url === url) {
      previous?.remove();
      record.stylesheet = link;
      record.pendingStylesheet = null;
      record.loadedUrl = url;
      clearPendingHide(record);
    } else {
      link.remove();
      if (record.pendingStylesheet === link) {
        record.pendingStylesheet = null;
        clearPendingHide(record);
      }
    }
    settle(record, (waiting) => waiting === url);
  };
  link.onerror = () => {
    link.remove();
    if (record.pendingStylesheet === link) {
      record.pendingStylesheet = null;
      clearPendingHide(record);
    }
    if (record.url === url) warnLoadFailure(pluginId, url);
    settle(record, (waiting) => waiting === url);
  };
  document.head.appendChild(link);
}

function deactivateStylesheet(record: PluginCssRecord): void {
  clearPendingHide(record);
  removeLink(record.pendingStylesheet);
  removeLink(record.stylesheet);
  record.pendingStylesheet = null;
  record.stylesheet = null;
}

function cancelDeferredDeactivate(record: PluginCssRecord): void {
  record.cleanupEpoch += 1;
  if (record.cleanupTimer !== null) {
    clearTimeout(record.cleanupTimer);
    record.cleanupTimer = null;
  }
}

function deactivateAfterFinalRelease(
  pluginId: string,
  record: PluginCssRecord,
): void {
  cancelDeferredDeactivate(record);
  const cleanupEpoch = record.cleanupEpoch;
  record.cleanupTimer = setTimeout(() => {
    record.cleanupTimer = null;
    if (record.cleanupEpoch !== cleanupEpoch || record.consumers > 0) return;
    deactivateStylesheet(record);
    if (record.url === null) {
      recordsByPluginId.delete(pluginId);
      return;
    }
    startPreload(pluginId, record, record.url, true);
  }, CSS_RELEASE_GRACE_MS);
}

function hostTailwindUrl(url: string): string {
  keepPluginScopeAttributes();
  return `${url}${url.includes("?") ? "&" : "?"}host-tailwind=${HOST_TAILWIND_VERSION}&css-scope=plugin-attribute-v1`;
}

export function prefetchPluginCss(url: string): void {
  const scopedUrl = hostTailwindUrl(url);
  const existing = prefetchedByScopedUrl.get(scopedUrl);
  if (
    existing !== undefined &&
    (existing.status === "pending" || existing.status === "loaded")
  ) {
    return;
  }
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "style";
  link.href = scopedUrl;
  link.setAttribute(CSS_PREFETCH_MARKER, "");
  const entry: PrefetchedCssEntry = {
    link,
    status: "pending",
    waiters: [],
  };
  prefetchedByScopedUrl.set(scopedUrl, entry);
  const finish = (status: "loaded" | "failed") => {
    link.remove();
    entry.link = null;
    entry.status = status;
    if (status === "failed" && prefetchedByScopedUrl.get(scopedUrl) === entry) {
      prefetchedByScopedUrl.delete(scopedUrl);
    }
    const waiters = entry.waiters.splice(0);
    for (const resolve of waiters) resolve();
  };
  link.onload = () => finish("loaded");
  link.onerror = () => finish("failed");
  document.head.appendChild(link);
}

function attachPrefetchedPreload(
  pluginId: string,
  record: PluginCssRecord,
  scopedUrl: string,
): boolean {
  const prefetched = prefetchedByScopedUrl.get(scopedUrl);
  if (prefetched === undefined) return false;
  if (prefetched.status === "loaded") {
    record.loadedUrl = scopedUrl;
    if (record.consumers > 0) activateStylesheet(pluginId, record, scopedUrl);
    return true;
  }
  if (prefetched.status === "pending") {
    prefetched.waiters.push(() => {
      if (record.url !== scopedUrl) return;
      if (prefetched.status === "loaded") {
        record.loadedUrl = scopedUrl;
        if (record.consumers > 0) {
          activateStylesheet(pluginId, record, scopedUrl);
        }
      } else {
        warnLoadFailure(pluginId, scopedUrl);
      }
      settle(record, (waiting) => waiting === scopedUrl);
    });
    return true;
  }
  return false;
}

export interface ApplyPluginCssOptions {
  preload?: boolean;
}

export function applyPluginCss(
  pluginId: string,
  url: string | null,
  options: ApplyPluginCssOptions = {},
): Promise<void> {
  const preload = options.preload ?? true;
  const record = recordFor(pluginId);
  if (url === null) {
    cancelDeferredDeactivate(record);
    record.url = null;
    record.lazyCss = false;
    record.loadedUrl = null;
    removeLink(record.preload);
    record.preload = null;
    deactivateStylesheet(record);
    settle(record, () => true);
    if (record.consumers === 0) recordsByPluginId.delete(pluginId);
    return Promise.resolve();
  }

  url = hostTailwindUrl(url);
  if (record.url === url) {
    if (preload) record.lazyCss = false;
    if (record.consumers > 0) {
      activateStylesheet(pluginId, record, url);
      return whenStylesheetSettled(record, url);
    }
    if (preload) {
      if (!attachPrefetchedPreload(pluginId, record, url)) {
        startPreload(pluginId, record, url);
      }
      return whenStylesheetSettled(record, url);
    }
    return Promise.resolve();
  }

  cancelDeferredDeactivate(record);
  record.url = url;
  record.lazyCss = !preload;
  record.loadedUrl = linkUrl(record.stylesheet) === url ? url : null;
  removeLink(record.preload);
  record.preload = null;
  settle(record, (waiting) => waiting !== url);
  if (record.consumers > 0) {
    activateStylesheet(pluginId, record, url);
    return whenStylesheetSettled(record, url);
  }
  deactivateStylesheet(record);
  if (preload) {
    if (!attachPrefetchedPreload(pluginId, record, url)) {
      startPreload(pluginId, record, url);
    }
    return whenStylesheetSettled(record, url);
  }
  return Promise.resolve();
}

export function preloadRegisteredPluginCss(
  pluginId: string,
  speculative = false,
): void {
  const record = recordsByPluginId.get(pluginId);
  if (
    record === undefined ||
    record.url === null ||
    record.consumers > 0 ||
    record.loadedUrl === record.url
  ) {
    return;
  }
  startPreload(pluginId, record, record.url, speculative);
}

export function retainPluginCss(pluginId: string): () => void {
  const record = recordFor(pluginId);
  cancelDeferredDeactivate(record);
  record.consumers += 1;
  if (record.url !== null) activateStylesheet(pluginId, record, record.url);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    record.consumers = Math.max(0, record.consumers - 1);
    if (record.consumers === 0) {
      deactivateAfterFinalRelease(pluginId, record);
    }
  };
}

export function usePluginCss(pluginId: string | null): void {
  useInsertionEffect(
    () => (pluginId === null ? undefined : retainPluginCss(pluginId)),
    [pluginId],
  );
}

export function resetPluginCssForTest(): void {
  for (const record of recordsByPluginId.values()) {
    cancelDeferredDeactivate(record);
    removeLink(record.preload);
    deactivateStylesheet(record);
    settle(record, () => true);
  }
  recordsByPluginId.clear();
  for (const entry of prefetchedByScopedUrl.values()) {
    removeLink(entry.link);
    entry.link = null;
    for (const resolve of entry.waiters.splice(0)) resolve();
  }
  prefetchedByScopedUrl.clear();
  for (const link of document.head.querySelectorAll(
    `link[${CSS_MARKER}], link[${CSS_PRELOAD_MARKER}], link[${CSS_PREFETCH_MARKER}], style[${CSS_PENDING_HIDE_MARKER}]`,
  )) {
    link.remove();
  }
}
