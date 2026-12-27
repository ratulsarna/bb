import { z } from "zod";
import {
  BB_DESKTOP_MAX_FIND_TEXT_LENGTH,
  BB_DESKTOP_MAX_FIND_TOP_OFFSET,
} from "./constants.js";
export { BB_DESKTOP_MAX_FIND_TEXT_LENGTH, BB_DESKTOP_MAX_FIND_TOP_OFFSET };

export const bbDesktopWindowFindRequestSchema = z
  .object({
    topOffset: z.number().int().min(0).max(BB_DESKTOP_MAX_FIND_TOP_OFFSET),
  })
  .strict();
export type BbDesktopWindowFindRequest = z.infer<
  typeof bbDesktopWindowFindRequestSchema
>;
