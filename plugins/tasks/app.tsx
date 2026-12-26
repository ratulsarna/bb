import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { useTasksBadge } from "./shell/badge.js";
import { createLazySlot } from "./shell/lazy-slot.js";
import { requestNewTask } from "./shell/new-task-requests.js";
import { TaskDirectiveCard } from "./views/embed/directive-card.js";

const TasksAppShell = createLazySlot(() =>
  import("./shell/app-shell.js").then((mod) => mod.TasksAppShell),
);
const TasksNavigationPanel = createLazySlot(() =>
  import("./shell/navigation-panel.js").then((mod) => mod.TasksNavigationPanel),
);
const TaskEmbedPanel = createLazySlot(() =>
  import("./views/embed/index.js").then((mod) => mod.TaskEmbedPanel),
);

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "tasks",
    title: "Tasks",
    icon: "ListTodo",
    path: "tasks",
    component: TasksAppShell,
    experimental_useBadge: useTasksBadge,
  });
  app.slots.experimental_tab({
    context: { kind: "nav-panel", panelId: "tasks" },
    availability: "fixed",
    id: "navigation",
    title: "Navigation",
    icon: "ListTodo",
    component: TasksNavigationPanel,
    layout: "flush",
  });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "task",
    title: "Task",
    icon: "ListTodo",
    component: TaskEmbedPanel,
  });
  app.slots.messageDirective({ id: "task", component: TaskDirectiveCard });
  app.commands.register({
    id: "new-task",
    title: "New task",
    defaultShortcut: { key: "c" },
    experimental_keyScope: "pluginPage",
    run: requestNewTask,
  });
});
