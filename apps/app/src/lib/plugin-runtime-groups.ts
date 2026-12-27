import type { BbPluginRuntime } from "./plugin-frontend";
import { createRetryingModuleLoader } from "./plugin-frontend-lazy";

interface PluginRuntimeGroup {
  slots: (keyof BbPluginRuntime)[];
  load: () => Promise<Partial<BbPluginRuntime>>;
}

export const HOST_LOADED_RUNTIME_SLOTS = Object.freeze([
  "pierreDiffs",
  "pierreDiffsReact",
  "zod",
  "vaul",
  "radixAlertDialog",
  "radixDialog",
  "radixHoverCard",
  "radixMenubar",
  "radixNavigationMenu",
  "radixSelect",
  "voiceInputTextarea",
] as const);

const lazyPluginRuntimeGroups: PluginRuntimeGroup[] = [
  {
    slots: ["pierreDiffs", "pierreDiffsReact"],
    load: createRetryingModuleLoader(async () => {
      const { pierreRuntimeSlots } = await import("./plugin-pierre-runtime");
      return pierreRuntimeSlots;
    }),
  },
  {
    slots: ["zod"],
    load: createRetryingModuleLoader(async () => {
      const { zodRuntimeSlots } = await import("./plugin-zod-runtime");
      return zodRuntimeSlots;
    }),
  },
  {
    slots: ["vaul"],
    load: createRetryingModuleLoader(async () => {
      const vaul = await import("vaul");
      return { vaul };
    }),
  },
  {
    slots: ["radixAlertDialog"],
    load: createRetryingModuleLoader(async () => {
      const radixAlertDialog = await import("@radix-ui/react-alert-dialog");
      return { radixAlertDialog };
    }),
  },
  {
    slots: ["radixDialog"],
    load: createRetryingModuleLoader(async () => {
      const radixDialog = await import("@radix-ui/react-dialog");
      return { radixDialog };
    }),
  },
  {
    slots: ["radixHoverCard"],
    load: createRetryingModuleLoader(async () => {
      const radixHoverCard = await import("@radix-ui/react-hover-card");
      return { radixHoverCard };
    }),
  },
  {
    slots: ["radixMenubar"],
    load: createRetryingModuleLoader(async () => {
      const radixMenubar = await import("@radix-ui/react-menubar");
      return { radixMenubar };
    }),
  },
  {
    slots: ["radixNavigationMenu"],
    load: createRetryingModuleLoader(async () => {
      const radixNavigationMenu =
        await import("@radix-ui/react-navigation-menu");
      return { radixNavigationMenu };
    }),
  },
  {
    slots: ["radixSelect"],
    load: createRetryingModuleLoader(async () => {
      const radixSelect = await import("@radix-ui/react-select");
      return { radixSelect };
    }),
  },
  {
    slots: ["voiceInputTextarea"],
    load: createRetryingModuleLoader(async () => {
      const voiceInputTextarea =
        await import("@bb/shared-ui/voice-input-textarea");
      return { voiceInputTextarea };
    }),
  },
];

const lazyRuntimeSlotSet = new Set<string>(
  lazyPluginRuntimeGroups.flatMap((group) => group.slots),
);

export function hasLazyRuntimeGroup(slot: string): boolean {
  return lazyRuntimeSlotSet.has(slot);
}

export function pluginRuntimeGroupsFor(
  runtimeSlots: readonly string[],
): PluginRuntimeGroup[] {
  return lazyPluginRuntimeGroups.filter((group) =>
    group.slots.some((slot) => runtimeSlots.includes(slot)),
  );
}

export function warmPluginRuntimeGroups(runtimeSlots: readonly string[]): void {
  for (const group of pluginRuntimeGroupsFor(runtimeSlots)) {
    void group.load().catch(() => {});
  }
}
