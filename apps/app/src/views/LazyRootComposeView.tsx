import { defineSplit } from "@/lib/define-split";
import {
  isPluginFrontendBootReady,
  waitForPluginFrontendBootReady,
} from "@/lib/plugin-frontend-lazy";
import { RouteLoadingSkeleton } from "@/components/ui/route-loading-skeleton";
import { usePaneContext } from "./thread-detail/PaneContext";

function RootComposeViewLoading() {
  const { isBoundedPane } = usePaneContext();
  return (
    <RouteLoadingSkeleton
      isBoundedPane={isBoundedPane}
      variant="root-compose"
    />
  );
}

export const LazyRootComposeView = defineSplit({
  id: "root-compose",
  tier: "preload",
  load: async () => {
    if (!isPluginFrontendBootReady()) {
      await waitForPluginFrontendBootReady();
    }
    const module = await import("./RootComposeView");
    return module.RootComposeView;
  },
  loading: RootComposeViewLoading,
});
