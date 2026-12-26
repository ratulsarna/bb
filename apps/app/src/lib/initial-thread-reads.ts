import type { QueryClient } from "@tanstack/react-query";
import { startThreadOpenReads } from "@/hooks/queries/thread-queries";
import { getThreadRouteThreadId } from "@/lib/route-paths";
import {
  isPluginOrSettingsRoutePath,
  prefetchPriorityBootPluginsFromAppShell,
  prefetchThreadListPreferencesFromAppShell,
} from "@/lib/thread-list-preferences-prefetch";

export function startInitialThreadReads(
  queryClient: QueryClient,
  { pathname, signedIn }: { pathname: string; signedIn: boolean },
): void {
  if (!signedIn) return;
  prefetchPriorityBootPluginsFromAppShell(pathname);
  if (!isPluginOrSettingsRoutePath(pathname)) {
    prefetchThreadListPreferencesFromAppShell();
  }
  const threadId = getThreadRouteThreadId(pathname);
  if (threadId !== null) startThreadOpenReads(queryClient, threadId);
}
