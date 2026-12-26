export const LOCAL_WORKFLOW_TASK_TYPE = "local_workflow";
export const LOCAL_BASH_TASK_TYPE = "local_bash";
export const LOCAL_AGENT_TASK_TYPE = "local_agent";
export const LOCAL_SUBAGENT_TASK_TYPE = "local_subagent";
export const LOCAL_SCRIPT_TASK_TYPE = "local_script";

export function isBackgroundScriptTaskType(taskType: string): boolean {
  return taskType === LOCAL_SCRIPT_TASK_TYPE;
}

export function isBackgroundCommandTaskType(taskType: string): boolean {
  return (
    taskType === LOCAL_BASH_TASK_TYPE || isBackgroundScriptTaskType(taskType)
  );
}

export function isBackgroundAgentTaskType(taskType: string): boolean {
  return (
    taskType === LOCAL_AGENT_TASK_TYPE || taskType === LOCAL_SUBAGENT_TASK_TYPE
  );
}

export const backgroundTaskStatusValues = [
  "pending",
  "running",
  "paused",
  "completed",
  "failed",
  "killed",
  "stopped",
] as const;
export type BackgroundTaskStatus = (typeof backgroundTaskStatusValues)[number];

export const workflowAgentStateValues = [
  "queued",
  "running",
  "done",
  "failed",
  "skipped",
] as const;
export type WorkflowAgentState = (typeof workflowAgentStateValues)[number];

export function isSettledWorkflowAgentState(
  state: WorkflowAgentState,
): boolean {
  switch (state) {
    case "done":
    case "failed":
    case "skipped":
      return true;
    case "queued":
    case "running":
      return false;
  }
}

export function backgroundTaskItemStatus(
  taskStatus: BackgroundTaskStatus,
): "pending" | "completed" | "failed" | "interrupted" {
  switch (taskStatus) {
    case "pending":
    case "running":
    case "paused":
      return "pending";
    case "completed":
      return "completed";
    case "failed":
    case "killed":
      return "failed";
    case "stopped":
      return "interrupted";
  }
}

export function isSettledBackgroundTaskStatus(
  taskStatus: BackgroundTaskStatus,
): boolean {
  return backgroundTaskItemStatus(taskStatus) !== "pending";
}
