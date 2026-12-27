import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { PI_EXTENSION_UI_RENDERER_ID } from "./src/renderer-id.js";

const ExtensionUiInteraction = experimental_lazy(
  () => import("./ExtensionUiInteraction.js"),
);

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: PI_EXTENSION_UI_RENDERER_ID,
    component: ExtensionUiInteraction,
  });
});
