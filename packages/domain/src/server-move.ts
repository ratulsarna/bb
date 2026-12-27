import { z } from "zod";
import { SERVER_MOVE_STEP_IDS } from "./server-move-helpers.js";

export {
  SERVER_MOVE_STEP_IDS,
  formatServerDataSize,
  type ServerMoveStepId,
} from "./server-move-helpers.js";

export const serverMoveStepIdSchema = z.enum(SERVER_MOVE_STEP_IDS);

export const serverMoveModeSchema = z.enum(["connect", "direct"]);
export type ServerMoveMode = z.infer<typeof serverMoveModeSchema>;

export const lastServerMoveSchema = z
  .object({
    moveId: z.string().min(1),
    fromHostId: z.string().min(1),
    fromHostName: z.string().min(1),
    toHostId: z.string().min(1),
    toHostName: z.string().min(1),
    completedAt: z.number().int().nonnegative(),
    oldCopyDeletedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type LastServerMove = z.infer<typeof lastServerMoveSchema>;
