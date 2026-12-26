import { z } from "zod";

export const threadCountGroupBySchema = z.enum(["host", "provider", "project"]);
export type ThreadCountGroupBy = z.infer<typeof threadCountGroupBySchema>;
