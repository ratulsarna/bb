import { z } from "zod";
import { threadFailureKindValues } from "./thread-runtime-constants.js";
export { threadFailureKindValues };
export const threadFailureKindSchema = z.enum(threadFailureKindValues);
export type ThreadFailureKind = z.infer<typeof threadFailureKindSchema>;
