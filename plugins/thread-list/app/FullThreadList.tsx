import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProjectList } from "./list/ProjectList.js";
import { useSidebarThreadReveal } from "./list/useSidebarThreadReveal.js";
import { ThreadSelectionProvider } from "./selection/threadSelection.js";

function ThreadListReveal() {
  useSidebarThreadReveal();
  return null;
}

export default function FullThreadList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
}: Pick<
  PluginThreadListProps,
  "activeThreadId" | "isCompactViewport" | "onNavigate"
>) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <TooltipProvider>
        <ThreadListReveal />
        <ThreadSelectionProvider activeThreadId={activeThreadId}>
          <ProjectList
            activeThreadId={activeThreadId}
            onProjectSelect={onNavigate}
          />
        </ThreadSelectionProvider>
      </TooltipProvider>
    </CompactViewportOverrideProvider>
  );
}
