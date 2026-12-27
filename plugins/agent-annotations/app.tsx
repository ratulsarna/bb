import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

const AnnotateAction = experimental_lazy(() => import("./AnnotateAction.js"));

export default definePluginApp((app) => {
  app.slots.experimental_browserToolbarAction({
    id: "annotate",
    title: "Agent annotations",
    component: AnnotateAction,
  });
});
