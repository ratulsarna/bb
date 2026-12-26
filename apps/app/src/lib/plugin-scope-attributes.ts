import { pluginScopeAttribute } from "./portal-scope";

const PLUGIN_NAME_ATTRIBUTE = "data-bb-plugin";
const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const MAX_SCOPE_ATTRIBUTE_CACHE_SIZE = 256;

const scopeAttributeCache = new Map<string, string | null>();
let observer: MutationObserver | null = null;

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}

function scopeAttributeFor(pluginId: string | null): string | null {
  if (pluginId === null || pluginId.length === 0) return null;
  const cached = scopeAttributeCache.get(pluginId);
  if (cached !== undefined) return cached;
  const attribute = PLUGIN_ID_PATTERN.test(pluginId)
    ? pluginScopeAttribute(pluginId)
    : null;
  if (scopeAttributeCache.size < MAX_SCOPE_ATTRIBUTE_CACHE_SIZE) {
    scopeAttributeCache.set(pluginId, attribute);
  }
  return attribute;
}

function addScopeAttribute(element: Element): void {
  const attribute = scopeAttributeFor(
    element.getAttribute(PLUGIN_NAME_ATTRIBUTE),
  );
  if (attribute !== null && !element.hasAttribute(attribute)) {
    element.setAttribute(attribute, "");
  }
}

function addScopeAttributesInSubtree(root: Element): void {
  if (root.hasAttribute(PLUGIN_NAME_ATTRIBUTE)) addScopeAttribute(root);
  if (root.namespaceURI === SVG_NAMESPACE) return;
  let cursor = root.firstElementChild;
  while (cursor !== null) {
    if (cursor.hasAttribute(PLUGIN_NAME_ATTRIBUTE)) addScopeAttribute(cursor);
    const child =
      cursor.namespaceURI === SVG_NAMESPACE ? null : cursor.firstElementChild;
    if (child !== null) {
      cursor = child;
      continue;
    }
    while (cursor !== root && cursor.nextElementSibling === null) {
      cursor = cursor.parentElement;
      if (cursor === null) return;
    }
    if (cursor === root) return;
    cursor = cursor.nextElementSibling;
  }
}

function hasScannedAncestor(
  element: Element,
  scannedRoots: ReadonlySet<Element>,
): boolean {
  let parent = element.parentElement;
  while (parent !== null) {
    if (scannedRoots.has(parent)) return true;
    parent = parent.parentElement;
  }
  return false;
}

function renameScopeAttribute(element: Element, oldPluginId: string | null) {
  const stale = scopeAttributeFor(oldPluginId);
  if (
    stale !== null &&
    stale !== scopeAttributeFor(element.getAttribute(PLUGIN_NAME_ATTRIBUTE))
  ) {
    element.removeAttribute(stale);
  }
  addScopeAttribute(element);
}

export function keepPluginScopeAttributes(): void {
  if (observer !== null) return;
  observer = new MutationObserver((records) => {
    let scannedRoots: Set<Element> | null = null;
    const trackRoots = records.length > 1;
    for (const record of records) {
      if (record.type === "attributes") {
        if (isElement(record.target)) {
          renameScopeAttribute(record.target, record.oldValue);
        }
        continue;
      }
      const addedNodes = record.addedNodes;
      const trackInRecord = trackRoots || addedNodes.length > 1;
      for (const node of addedNodes) {
        if (!isElement(node) || !node.isConnected) continue;
        if (node.firstElementChild === null) {
          if (node.hasAttribute(PLUGIN_NAME_ATTRIBUTE)) addScopeAttribute(node);
          continue;
        }
        if (scannedRoots !== null && hasScannedAncestor(node, scannedRoots)) {
          continue;
        }
        addScopeAttributesInSubtree(node);
        if (trackInRecord) {
          scannedRoots ??= new Set();
          scannedRoots.add(node);
        }
      }
    }
  });
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [PLUGIN_NAME_ATTRIBUTE],
  });
  addScopeAttributesInSubtree(document.documentElement);
}
