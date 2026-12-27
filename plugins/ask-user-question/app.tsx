import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { ASK_USER_QUESTION_RENDERER_ID } from "./src/renderer-id.js";

const AskUserQuestionInteraction = experimental_lazy(
  () => import("./AskUserQuestionInteraction.js"),
);

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: ASK_USER_QUESTION_RENDERER_ID,
    component: AskUserQuestionInteraction,
  });
});
