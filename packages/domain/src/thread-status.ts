import { z } from "zod";
import { threadStatusValues } from "./thread-runtime-constants.js";
export { threadStatusValues };
export const threadStatusSchema = z.enum(threadStatusValues);
export type ThreadStatus = z.infer<typeof threadStatusSchema>;
