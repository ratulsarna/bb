import { z } from "zod";
import {
  backgroundTaskStatusValues,
  workflowAgentStateValues,
} from "./background-task-helpers.js";

export {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SCRIPT_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  backgroundTaskItemStatus,
  isBackgroundAgentTaskType,
  isBackgroundCommandTaskType,
  isBackgroundScriptTaskType,
  isSettledBackgroundTaskStatus,
  isSettledWorkflowAgentState,
  type BackgroundTaskStatus,
  type WorkflowAgentState,
} from "./background-task-helpers.js";

export const backgroundTaskStatusSchema = z.enum(backgroundTaskStatusValues);

const workflowAgentStateSchema = z.enum(workflowAgentStateValues);

const workflowAgentSnapshotSchema = z.object({
  index: z.number().int().positive(),
  label: z.string(),
  state: workflowAgentStateSchema,
  model: z.string(),
  attempt: z.number().int().positive(),
  cached: z.boolean(),
  lastProgressAt: z.number(),
  phaseIndex: z.number().int().positive().optional(),
  phaseTitle: z.string().optional(),
  agentType: z.string().optional(),
  isolation: z.string().optional(),
  queuedAt: z.number().optional(),
  startedAt: z.number().optional(),
  lastToolName: z.string().optional(),
  lastToolSummary: z.string().optional(),
  promptPreview: z.string().optional(),
  resultPreview: z.string().optional(),
  error: z.string().optional(),
  tokens: z.number().optional(),
  toolCalls: z.number().optional(),
  durationMs: z.number().optional(),
});
export type WorkflowAgentSnapshot = z.infer<typeof workflowAgentSnapshotSchema>;

const workflowPhaseSnapshotSchema = z.object({
  index: z.number().int().positive(),
  title: z.string(),
  kind: z.string().optional(),
});
export type WorkflowPhaseSnapshot = z.infer<typeof workflowPhaseSnapshotSchema>;

export const workflowProgressSnapshotSchema = z.object({
  phases: z.array(workflowPhaseSnapshotSchema),
  agents: z.array(workflowAgentSnapshotSchema),
});
export type WorkflowProgressSnapshot = z.infer<
  typeof workflowProgressSnapshotSchema
>;

export const backgroundScriptSnapshotSchema = z.object({
  jobId: z.string(),
  startedAt: z.number().optional(),
  currentCall: z.string().optional(),
  lastNotice: z.string().optional(),
  outputTail: z.string().optional(),
  outputBytes: z.number().int().nonnegative().optional(),
  result: z.string().optional(),
});
export type BackgroundScriptSnapshot = z.infer<
  typeof backgroundScriptSnapshotSchema
>;

export const backgroundTaskUsageSchema = z.object({
  totalTokens: z.number(),
  toolUses: z.number(),
  durationMs: z.number(),
});
export type BackgroundTaskUsage = z.infer<typeof backgroundTaskUsageSchema>;
