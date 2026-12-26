import { z } from "zod";
import { promptInputSchema } from "./shared-types.js";

export {
  PROMPT_HISTORY_ENTRY_LIMIT,
  PROMPT_HISTORY_PAGE_DEFAULT_LIMIT,
  PROMPT_HISTORY_PAGE_MAX_LIMIT,
  arePromptHistoryInputsEqual,
  takeVisiblePromptHistoryEntries,
} from "./prompt-history-helpers.js";

const promptHistoryScopeValues = ["project", "thread"] as const;
const promptHistoryScopeSchema = z.enum(promptHistoryScopeValues);
export type PromptHistoryScope = z.infer<typeof promptHistoryScopeSchema>;

export const promptHistoryEntrySchema = z.object({
  id: z.string().min(1),
  createdAt: z.number(),
  input: z.array(promptInputSchema).min(1),
});
export type PromptHistoryEntry = z.infer<typeof promptHistoryEntrySchema>;

export const promptHistoryListEntrySchema = promptHistoryEntrySchema.extend({
  projectId: z.string().min(1),
  threadId: z.string().min(1),
  scope: promptHistoryScopeSchema,
});
export type PromptHistoryListEntry = z.infer<
  typeof promptHistoryListEntrySchema
>;
