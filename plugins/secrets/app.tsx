import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { SECRET_REQUEST_RENDERER_ID } from "./src/renderer-id.js";

const SecretRequestInteraction = experimental_lazy(
  () => import("./SecretRequestInteraction.js"),
);

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: SECRET_REQUEST_RENDERER_ID,
    component: SecretRequestInteraction,
  });
});
