const preloadedUrls = new Set<string>();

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
  link.rel = "modulepreload";
  link.href = url;
  link.onload = () => link.remove();
  link.onerror = () => link.remove();
  document.head.appendChild(link);
}
