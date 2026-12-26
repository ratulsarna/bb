const preloadedUrls = new Set<string>();

function isPluginOrSettingsPathname(): boolean {
  if (typeof window === "undefined") return false;
  const pathname = window.location.pathname;
  return (
    pathname === "/plugins" ||
    pathname.startsWith("/plugins/") ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/")
  );
}

function hasExistingScriptPreload(url: string): boolean {
  if (typeof document === "undefined" || document.head === null) return false;
  for (const link of document.head.querySelectorAll("link[href]")) {
    if (link.getAttribute("href") !== url) continue;
    const rel = link.getAttribute("rel");
    if (rel === "modulepreload") return true;
    if (
      rel === "preload" &&
      (link.getAttribute("as") === "script" ||
        (link instanceof HTMLLinkElement && link.as === "script"))
    ) {
      return true;
    }
  }
  return false;
}

export function prefetchPluginModule(url: string): void {
  if (preloadedUrls.has(url)) return;
  preloadedUrls.add(url);
  if (hasExistingScriptPreload(url)) return;
  const link = document.createElement("link");
  if (isPluginOrSettingsPathname()) {
    link.rel = "preload";
    link.setAttribute("as", "script");
    link.crossOrigin = "anonymous";
  } else {
    link.rel = "modulepreload";
  }
  link.href = url;
  link.onload = () => link.remove();
  link.onerror = () => link.remove();
  document.head.appendChild(link);
}

export function resetPluginModulePreloadForTest(): void {
  preloadedUrls.clear();
}
