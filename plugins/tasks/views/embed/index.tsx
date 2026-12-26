import type { ExperimentalThreadActionTabProps } from "@get-bb/plugin-sdk";
import { DetailView } from "../detail/index.js";
import {
  isRecord,
  OpenInTasksButton,
  TASK_KEY_PATTERN,
  taskDetailSubPath,
  TaskDirectiveCard,
} from "./directive-card.js";

export { TaskDirectiveCard };

function TaskEmbedPanelContent({ params }: ExperimentalThreadActionTabProps) {
  const taskKey =
    isRecord(params) && typeof params.taskKey === "string"
      ? params.taskKey
      : null;
  if (taskKey === null || !TASK_KEY_PATTERN.test(taskKey.trim())) {
    return (
      <div className="p-3 text-sm text-muted-foreground">
        Open a task card from a message to view it here.
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pb-2">
        <div className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {taskKey.trim()}
        </div>
        <OpenInTasksButton
          label={`Open ${taskKey.trim()} in Tasks`}
          subPath={taskDetailSubPath(taskKey.trim())}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <DetailView taskKey={taskKey.trim()} />
      </div>
    </div>
  );
}

export function TaskEmbedPanel(props: ExperimentalThreadActionTabProps) {
  return <TaskEmbedPanelContent {...props} />;
}
