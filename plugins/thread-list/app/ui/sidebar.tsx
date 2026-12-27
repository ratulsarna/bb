import * as React from "react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

export {
  SidebarGroupContent,
  SidebarOverflowScrollArea,
  SidebarScrollAreaProvider,
  SidebarStickyGroup,
  SidebarStickyStack,
  SidebarStickyTier,
  useSidebarScrollArea,
  type SidebarScrollArea,
} from "./sidebar-core.js";

type SkeletonWidthStyle = React.CSSProperties & { "--skeleton-width": string };

export const SidebarMenuSkeleton = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  const skeletonId = React.useId();

  const width = React.useMemo(() => {
    let hash = 0;
    for (let index = 0; index < skeletonId.length; index += 1) {
      hash = (hash + skeletonId.charCodeAt(index) * (index + 1)) % 40;
    }
    return `${hash + 50}%`;
  }, [skeletonId]);
  const skeletonStyle: SkeletonWidthStyle = { "--skeleton-width": width };

  return (
    <div
      ref={ref}
      data-sidebar="menu-skeleton"
      className={cn("rounded-md h-8 flex gap-2 px-2 items-center", className)}
      {...props}
    >
      <Skeleton
        className="h-4 flex-1 max-w-[--skeleton-width]"
        data-sidebar="menu-skeleton-text"
        style={skeletonStyle}
      />
    </div>
  );
});
SidebarMenuSkeleton.displayName = "SidebarMenuSkeleton";
