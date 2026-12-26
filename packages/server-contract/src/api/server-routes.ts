import { z } from "zod";
import { serverRouteKindSchema } from "@bb/domain";

export const serverRouteSchema = z.object({
  providerId: z.string().min(1),
  kind: serverRouteKindSchema,
  displayName: z.string().min(1),
  url: z.string().url(),
});
export type ServerRoute = z.infer<typeof serverRouteSchema>;
