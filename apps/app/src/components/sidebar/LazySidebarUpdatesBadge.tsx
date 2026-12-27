import { useScreenPainted } from "@/hooks/useScreenPainted";
import { defineSplit } from "@/lib/define-split";
import {
  isPluginFrontendBootReady,
  waitForPluginFrontendBootReady,
} from "@/lib/plugin-frontend-lazy";
import type { SidebarUpdatesBadgeProps } from "./SidebarUpdatesBadge";

const SidebarUpdatesBadge = defineSplit<SidebarUpdatesBadgeProps>({
  id: "sidebar-updates-badge",
  load: async () => {
    if (!isPluginFrontendBootReady()) {
      await waitForPluginFrontendBootReady();
    }
    const module = await import("./SidebarUpdatesBadge");
    return module.SidebarUpdatesBadge;
  },
  loading: () => null,
  tier: "preload",
  suspends: false,
});

export function LazySidebarUpdatesBadge(props: SidebarUpdatesBadgeProps) {
  return useScreenPainted() ? <SidebarUpdatesBadge {...props} /> : null;
}
