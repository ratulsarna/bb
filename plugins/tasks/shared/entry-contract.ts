import type {
  PluginRpcMethodContract,
  StandardSchemaV1,
  StandardSchemaV1Result,
} from "@get-bb/plugin-sdk";
import type { Task } from "./contract.js";
import { ALL_TASKS_TAG, taskReadTags } from "./tags.js";

function schema<T>(
  validate: (value: unknown) => StandardSchemaV1Result<T>,
): StandardSchemaV1<T, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "bb-tasks",
      validate,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const nullSchema = schema<null>((value) =>
  value === null ? { value: null } : { issues: [{ message: "expected null" }] },
);

const openTaskCountOutputSchema = schema<{ openTaskCount: number }>((value) => {
  if (
    isRecord(value) &&
    typeof value.openTaskCount === "number" &&
    Number.isInteger(value.openTaskCount) &&
    value.openTaskCount >= 0
  ) {
    return { value: { openTaskCount: value.openTaskCount } };
  }
  return { issues: [{ message: "invalid openTaskCount" }] };
});

const getTaskByKeyInputSchema = schema<{ taskKey: string }>((value) => {
  if (isRecord(value) && typeof value.taskKey === "string") {
    const trimmed = value.taskKey.trim();
    if (trimmed.length > 0) {
      return { value: { taskKey: trimmed } };
    }
  }
  return { issues: [{ message: "taskKey must not be blank" }] };
});

const getTaskByKeyOutputSchema = schema<{ task: Task | null }>((value) => {
  if (!isRecord(value)) {
    return { issues: [{ message: "expected object" }] };
  }
  if (value.task === null) {
    return { value: { task: null } };
  }
  if (
    isRecord(value.task) &&
    typeof value.task.id === "string" &&
    typeof value.task.projectId === "string" &&
    typeof value.task.key === "string" &&
    typeof value.task.title === "string" &&
    typeof value.task.status === "string" &&
    typeof value.task.priority === "string"
  ) {
    return { value: { task: value.task as Task } };
  }
  return { issues: [{ message: "invalid task" }] };
});

export const tasksBadgeRpcContract = {
  sidebarOpenTaskCount: {
    tags: () => [ALL_TASKS_TAG],
    input: nullSchema,
    output: openTaskCountOutputSchema,
  },
} satisfies Record<string, PluginRpcMethodContract>;

export const taskEmbedRpcContract = {
  getTaskByKey: {
    tags: (_input: { taskKey: string }, output: { task: Task | null }) =>
      taskReadTags(output.task),
    input: getTaskByKeyInputSchema,
    output: getTaskByKeyOutputSchema,
  },
} satisfies Record<string, PluginRpcMethodContract>;
