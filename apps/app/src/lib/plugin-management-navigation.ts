import { isPluginId } from "@bb/domain/plugin-ids";
import type { NavigateFunction } from "react-router-dom";
import { getPluginDetailRoutePath } from "@/lib/route-paths";

export function openPluginManagement(
  navigate: NavigateFunction,
  pluginId: string,
  onNavigate?: (() => void) | null,
): void {
  if (!isPluginId(pluginId)) {
    throw new Error(`Invalid plugin ID: ${pluginId}`);
  }
  const path = getPluginDetailRoutePath({
    pluginId,
    view: "installed",
  });
  onNavigate?.();
  void navigate(path);
}
