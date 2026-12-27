import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { CODEX_ASYNC_QUESTION_RENDERER_ID } from "./src/renderer-id.js";

const AsyncQuestionInteraction = experimental_lazy(() =>
  import("./CodexInteractions.js").then((module) => ({
    default: module.AsyncQuestionInteraction,
  })),
);
const CodexMcpElicitation = experimental_lazy(() =>
  import("./CodexInteractions.js").then((module) => ({
    default: module.CodexMcpElicitation,
  })),
);
const CodexGoalBanner = experimental_lazy(() =>
  import("./src/goal-card.js").then((module) => ({
    default: module.CodexGoalBanner,
  })),
);

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: CODEX_ASYNC_QUESTION_RENDERER_ID,
    component: AsyncQuestionInteraction,
  });
  app.slots.pendingInteraction({
    id: "mcp-elicitation",
    component: CodexMcpElicitation,
  });
  app.composer.customize({
    id: "goal",
    scopes: ["thread"],
    banners: [{ id: "goal", chrome: "bare", component: CodexGoalBanner }],
  });
});
