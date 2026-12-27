import {
  definePluginApp,
  experimental_lazy,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin-sdk/app";
import {
  APPROVAL_RENDERER_ID,
  ELICITATION_RENDERER_ID,
  SECRET_RENDERER_ID,
  SIGN_IN_RENDERER_ID,
} from "./src/renderer-ids.js";

const McpElicitationForm = experimental_lazy(() =>
  import("@/components/ui/mcp-elicitation-form").then((module) => ({
    default: module.McpElicitationForm,
  })),
);
const SignInCard = experimental_lazy(() =>
  import("./src/sign-in-card-view.js").then((module) => ({
    default: module.SignInCard,
  })),
);
const ApprovalCard = experimental_lazy(() =>
  import("./src/approval-cards.js").then((module) => ({
    default: module.ApprovalCard,
  })),
);
const SecretCard = experimental_lazy(() =>
  import("./src/approval-cards.js").then((module) => ({
    default: module.SecretCard,
  })),
);
const ConnectionsSettings = experimental_lazy(() =>
  import("./src/settings.js").then((module) => ({
    default: module.ConnectionsSettings,
  })),
);
const ThreadConnectionsSection = experimental_lazy(() =>
  import("./src/thread-connections.js").then((module) => ({
    default: module.ThreadConnectionsSection,
  })),
);
const ThreadConnectionsInfoSection = experimental_lazy(() =>
  import("./src/thread-connections.js").then((module) => ({
    default: module.ThreadConnectionsInfoSection,
  })),
);

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: ELICITATION_RENDERER_ID,
    component: McpElicitationForm,
  });
  app.slots.pendingInteraction({
    id: SIGN_IN_RENDERER_ID,
    component: SignInCard,
  });
  app.slots.pendingInteraction({
    id: APPROVAL_RENDERER_ID,
    component: ApprovalCard,
  });
  app.slots.pendingInteraction({
    id: SECRET_RENDERER_ID,
    component: SecretCard,
  });
  app.slots.settingsSection({
    id: "connections",
    title: "Connections",
    description:
      "Connect an MCP server once. Every agent in bb can use its tools.",
    component: ConnectionsSettings,
  });
  app.slots.experimental_threadContextItem({
    id: "thread-connections",
    title: "MCP connections",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 30,
    card: { section: ThreadConnectionsSection },
  });
  app.slots.experimental_threadInfoSection({
    id: "thread-connections",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 30,
    component: ThreadConnectionsInfoSection,
  });
});
