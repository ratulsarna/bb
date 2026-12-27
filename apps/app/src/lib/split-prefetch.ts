const MAX_CONCURRENT_PRELOADS = 2;
const MAX_CONCURRENT_ASSET_FETCHES = 2;
const INITIAL_IDLE_TIMEOUT_MS = 1000;
const NEXT_IDLE_TIMEOUT_MS = 250;
const INTER_PRELOAD_YIELD_MS = 32;
const PRELOAD_SLOT_RELEASE_MS = 250;
const INTERACTION_QUIET_MS = 400;
const MIN_IDLE_REMAINING_MS = 8;

const requested = new Set<string>();
const importing = new Set<string>();
const downloads = new Map<string, Promise<void>>();

const preloadQueue = new Set<() => Promise<void>>();
let preloadingStarted = false;
let hasDrainedOnce = false;
let drainScheduled = false;
let drainToken = 0;
let activePreloads = 0;
let pendingCriticalLoads = 0;
let preloadHolds = 0;
let interactionQuietUntil = 0;
let interactionListenersAttached = false;
let scheduledRafId: number | null = null;
let scheduledIdleId: number | null = null;
let scheduledTimeoutId: number | null = null;
let yieldTimerId: number | null = null;
let interactionResumeTimerId: number | null = null;
const settledWaiters: Array<() => void> = [];
const backgroundResumeWaiters: Array<() => void> = [];

function isInteractionQuietActive(): boolean {
  return Date.now() < interactionQuietUntil;
}

function isBackgroundPreloadPaused(): boolean {
  return (
    pendingCriticalLoads > 0 || preloadHolds > 0 || isInteractionQuietActive()
  );
}

function notifyBackgroundResumeWaiters(): void {
  if (backgroundResumeWaiters.length === 0) return;
  for (const resolve of backgroundResumeWaiters.splice(0)) resolve();
}

function waitForBackgroundResumeOrImport(id: string): Promise<void> {
  if (importing.has(id) || !isBackgroundPreloadPaused()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onWake = () => {
      if (importing.has(id) || !isBackgroundPreloadPaused()) {
        resolve();
        return;
      }
      backgroundResumeWaiters.push(onWake);
    };
    backgroundResumeWaiters.push(onWake);
  });
}

function supportsModulePreload(): boolean {
  if (typeof document === "undefined") return false;
  const link = document.createElement("link");
  return (
    typeof link.relList?.supports === "function" &&
    link.relList.supports("modulepreload")
  );
}

function preloadModuleLink(url: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.crossOrigin = "anonymous";
    link.setAttribute("fetchpriority", "low");
    link.href = url;
    const cleanup = () => {
      link.onload = null;
      link.onerror = null;
      link.remove();
    };
    link.onload = () => {
      cleanup();
      resolve();
    };
    link.onerror = () => {
      cleanup();
      reject(new Error(`Prefetch failed: ${url}`));
    };
    document.head.append(link);
  });
}

async function fetchSplitAsset(path: string): Promise<void> {
  const url = new URL(path, document.baseURI).href;
  if (requested.has(url) || performance.getEntriesByName(url).length > 0)
    return;
  requested.add(url);
  try {
    if (supportsModulePreload()) {
      await preloadModuleLink(url);
      return;
    }
    const response = await fetch(url, {
      mode: "cors",
      credentials: "same-origin",
      cache: "force-cache",
      priority: "low",
    });
    if (!response.ok) throw new Error(`Prefetch failed: ${response.status}`);
    await response.arrayBuffer();
  } catch {
    requested.delete(url);
  }
}

async function downloadSplitAssets(id: string): Promise<void> {
  const data = document.getElementById(`bb-prefetch-${id}`)?.textContent;
  if (!data) return;
  const urls: unknown = JSON.parse(data);
  if (!Array.isArray(urls) || !urls.every((url) => typeof url === "string"))
    return;
  if (urls.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(MAX_CONCURRENT_ASSET_FETCHES, urls.length);
  const runWorker = async () => {
    while (nextIndex < urls.length) {
      if (importing.has(id)) return;
      if (nextIndex > 0 && isBackgroundPreloadPaused()) {
        await waitForBackgroundResumeOrImport(id);
        if (importing.has(id)) return;
      }
      const index = nextIndex;
      nextIndex += 1;
      const path = urls[index];
      if (path === undefined) return;
      await fetchSplitAsset(path);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
}

export function prepareSplitImport(id: string): Promise<void> {
  importing.add(id);
  notifyBackgroundResumeWaiters();
  return downloads.get(id) ?? Promise.resolve();
}

export async function downloadSplit(id: string): Promise<void> {
  if (importing.has(id)) return;
  let pending = downloads.get(id);
  if (pending === undefined) {
    pending = downloadSplitAssets(id).catch(() => undefined);
    downloads.set(id, pending);
  }
  await pending;
}

function cancelPendingDrainTimers(): void {
  drainToken += 1;
  drainScheduled = false;
  if (scheduledRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(scheduledRafId);
    scheduledRafId = null;
  }
  if (
    scheduledIdleId !== null &&
    typeof window !== "undefined" &&
    typeof window.cancelIdleCallback === "function"
  ) {
    window.cancelIdleCallback(scheduledIdleId);
    scheduledIdleId = null;
  }
  if (scheduledTimeoutId !== null && typeof window !== "undefined") {
    window.clearTimeout(scheduledTimeoutId);
    scheduledTimeoutId = null;
  }
  if (yieldTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(yieldTimerId);
    yieldTimerId = null;
  }
}

function scheduleInteractionResume(): void {
  if (typeof window === "undefined") return;
  if (interactionResumeTimerId !== null) {
    window.clearTimeout(interactionResumeTimerId);
    interactionResumeTimerId = null;
  }
  const remaining = Math.max(0, interactionQuietUntil - Date.now());
  interactionResumeTimerId = window.setTimeout(() => {
    interactionResumeTimerId = null;
    if (isInteractionQuietActive()) {
      scheduleInteractionResume();
      return;
    }
    notifyBackgroundResumeWaiters();
    if (preloadingStarted && preloadQueue.size > 0) {
      scheduleDrain(!hasDrainedOnce);
    }
  }, remaining);
}

function onUserInteraction(): void {
  interactionQuietUntil = Date.now() + INTERACTION_QUIET_MS;
  cancelPendingDrainTimers();
  scheduleInteractionResume();
}

function attachInteractionListeners(): void {
  if (interactionListenersAttached || typeof window === "undefined") return;
  interactionListenersAttached = true;
  const options: AddEventListenerOptions = { capture: true, passive: true };
  window.addEventListener("pointerdown", onUserInteraction, options);
  window.addEventListener("keydown", onUserInteraction, options);
}

function resolveSettledWaitersAfterRender(): void {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (pendingCriticalLoads > 0) return;
      for (const resolve of settledWaiters.splice(0)) resolve();
    });
  });
}

export function trackCriticalLoad<T>(load: Promise<T>): Promise<T> {
  pendingCriticalLoads += 1;
  cancelPendingDrainTimers();
  const settle = () => {
    pendingCriticalLoads -= 1;
    if (pendingCriticalLoads > 0) return;
    resolveSettledWaitersAfterRender();
    notifyBackgroundResumeWaiters();
    if (preloadingStarted) scheduleDrain(!hasDrainedOnce);
  };
  load.then(settle, settle);
  return load;
}

export function whenCriticalLoadsSettled(): Promise<void> {
  const settled = new Promise<void>((resolve) => settledWaiters.push(resolve));
  if (pendingCriticalLoads === 0) resolveSettledWaitersAfterRender();
  return settled;
}

export function holdSplitPreloads(): () => void {
  preloadHolds += 1;
  cancelPendingDrainTimers();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    preloadHolds -= 1;
    if (preloadHolds === 0) {
      notifyBackgroundResumeWaiters();
      if (preloadingStarted) scheduleDrain(!hasDrainedOnce);
    }
  };
}

function popNextPreload(): (() => Promise<void>) | undefined {
  const next = preloadQueue.values().next();
  if (next.done) return undefined;
  preloadQueue.delete(next.value);
  return next.value;
}

function scheduleNextSlice(): void {
  if (
    typeof window === "undefined" ||
    yieldTimerId !== null ||
    drainScheduled ||
    !preloadingStarted ||
    preloadQueue.size === 0 ||
    activePreloads >= MAX_CONCURRENT_PRELOADS
  ) {
    return;
  }
  if (pendingCriticalLoads > 0 || preloadHolds > 0) return;
  if (isInteractionQuietActive()) {
    scheduleInteractionResume();
    return;
  }
  const token = ++drainToken;
  yieldTimerId = window.setTimeout(() => {
    if (token !== drainToken) return;
    yieldTimerId = null;
    scheduleDrain(false);
  }, INTER_PRELOAD_YIELD_MS);
}

function drainPreloadSlice(token: number, deadline?: IdleDeadline): void {
  if (token !== drainToken) return;
  drainScheduled = false;
  scheduledIdleId = null;
  scheduledTimeoutId = null;
  if (
    !preloadingStarted ||
    pendingCriticalLoads > 0 ||
    preloadHolds > 0 ||
    activePreloads >= MAX_CONCURRENT_PRELOADS
  ) {
    return;
  }
  if (isInteractionQuietActive()) {
    scheduleInteractionResume();
    return;
  }
  if (
    deadline !== undefined &&
    !deadline.didTimeout &&
    deadline.timeRemaining() < MIN_IDLE_REMAINING_MS
  ) {
    scheduleDrain(false);
    return;
  }
  const warm = popNextPreload();
  if (warm === undefined) return;
  hasDrainedOnce = true;
  activePreloads += 1;
  let slotReleased = false;
  let slotTimer: number | null = null;
  const releaseSlot = () => {
    if (slotReleased) return;
    slotReleased = true;
    if (slotTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(slotTimer);
      slotTimer = null;
    }
    activePreloads -= 1;
    if (preloadQueue.size > 0 && preloadingStarted) {
      scheduleNextSlice();
    }
  };
  if (typeof window !== "undefined") {
    slotTimer = window.setTimeout(releaseSlot, PRELOAD_SLOT_RELEASE_MS);
  }
  if (preloadQueue.size > 0 && activePreloads < MAX_CONCURRENT_PRELOADS) {
    scheduleNextSlice();
  }
  void Promise.resolve()
    .then(warm)
    .catch(() => undefined)
    .finally(releaseSlot);
}

function scheduleIdleOrTimer(token: number, initial: boolean): void {
  if (token !== drainToken || typeof window === "undefined") return;
  const timeout = initial ? INITIAL_IDLE_TIMEOUT_MS : NEXT_IDLE_TIMEOUT_MS;
  if (typeof window.requestIdleCallback === "function") {
    scheduledIdleId = window.requestIdleCallback(
      (deadline) => drainPreloadSlice(token, deadline),
      { timeout },
    );
  } else {
    scheduledTimeoutId = window.setTimeout(
      () => drainPreloadSlice(token),
      initial ? INITIAL_IDLE_TIMEOUT_MS : INTER_PRELOAD_YIELD_MS,
    );
  }
}

function scheduleDrain(initial = !hasDrainedOnce): void {
  if (
    typeof window === "undefined" ||
    drainScheduled ||
    yieldTimerId !== null ||
    !preloadingStarted ||
    preloadQueue.size === 0 ||
    pendingCriticalLoads > 0 ||
    preloadHolds > 0 ||
    activePreloads >= MAX_CONCURRENT_PRELOADS
  ) {
    return;
  }
  if (isInteractionQuietActive()) {
    scheduleInteractionResume();
    return;
  }
  drainScheduled = true;
  const token = ++drainToken;
  if (initial) {
    scheduledRafId = requestAnimationFrame(() => {
      if (token !== drainToken) return;
      scheduledRafId = requestAnimationFrame(() => {
        scheduledRafId = null;
        scheduleIdleOrTimer(token, true);
      });
    });
  } else {
    scheduleIdleOrTimer(token, false);
  }
}

export function queueSplitPreload(warm: () => Promise<void>): void {
  preloadQueue.add(warm);
  if (preloadingStarted) scheduleDrain(!hasDrainedOnce);
}

export function queueSplitDownload(id: string): void {
  queueSplitPreload(() => downloadSplit(id));
}

export function startSplitPreloading(): void {
  if (preloadingStarted) return;
  preloadingStarted = true;
  attachInteractionListeners();
  scheduleDrain(true);
}
