// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginIdSchema } from "@bb/domain";

async function freshKeepPluginScopeAttributes(): Promise<() => void> {
  vi.resetModules();
  const module = await import("./plugin-scope-attributes");
  return module.keepPluginScopeAttributes;
}

function settleMutations(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function scopeAttributes(element: Element): string[] {
  return element
    .getAttributeNames()
    .filter((name) => name.startsWith("data-bb-plugin-scope-"));
}

describe("keepPluginScopeAttributes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("gives every element a plugin labels the old way its scope attribute", async () => {
    const existing = document.createElement("div");
    existing.setAttribute("data-bb-plugin", "early");
    document.body.append(existing);

    const keepPluginScopeAttributes = await freshKeepPluginScopeAttributes();
    keepPluginScopeAttributes();
    expect(scopeAttributes(existing)).toEqual(["data-bb-plugin-scope-early"]);

    const slot = document.createElement("div");
    slot.dataset.bbPluginRoot = "";
    slot.dataset.bbPlugin = "gone-fishing";
    const nested = document.createElement("section");
    nested.setAttribute("data-bb-plugin", "nested");
    slot.append(nested);
    document.body.append(slot);
    const later = document.createElement("div");
    document.body.append(later);
    await settleMutations();
    later.dataset.bbPlugin = "later";
    await settleMutations();

    expect(scopeAttributes(slot)).toEqual([
      "data-bb-plugin-scope-gone-fishing",
    ]);
    expect(scopeAttributes(nested)).toEqual(["data-bb-plugin-scope-nested"]);
    expect(scopeAttributes(later)).toEqual(["data-bb-plugin-scope-later"]);
  });

  it("moves the scope attribute when an element changes plugin and skips invalid ids", async () => {
    const keepPluginScopeAttributes = await freshKeepPluginScopeAttributes();
    keepPluginScopeAttributes();
    const element = document.createElement("div");
    element.setAttribute("data-bb-plugin", "first");
    const invalid = document.createElement("div");
    invalid.setAttribute("data-bb-plugin", "Not A Plugin");
    document.body.append(element, invalid);
    await settleMutations();

    element.setAttribute("data-bb-plugin", "second");
    await settleMutations();

    expect(scopeAttributes(element)).toEqual(["data-bb-plugin-scope-second"]);
    expect(scopeAttributes(invalid)).toEqual([]);
  });

  it("scopes portaled and nested plugin elements with zero querySelectorAll and zero Zod calls on DOM mutations", async () => {
    const elementQsaSpy = vi.spyOn(Element.prototype, "querySelectorAll");
    const documentQsaSpy = vi.spyOn(Document.prototype, "querySelectorAll");
    const safeParseSpy = vi.spyOn(pluginIdSchema, "safeParse");

    const keepPluginScopeAttributes = await freshKeepPluginScopeAttributes();
    keepPluginScopeAttributes();

    const messageRoot = document.createElement("article");
    document.body.append(messageRoot);
    for (let i = 0; i < 60; i += 1) {
      const paragraph = document.createElement("p");
      const span = document.createElement("span");
      span.textContent = `delta-${i}`;
      const code = document.createElement("code");
      code.textContent = `token_${i}`;
      paragraph.append(span, code);
      messageRoot.append(paragraph);
    }

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.append(path);
    messageRoot.append(svg);

    const portalWrapper = document.createElement("div");
    portalWrapper.setAttribute("data-radix-popper-content-wrapper", "");
    const portaledOverlay = document.createElement("div");
    portaledOverlay.setAttribute("data-bb-portaled-overlay", "");
    portaledOverlay.setAttribute("data-bb-plugin", "portal-plugin");
    const nestedPlugin = document.createElement("section");
    nestedPlugin.setAttribute("data-bb-plugin", "nested-portal-plugin");
    portaledOverlay.append(nestedPlugin);
    portalWrapper.append(portaledOverlay);
    document.body.append(portalWrapper);

    await settleMutations();

    expect(scopeAttributes(portaledOverlay)).toEqual([
      "data-bb-plugin-scope-portal-plugin",
    ]);
    expect(scopeAttributes(nestedPlugin)).toEqual([
      "data-bb-plugin-scope-nested-portal-plugin",
    ]);
    expect(elementQsaSpy).not.toHaveBeenCalled();
    expect(documentQsaSpy).not.toHaveBeenCalled();
    expect(safeParseSpy).not.toHaveBeenCalled();
  });
});
