// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultAppSettings,
  type AppCommandContextKey,
  type AppCommandId,
  type AppDefaultKeybinding,
} from "@bb/domain";
import {
  AppCommandProvider,
  useAppCommandContext,
  useAppCommandHandler,
  useAppCommandRunner,
  useIsAppCommandAvailable,
} from "./AppCommandProvider";

const MOD_P = {
  key: "p",
  mod: true,
  meta: false,
  control: false,
  alt: false,
  shift: false,
};

function defaultBinding(
  command: AppCommandId,
  options: {
    all?: readonly AppCommandContextKey[];
    desktopOnly?: boolean;
    none?: readonly AppCommandContextKey[];
    unassigned?: boolean;
  } = {},
): AppDefaultKeybinding {
  return {
    command,
    desktopOnly: options.desktopOnly ?? false,
    shortcut: options.unassigned === true ? null : MOD_P,
    when: {
      all: [...(options.all ?? ["mainSurface"])],
      none: [...(options.none ?? [])],
    },
  };
}

const testState = vi.hoisted(() => ({
  isDesktop: false,
  setSplitNavigationEnabled: vi.fn(),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: {
        ...defaultAppSettings,
        showKeyboardHints: false,
      },
      keybindings: [],
      defaultKeybindings: [
        defaultBinding("thread.new", { none: ["modalOpen"] }),
        defaultBinding("thread.rename", { unassigned: true }),
        defaultBinding("pane.close", { all: ["mainSurface", "splitActive"] }),
        defaultBinding("window.new", { desktopOnly: true }),
        defaultBinding("terminal.open", {
          none: ["modalOpen", "editableFocus", "terminalFocus"],
        }),
      ],
    },
  }),
}));

vi.mock("@/lib/bb-desktop", () => ({
  getBbDesktopInfo: () =>
    testState.isDesktop
      ? {
          setSplitNavigationEnabled: testState.setSplitNavigationEnabled,
        }
      : null,
}));

function Handler({ command }: { command: AppCommandId }) {
  useAppCommandHandler(command, () => true);
  return null;
}

function SplitContext() {
  useAppCommandContext("splitActive", true);
  return null;
}

function Availability({
  command,
  target = null,
}: {
  command: AppCommandId;
  target?: EventTarget | null;
}) {
  const runner = useAppCommandRunner();
  const [answer, setAnswer] = useState("unasked");
  return (
    <button
      type="button"
      data-testid={`available-${command}`}
      onClick={() =>
        setAnswer(runner.isCommandAvailable(command, target) ? "yes" : "no")
      }
    >
      {answer}
    </button>
  );
}

function renderProvider(children: ReactNode) {
  return render(
    <MemoryRouter>
      <AppCommandProvider>{children}</AppCommandProvider>
    </MemoryRouter>,
  );
}

function availabilityOf(command: AppCommandId): string | null {
  const probe = screen.getByTestId(`available-${command}`);
  fireEvent.click(probe);
  return probe.textContent;
}

afterEach(() => {
  cleanup();
  testState.isDesktop = false;
  testState.setSplitNavigationEnabled.mockClear();
});

describe("isCommandAvailable", () => {
  it("is false while no component handles the command", () => {
    renderProvider(<Availability command="thread.new" />);
    expect(availabilityOf("thread.new")).toBe("no");
  });

  it("is true once a handler is mounted and the preconditions hold", () => {
    renderProvider(
      <>
        <Handler command="thread.new" />
        <Availability command="thread.new" />
      </>,
    );
    expect(availabilityOf("thread.new")).toBe("yes");
  });

  it("is false while an `all` precondition is unmet", () => {
    renderProvider(
      <>
        <Handler command="pane.close" />
        <Availability command="pane.close" />
      </>,
    );
    expect(availabilityOf("pane.close")).toBe("no");
  });

  it("is true once the `all` precondition's context registers", () => {
    renderProvider(
      <>
        <SplitContext />
        <Handler command="pane.close" />
        <Availability command="pane.close" />
      </>,
    );
    expect(availabilityOf("pane.close")).toBe("yes");
  });

  it("ignores `none` guards, which exist to stop chords stealing keystrokes", () => {
    renderProvider(
      <>
        <div aria-modal="true" />
        <input aria-label="query" />
        <Handler command="terminal.open" />
        <Availability
          command="terminal.open"
          target={document.createElement("input")}
        />
      </>,
    );
    expect(availabilityOf("terminal.open")).toBe("yes");
  });

  it("is true for a command the user left unbound", () => {
    renderProvider(
      <>
        <Handler command="thread.rename" />
        <Availability command="thread.rename" />
      </>,
    );
    expect(availabilityOf("thread.rename")).toBe("yes");
  });

  it("is false on the web for a desktop-only command", () => {
    renderProvider(
      <>
        <Handler command="window.new" />
        <Availability command="window.new" />
      </>,
    );
    expect(availabilityOf("window.new")).toBe("no");
  });

  it("is true on the desktop for that same command", () => {
    testState.isDesktop = true;
    renderProvider(
      <>
        <Handler command="window.new" />
        <Availability command="window.new" />
      </>,
    );
    expect(availabilityOf("window.new")).toBe("yes");
  });
});

function RenderedAvailability({ command }: { command: AppCommandId }) {
  const available = useIsAppCommandAvailable(command);
  return (
    <span data-testid={`rendered-${command}`}>{available ? "yes" : "no"}</span>
  );
}

function renderedAvailabilityOf(command: AppCommandId): string | null {
  return screen.getByTestId(`rendered-${command}`).textContent;
}

function renderWithin(children: ReactNode) {
  return (
    <MemoryRouter>
      <AppCommandProvider>{children}</AppCommandProvider>
    </MemoryRouter>
  );
}

describe("useIsAppCommandAvailable", () => {
  it("re-renders when a handler mounts or unmounts after the reader rendered", async () => {
    const { rerender } = render(
      renderWithin(<RenderedAvailability command="thread.new" />),
    );
    expect(renderedAvailabilityOf("thread.new")).toBe("no");

    rerender(
      renderWithin(
        <>
          <RenderedAvailability command="thread.new" />
          <Handler command="thread.new" />
        </>,
      ),
    );
    await act(async () => {});
    expect(renderedAvailabilityOf("thread.new")).toBe("yes");

    rerender(renderWithin(<RenderedAvailability command="thread.new" />));
    await act(async () => {});
    expect(renderedAvailabilityOf("thread.new")).toBe("no");
  });

  it("re-renders when a precondition context registers after the reader rendered", async () => {
    const { rerender } = render(
      renderWithin(
        <>
          <RenderedAvailability command="pane.close" />
          <Handler command="pane.close" />
        </>,
      ),
    );
    expect(renderedAvailabilityOf("pane.close")).toBe("no");

    rerender(
      renderWithin(
        <>
          <RenderedAvailability command="pane.close" />
          <Handler command="pane.close" />
          <SplitContext />
        </>,
      ),
    );
    await act(async () => {});
    expect(renderedAvailabilityOf("pane.close")).toBe("yes");
  });

  it("coalesces 10 rapid handler registrations in one commit into a single availability notification", async () => {
    function TenHandlers() {
      useAppCommandHandler("thread.new", () => true);
      useAppCommandHandler("thread.rename", () => true);
      useAppCommandHandler("pane.close", () => true);
      useAppCommandHandler("window.new", () => true);
      useAppCommandHandler("terminal.open", () => true);
      useAppCommandHandler("thread.search", () => true);
      useAppCommandHandler("thread.previous", () => true);
      useAppCommandHandler("thread.next", () => true);
      useAppCommandHandler("panel.toggle", () => true);
      useAppCommandHandler("composer.focus", () => true);
      return null;
    }

    const querySelectorSpy = vi.spyOn(document, "querySelector");
    const single = render(
      renderWithin(<RenderedAvailability command="thread.new" />),
    );
    await act(async () => {});
    querySelectorSpy.mockClear();
    single.rerender(
      renderWithin(
        <>
          <RenderedAvailability command="thread.new" />
          <Handler command="thread.new" />
        </>,
      ),
    );
    await act(async () => {});
    const singleHandlerCalls = querySelectorSpy.mock.calls.length;
    single.unmount();

    const batch = render(
      renderWithin(<RenderedAvailability command="thread.new" />),
    );
    await act(async () => {});
    querySelectorSpy.mockClear();
    batch.rerender(
      renderWithin(
        <>
          <RenderedAvailability command="thread.new" />
          <TenHandlers />
        </>,
      ),
    );
    await act(async () => {});

    expect(renderedAvailabilityOf("thread.new")).toBe("yes");
    expect(querySelectorSpy.mock.calls.length).toBe(singleHandlerCalls);
    querySelectorSpy.mockRestore();
  });

  it("handles same-tick register/unregister/re-register without lost commands, stale closures, or post-unmount notifications", async () => {
    const calls: string[] = [];
    function DynamicHandler({ label }: { label: string }) {
      useAppCommandHandler("thread.new", () => {
        calls.push(label);
        return true;
      });
      return null;
    }

    function DispatchButton() {
      const runner = useAppCommandRunner();
      return (
        <button
          type="button"
          data-testid="dispatch-thread-new"
          onClick={() => runner.dispatch("thread.new", null)}
        >
          run
        </button>
      );
    }

    const view = render(
      renderWithin(
        <>
          <DynamicHandler key="v1" label="v1" />
          <RenderedAvailability command="thread.new" />
          <DispatchButton />
        </>,
      ),
    );
    await act(async () => {});
    expect(renderedAvailabilityOf("thread.new")).toBe("yes");

    view.rerender(
      renderWithin(
        <>
          <RenderedAvailability command="thread.new" />
          <DispatchButton />
        </>,
      ),
    );
    view.rerender(
      renderWithin(
        <>
          <DynamicHandler key="v2" label="v2" />
          <RenderedAvailability command="thread.new" />
          <DispatchButton />
        </>,
      ),
    );

    fireEvent.click(screen.getByTestId("dispatch-thread-new"));
    expect(calls).toEqual(["v2"]);

    await act(async () => {});
    expect(renderedAvailabilityOf("thread.new")).toBe("yes");

    view.rerender(
      renderWithin(
        <>
          <RenderedAvailability command="thread.new" />
          <DispatchButton />
        </>,
      ),
    );
    view.unmount();
    await act(async () => {});
  });
});

it("keeps native split availability until the last registered split unmounts", () => {
  testState.isDesktop = true;
  const { rerender, unmount } = renderProvider(
    <>
      <SplitContext key="first" />
      <SplitContext key="second" />
    </>,
  );
  expect(testState.setSplitNavigationEnabled).toHaveBeenLastCalledWith(true);
  rerender(
    <MemoryRouter>
      <AppCommandProvider>
        <SplitContext key="first" />
      </AppCommandProvider>
    </MemoryRouter>,
  );
  expect(testState.setSplitNavigationEnabled).toHaveBeenLastCalledWith(true);
  unmount();
  expect(testState.setSplitNavigationEnabled).toHaveBeenLastCalledWith(false);
});
