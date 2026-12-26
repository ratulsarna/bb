export const queuedMessageWaitingOnKindValues = [
  "time",
  "thread-busy",
  "stopping",
  "turn-starting",
  "provisioning",
  "host-offline",
  "interaction",
  "app-update",
  "plugin",
  "superseded",
] as const;

export const QUEUED_MESSAGE_WAIT_REASON_MAX_LENGTH = 200;
export const QUEUED_MESSAGE_FAILURE_REASON_MAX_LENGTH = 200;
export const QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX = "plugin:";

export const queuedMessagePayloadKindValues = ["inline", "retry"] as const;

export const RESTART_RESUME_RETRY_REASON = "bb restarted";
