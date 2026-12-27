import type { ComponentProps } from "react";
import { SidebarVisibilityCustomize } from "@/components/ui/sidebar-visibility-customize";
import { SidebarTouchSensor } from "../dnd/sidebarTouchSensor.js";

export type LazySidebarVisibilityCustomizeProps = Omit<
  ComponentProps<typeof SidebarVisibilityCustomize>,
  "touchSensor"
>;

export default function LazySidebarVisibilityCustomize(
  props: LazySidebarVisibilityCustomizeProps,
) {
  return (
    <SidebarVisibilityCustomize {...props} touchSensor={SidebarTouchSensor} />
  );
}
