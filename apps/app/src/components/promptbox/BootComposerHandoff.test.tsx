// @vitest-environment jsdom
import { resolve } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectPluginAppRegistrations,
  isPluginAppDefinition,
} from "@/lib/plugin-app-definition";
import { installPluginRuntime } from "@/lib/plugin-frontend";
import {
  resetPluginSlotStoreForTest,
  setBuiltinPluginIds,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { ComposerTestProviders } from "@/test/fixtures/composer-test-providers";
import { ControlledComposerBox } from "@/test/fixtures/controlled-composer-box";
import {
  setComposerSearchResults,
  testTypeaheadConfig,
} from "@/test/fixtures/composer-search";
import { COMPOSER_PLUGIN_ID } from "@/test/fixtures/composer-plugin";

const COMPOSER_APP_MODULE = resolve(
  __dirname,
  "../../../../../plugins/composer/app.tsx",
);

async function registerLazyComposerWithoutPreload(): Promise<void> {
  installPluginRuntime();
  const mod: {
    default?: unknown;
    resetComposerEditorForTest?: () => void;
  } = await import(/* @vite-ignore */ COMPOSER_APP_MODULE);
  if (!isPluginAppDefinition(mod.default)) {
    throw new Error("composer's app.tsx exports no plugin app definition");
  }
  mod.resetComposerEditorForTest?.();
  setBuiltinPluginIds([COMPOSER_PLUGIN_ID]);
  setPluginSlotRegistrations(
    COMPOSER_PLUGIN_ID,
    makePluginRegistrationSet({
      composers: collectPluginAppRegistrations(mod.default).composers,
    }),
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("BootComposer progressive code-split handoff", () => {
  it("renders lightweight BootComposer first, accepts immediate typing and Enter submit without mounting ProseMirror", async () => {
    await registerLazyComposerWithoutPreload();
    const onChange = vi.fn();
    const onSubmit = vi.fn();

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={onChange}
          onSubmit={onSubmit}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    );
    expect(textarea).not.toBeNull();
    expect(document.querySelector(".ProseMirror")).toBeNull();

    fireEvent.change(textarea!, {
      target: {
        value: "Hello immediately",
        selectionStart: 17,
        selectionEnd: 17,
      },
    });
    expect(onChange).toHaveBeenCalledWith("Hello immediately", []);

    fireEvent.keyDown(textarea!, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ProseMirror")).toBeNull();
  });

  it("upgrades seamlessly to full ProseMirror editor and opens MentionMenu on @ trigger without losing text", async () => {
    await registerLazyComposerWithoutPreload();
    setComposerSearchResults({
      mentionSuggestions: [
        {
          kind: "path",
          source: "workspace",
          path: "src/app.ts",
          name: "app.ts",
          replacement: "@src/app.ts",
          entryKind: "file",
        },
      ],
    });
    const onChange = vi.fn();

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={onChange}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    textarea.focus();

    await act(async () => {
      fireEvent.change(textarea, {
        target: { value: "Check @ap", selectionStart: 9, selectionEnd: 9 },
      });
    });

    await waitFor(() => {
      expect(document.querySelector(".ProseMirror")).not.toBeNull();
    });

    expect(document.querySelector(".ProseMirror")?.textContent).toBe(
      "Check @ap",
    );
    await waitFor(() => {
      expect(
        document.querySelector("[data-promptbox-typeahead-menu]"),
      ).not.toBeNull();
    });
  });

  it("upgrades seamlessly to full ProseMirror editor with blockquote when pasting Markdown quote", async () => {
    await registerLazyComposerWithoutPreload();

    render(
      <ComposerTestProviders>
        <ControlledComposerBox
          surface="new-thread"
          value=""
          mentionRanges={[]}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          mentionMenuPlacement="bottom"
          typeahead={testTypeaheadConfig()}
        />
      </ComposerTestProviders>,
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      "[data-promptbox-boot] textarea",
    )!;
    textarea.focus();

    await act(async () => {
      fireEvent.change(textarea, {
        target: {
          value: "# Title\n\n> quoted markdown",
          selectionStart: 26,
          selectionEnd: 26,
        },
      });
    });

    await waitFor(() => {
      expect(document.querySelector(".ProseMirror blockquote")).not.toBeNull();
    });
    expect(document.querySelector(".ProseMirror blockquote")?.textContent).toBe(
      "quoted markdown",
    );
  });
});
