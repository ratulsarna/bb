import { z } from "zod";
import { changedMessageLenientSchema } from "@bb/domain";

export {
  changedMessageLenientSchema,
  pingMessageSchema,
  pongMessageLenientSchema,
  realtimeSubscriptionTargetKey,
  type ChangedMessage,
  type ClientMessage,
  type RealtimeSubscriptionTarget,
} from "@bb/domain";

export {
  panelFileSourceSchema,
  threadOpenSignalLenientSchema,
  threadOpenSplitSchema,
  threadPaneActionSchema,
  threadPaneActionSignalLenientSchema,
  threadTimelineSignalLenientSchema,
  type ReceivedThreadTimelineSignal,
} from "./api/thread-signals.js";

export const serverMessageLenientSchema = changedMessageLenientSchema;

export const pluginSignalSchema = z
  .object({
    type: z.literal("plugin-signal"),
    pluginId: z.string().min(1),
    channel: z.string().min(1),
    payload: z.unknown(),
  })
  .strict();
export type PluginSignal = z.infer<typeof pluginSignalSchema>;

export const pluginSignalLenientSchema = z.object({
  type: z.literal("plugin-signal"),
  pluginId: z.string().min(1),
  channel: z.string().min(1),
  payload: z.unknown(),
});
