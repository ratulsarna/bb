// @vitest-environment jsdom
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  foreignDomMutationCount,
  installForeignDomMutationGuard,
  pluginHostNodeMoveRefusalCount,
  runWithPluginDomIsolation,
  runWithPluginDomIsolationAsync,
  uninstallForeignDomMutationGuardForTest,
} from "./foreign-dom-mutation-guard";

afterEach(() => {
  uninstallForeignDomMutationGuardForTest();
  vi.restoreAllMocks();
});

describe("foreign DOM mutation guard", () => {
  it("suppresses the removeChild that a foreign reparent turns into a throw", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const reactParent = document.createElement("div");
    const child = document.createElement("span");
    reactParent.appendChild(child);
    installForeignDomMutationGuard();

    const foreignParent = document.createElement("font");
    foreignParent.appendChild(child);

    expect(() => reactParent.removeChild(child)).not.toThrow();
    expect(foreignDomMutationCount()).toBe(1);
    expect(warn).toHaveBeenCalledOnce();
    expect(child.parentNode).toBe(foreignParent);
  });

  it("appends instead of throwing when the insertBefore reference node moved away", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const parent = document.createElement("div");
    const reference = document.createElement("span");
    parent.appendChild(reference);
    installForeignDomMutationGuard();
    document.createElement("font").appendChild(reference);

    const inserted = document.createElement("b");
    expect(() => parent.insertBefore(inserted, reference)).not.toThrow();
    expect(inserted.parentNode).toBe(parent);
    expect(foreignDomMutationCount()).toBe(1);
  });

  it("leaves well-formed calls on the native path", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();
    const parent = document.createElement("div");
    const first = document.createElement("span");
    const second = document.createElement("span");
    parent.appendChild(second);

    expect(parent.insertBefore(first, second)).toBe(first);
    expect([...parent.children]).toEqual([first, second]);
    expect(parent.removeChild(first)).toBe(first);
    expect([...parent.children]).toEqual([second]);
    expect(foreignDomMutationCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([null, undefined])(
    "preserves native append behavior for a %s insertBefore reference",
    (reference) => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const parent = document.createElement("div");
      const existing = document.createElement("span");
      const nativeInserted = document.createElement("b");
      parent.appendChild(existing);

      expect(
        Reflect.apply(parent.insertBefore, parent, [nativeInserted, reference]),
      ).toBe(nativeInserted);

      installForeignDomMutationGuard();
      const guardedInserted = document.createElement("i");
      expect(
        Reflect.apply(parent.insertBefore, parent, [
          guardedInserted,
          reference,
        ]),
      ).toBe(guardedInserted);
      expect([...parent.childNodes]).toEqual([
        existing,
        nativeInserted,
        guardedInserted,
      ]);
      expect(foreignDomMutationCount()).toBe(0);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it("suppresses replaceChild when the node it would replace has moved away", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const parent = document.createElement("div");
    const oldChild = document.createElement("span");
    parent.appendChild(oldChild);
    installForeignDomMutationGuard();
    document.createElement("font").appendChild(oldChild);

    const replacement = document.createElement("b");
    expect(() => parent.replaceChild(replacement, oldChild)).not.toThrow();
    expect(replacement.parentNode).toBe(parent);
    expect(foreignDomMutationCount()).toBe(1);
  });

  function wrapLikeFileReveal(control: HTMLElement): HTMLElement {
    const parent = control.parentNode;
    if (parent === null) throw new Error("control has no parent");
    const group = document.createElement("span");
    const button = document.createElement("button");
    button.type = "button";
    parent.insertBefore(group, control);
    group.append(control, button);
    return group;
  }

  function removeListItemAfterFileRevealWrap(): Error[] {
    const errors: Error[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container, {
      onUncaughtError: (error) => {
        errors.push(error instanceof Error ? error : new Error(String(error)));
      },
    });

    function List({ items }: { items: string[] }) {
      return (
        <div>
          {items.map((item) => (
            <button key={item} type="button" data-testid={item}>
              {item}
            </button>
          ))}
        </div>
      );
    }

    const run = (work: () => void): void => {
      try {
        act(work);
      } catch (error) {
        errors.push(error instanceof Error ? error : new Error(String(error)));
      }
    };

    run(() =>
      root.render(<List items={["src/a.ts", "src/b.ts", "src/c.ts"]} />),
    );
    const middle = container.querySelector("[data-testid='src/b.ts']");
    expect(middle).toBeInstanceOf(HTMLElement);
    wrapLikeFileReveal(middle as HTMLElement);

    run(() => root.render(<List items={["src/a.ts", "src/c.ts"]} />));
    run(() => root.unmount());
    container.remove();
    return errors;
  }

  it("keeps a File Reveal wrap from crashing when a list item is removed", () => {
    const unguarded = removeListItemAfterFileRevealWrap();
    expect(unguarded.length).toBeGreaterThan(0);
    expect(unguarded[0]?.message).toMatch(/not a child of this node/);

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();
    expect(removeListItemAfterFileRevealWrap()).toEqual([]);
    expect(foreignDomMutationCount()).toBeGreaterThan(0);
  });

  it("stops a plugin content script from stealing a React-owned node", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <a href="?path=src/app.ts" data-testid="file-link">
          src/app.ts
        </a>,
      );
    });
    const link = container.querySelector("[data-testid='file-link']");
    expect(link).toBeInstanceOf(HTMLAnchorElement);
    const reactParent = link!.parentNode;
    expect(reactParent).not.toBeNull();

    runWithPluginDomIsolation(() => {
      wrapLikeFileReveal(link as HTMLElement);
    }, "file-reveal");

    expect(link!.parentNode).toBe(reactParent);
    expect(pluginHostNodeMoveRefusalCount()).toBe(1);
    expect(container.querySelector("button")).not.toBeNull();

    act(() => root.unmount());
    container.remove();
  });

  it("keeps a MutationObserver created by a plugin from stealing nodes later", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<div data-testid="host-list" />);
    });
    const hostList = container.querySelector("[data-testid='host-list']");
    expect(hostList).toBeInstanceOf(HTMLElement);

    runWithPluginDomIsolation(() => {
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof HTMLAnchorElement) wrapLikeFileReveal(node);
          }
        }
      });
      observer.observe(hostList!, { childList: true });
    }, "file-reveal");

    act(() => {
      root.render(
        <div data-testid="host-list">
          <a href="?path=src/later.ts" data-testid="late-link">
            src/later.ts
          </a>
        </div>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const lateLink = container.querySelector("[data-testid='late-link']");
    expect(lateLink).toBeInstanceOf(HTMLAnchorElement);
    expect(lateLink!.parentNode).toBe(hostList);
    expect(pluginHostNodeMoveRefusalCount()).toBeGreaterThan(0);

    act(() => root.unmount());
    container.remove();
  });

  it("stops replaceChildren from adopting a React-owned node", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <a href="?path=src/app.ts" data-testid="replace-link">
          src/app.ts
        </a>,
      );
    });
    const link = container.querySelector("[data-testid='replace-link']");
    expect(link).toBeInstanceOf(HTMLAnchorElement);
    const reactParent = link!.parentNode;

    runWithPluginDomIsolation(() => {
      const group = document.createElement("span");
      reactParent!.insertBefore(group, link);
      group.replaceChildren(link!);
    }, "file-reveal");

    expect(link!.parentNode).toBe(reactParent);
    expect(pluginHostNodeMoveRefusalCount()).toBeGreaterThan(0);

    act(() => root.unmount());
    container.remove();
  });

  it("keeps isolation across await and event listeners", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <a href="?path=src/app.ts" data-testid="await-link">
          src/app.ts
        </a>,
      );
    });
    const link = container.querySelector("[data-testid='await-link']");
    expect(link).toBeInstanceOf(HTMLAnchorElement);
    const reactParent = link!.parentNode;
    const trigger = document.createElement("button");
    container.append(trigger);

    await runWithPluginDomIsolationAsync(async () => {
      await Promise.resolve();
      wrapLikeFileReveal(link as HTMLElement);
    }, "file-reveal");
    expect(link!.parentNode).toBe(reactParent);

    runWithPluginDomIsolation(() => {
      trigger.addEventListener("click", () => {
        wrapLikeFileReveal(link as HTMLElement);
      });
    }, "file-reveal");
    trigger.click();
    expect(link!.parentNode).toBe(reactParent);
    expect(pluginHostNodeMoveRefusalCount()).toBeGreaterThan(0);

    act(() => root.unmount());
    container.remove();
  });

  it("lets React commit into its root and portal containers while an async plugin mount is pending", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();

    const container = document.createElement("div");
    const portalTarget = document.createElement("div");
    document.body.append(container, portalTarget);
    const root = createRoot(container);
    act(() => {
      root.render(<span data-testid="before-mount" />);
    });

    let finishMount: () => void = () => undefined;
    const mount = runWithPluginDomIsolationAsync(
      () => new Promise<void>((resolve) => (finishMount = resolve)),
      "slow-mount",
    );
    await act(async () => {
      root.render(
        <>
          <div data-testid="overlays" />
          {createPortal(<div data-testid="portal-child" />, portalTarget)}
        </>,
      );
    });

    expect(container.querySelector("[data-testid='overlays']")).toBeInstanceOf(
      HTMLDivElement,
    );
    expect(
      portalTarget.querySelector("[data-testid='portal-child']"),
    ).toBeInstanceOf(HTMLDivElement);
    expect(pluginHostNodeMoveRefusalCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();

    finishMount();
    await mount;
    act(() => root.unmount());
    container.remove();
    portalTarget.remove();
  });

  it("preserves MutationObserver subclass identity", () => {
    installForeignDomMutationGuard();
    class ExtraObserver extends MutationObserver {}
    const observer = new ExtraObserver(() => undefined);
    expect(observer).toBeInstanceOf(ExtraObserver);
    expect(observer).toBeInstanceOf(MutationObserver);
    observer.disconnect();
  });

  it("does not leak callback isolation to concurrent app ticks during async mount await", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <a href="?path=src/app.ts" data-testid="concurrent-link">
          src/app.ts
        </a>,
      );
    });
    const link = container.querySelector(
      "[data-testid='concurrent-link']",
    ) as HTMLAnchorElement;
    const reactParent = link.parentNode!;
    const foreign = document.createElement("span");

    const checkIsolated = (): boolean => {
      const before = pluginHostNodeMoveRefusalCount();
      foreign.appendChild(link);
      const after = pluginHostNodeMoveRefusalCount();
      if (link.parentNode !== reactParent) {
        reactParent.appendChild(link);
      }
      return after > before;
    };

    const pluginTrigger = document.createElement("button");
    let finishMount: () => void = () => undefined;
    const mount = runWithPluginDomIsolationAsync(async () => {
      pluginTrigger.addEventListener("click", () => {
        wrapLikeFileReveal(link);
      });
      await new Promise<void>((resolve) => {
        finishMount = resolve;
      });
    }, "slow-plugin");

    const appTrigger = document.createElement("button");
    let listenerIsolated = false;
    appTrigger.addEventListener("click", () => {
      listenerIsolated = checkIsolated();
    });

    let timeoutIsolated = false;
    const timeoutDone = new Promise<void>((resolve) => {
      window.setTimeout(() => {
        timeoutIsolated = checkIsolated();
        resolve();
      }, 5);
    });

    let microtaskInnerTrigger: HTMLButtonElement | null = null;
    let microtaskIsolated = false;
    const microtaskDone = new Promise<void>((resolve) => {
      window.queueMicrotask(() => {
        microtaskInnerTrigger = document.createElement("button");
        microtaskInnerTrigger.addEventListener("click", () => {
          microtaskIsolated = checkIsolated();
        });
        resolve();
      });
    });

    const obsTarget = document.createElement("div");
    let observerIsolated = false;
    let finishObserver: () => void = () => undefined;
    const observerDone = new Promise<void>((resolve) => {
      finishObserver = resolve;
    });
    const observer = new MutationObserver(() => {
      observerIsolated = checkIsolated();
      observer.disconnect();
      finishObserver();
    });
    observer.observe(obsTarget, { childList: true });

    await microtaskDone;
    finishMount();
    await mount;

    appTrigger.click();
    microtaskInnerTrigger!.click();
    await timeoutDone;
    obsTarget.appendChild(document.createElement("i"));
    await observerDone;

    expect(listenerIsolated).toBe(false);
    expect(timeoutIsolated).toBe(false);
    expect(microtaskIsolated).toBe(false);
    expect(observerIsolated).toBe(false);

    pluginTrigger.click();
    expect(link.parentNode).toBe(reactParent);
    expect(pluginHostNodeMoveRefusalCount()).toBe(1);

    act(() => root.unmount());
    container.remove();
  });

  it("caches React fiber keys after first sight and falls back when a new key appears", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installForeignDomMutationGuard();

    const reactParent = document.createElement("div");
    (reactParent as unknown as Record<string, unknown>)["__reactContainer$a1"] =
      {};
    const first = document.createElement("span");
    (first as unknown as Record<string, unknown>)["__reactFiber$a1"] = {};
    const second = document.createElement("span");
    (second as unknown as Record<string, unknown>)["__reactFiber$a1"] = {};
    const third = document.createElement("span");
    (third as unknown as Record<string, unknown>)["__reactFiber$b2"] = {};

    const spy = vi.spyOn(Object, "getOwnPropertyNames");

    runWithPluginDomIsolation(() => {
      reactParent.appendChild(first);
      const callsAfterFirst = spy.mock.calls.length;
      expect(callsAfterFirst).toBe(1);

      reactParent.appendChild(second);
      expect(spy.mock.calls.length).toBe(callsAfterFirst);

      const foreign = document.createElement("div");
      foreign.appendChild(second);
      expect(second.parentNode).toBe(reactParent);
      expect(spy.mock.calls.length).toBe(callsAfterFirst);

      reactParent.appendChild(third);
      foreign.appendChild(third);
      expect(third.parentNode).toBe(reactParent);
    }, "cache-test");

    expect(pluginHostNodeMoveRefusalCount()).toBe(2);
  });
});
