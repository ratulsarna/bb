const preloadedUrls = new Set<string>();

function hasExistingModulePreload(url: string): boolean {
  if (typeof document === "undefined" || document.head === null) return false;
  for (const link of document.head.querySelectorAll(
    'link[rel="modulepreload"]',
  )) {
    if (link.getAttribute("href") === url) return true;
  }
  return false;
}

export function prefetchPluginModule(url: string): void {
  if (preloadedUrls.has(url)) return;
  preloadedUrls.add(url);
  if (hasExistingModulePreload(url)) return;
  const link = document.createElement("link");
  link.rel = "modulepreload";
  link.href = url;
  link.onload = () => link.remove();
  link.onerror = () => link.remove();
  document.head.appendChild(link);
}
