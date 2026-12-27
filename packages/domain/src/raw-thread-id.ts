import { z } from "zod";
import { rawThreadIdPattern } from "./thread-ids.js";

export {
  GENERATED_ID_ALPHABET,
  GENERATED_ID_SUFFIX_LENGTH,
  RAW_THREAD_ID_PATTERN_SOURCE,
  isRawThreadId,
} from "./thread-ids.js";

export const rawThreadIdSchema = z.string().regex(rawThreadIdPattern);
