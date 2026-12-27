import {
  defineRpcContract,
  type StandardSchemaV1,
  type StandardSchemaV1Issue,
} from "@get-bb/plugin-sdk";
import type {
  ClientNotification,
  ClientNotificationDismissal,
} from "./contract.js";
import type {
  NotificationDefaults,
  NotificationLevel,
  NotificationSource,
  OwnNotificationLevel,
  ThreadNotificationInputs,
  ThreadNotifications,
} from "./preferences.js";

const VENDOR = "push-notifications";

export const CLIENT_NOTIFICATION_CHANNEL = "notification";
export const CLIENT_NOTIFICATION_DISMISS_CHANNEL = "notification-dismiss";
export const PRESENCE_TOUCH_INTERVAL_MS = 30_000;
export const THREAD_NOTIFICATIONS_LIST_MAX_IDS = 200;

export const NOTIFICATION_LEVELS = ["all", "input-only", "muted"] as const;
export const OWN_NOTIFICATION_LEVELS = [
  "inherit",
  ...NOTIFICATION_LEVELS,
] as const;

export const UNSET_THREAD_NOTIFICATIONS: ThreadNotificationInputs = {
  own: "inherit",
  ancestorCap: null,
};

export const NOTIFICATION_LEVEL_LABELS: Record<OwnNotificationLevel, string> = {
  inherit: "Same as default",
  all: "All activity",
  "input-only": "Needs input only",
  muted: "Muted",
};

const LEVEL_RANK: Record<NotificationLevel, number> = {
  muted: 0,
  "input-only": 1,
  all: 2,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNotificationLevel(
  value: unknown,
): value is NotificationLevel {
  return value === "all" || value === "input-only" || value === "muted";
}

export function isOwnNotificationLevel(
  value: unknown,
): value is OwnNotificationLevel {
  return value === "inherit" || isNotificationLevel(value);
}

function isQuieter(
  candidate: NotificationLevel,
  than: NotificationLevel,
): boolean {
  return LEVEL_RANK[candidate] < LEVEL_RANK[than];
}

export function resolveThreadNotifications(
  stored: ThreadNotificationInputs,
  thread: { parentThreadId: string | null },
  defaults: NotificationDefaults,
): ThreadNotifications {
  const { own, ancestorCap } = stored;
  const base: { level: NotificationLevel; source: NotificationSource } =
    own !== "inherit"
      ? { level: own, source: "self" }
      : thread.parentThreadId !== null && defaults.childLevel !== "inherit"
        ? { level: defaults.childLevel, source: "child-default" }
        : { level: defaults.defaultLevel, source: "global" };
  if (ancestorCap === null || !isQuieter(ancestorCap.level, base.level)) {
    return { own, effective: base.level, source: base.source };
  }
  return {
    own,
    effective: ancestorCap.level,
    source:
      ancestorCap.threadId === thread.parentThreadId ? "parent" : "ancestor",
  };
}

export function parseClientNotification(
  value: unknown,
): ClientNotification | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 5) return null;
  const { id, title, body, threadId, channels } = value;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof title !== "string" ||
    typeof body !== "string" ||
    (threadId !== null && typeof threadId !== "string") ||
    !Array.isArray(channels) ||
    !channels.every((channel) => channel === "web" || channel === "desktop")
  ) {
    return null;
  }
  return { id, title, body, threadId, channels };
}

export function parseClientNotificationDismissal(
  value: unknown,
): ClientNotificationDismissal | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).length !== 1) return null;
  const { threadId } = value;
  if (typeof threadId !== "string" || threadId.length === 0) return null;
  return { threadId };
}

function parseThreadNotificationInputs(
  value: unknown,
): ThreadNotificationInputs | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).length !== 2) return null;
  const { own, ancestorCap } = value;
  if (!isOwnNotificationLevel(own)) return null;
  if (ancestorCap === null) {
    return { own, ancestorCap: null };
  }
  if (!isRecord(ancestorCap) || Object.keys(ancestorCap).length !== 2) {
    return null;
  }
  const { level, threadId } = ancestorCap;
  if (
    !isNotificationLevel(level) ||
    typeof threadId !== "string" ||
    threadId.length === 0
  ) {
    return null;
  }
  return { own, ancestorCap: { level, threadId } };
}

function issue(message: string): {
  issues: readonly StandardSchemaV1Issue[];
} {
  return { issues: [{ message }] };
}

const keyedInputSchema: StandardSchemaV1<{ keys: string[] }> = {
  "~standard": {
    version: 1,
    vendor: VENDOR,
    validate(value) {
      if (!isRecord(value) || Object.keys(value).length !== 1) {
        return issue("expected an object with keys");
      }
      const { keys } = value;
      if (
        !Array.isArray(keys) ||
        keys.length === 0 ||
        keys.length > THREAD_NOTIFICATIONS_LIST_MAX_IDS ||
        !keys.every((key) => typeof key === "string" && key.length > 0)
      ) {
        return issue(
          `keys must be 1-${THREAD_NOTIFICATIONS_LIST_MAX_IDS} non-empty strings`,
        );
      }
      return { value: { keys } };
    },
  },
};

const keyedOutputSchema: StandardSchemaV1<
  Record<string, ThreadNotificationInputs>
> = {
  "~standard": {
    version: 1,
    vendor: VENDOR,
    validate(value) {
      if (!isRecord(value)) {
        return issue("expected a record of thread notification inputs");
      }
      const rows: Record<string, ThreadNotificationInputs> = {};
      for (const [key, raw] of Object.entries(value)) {
        const parsed = parseThreadNotificationInputs(raw);
        if (parsed === null) {
          return issue(`invalid thread notification inputs for ${key}`);
        }
        rows[key] = parsed;
      }
      return { value: rows };
    },
  },
};

const setInputSchema: StandardSchemaV1<{
  threadId: string;
  level: OwnNotificationLevel;
}> = {
  "~standard": {
    version: 1,
    vendor: VENDOR,
    validate(value) {
      if (!isRecord(value) || Object.keys(value).length !== 2) {
        return issue("expected threadId and level");
      }
      const { threadId, level } = value;
      if (
        typeof threadId !== "string" ||
        threadId.length === 0 ||
        !isOwnNotificationLevel(level)
      ) {
        return issue("invalid threadId or level");
      }
      return { value: { threadId, level } };
    },
  },
};

const setOutputSchema: StandardSchemaV1<ThreadNotificationInputs> = {
  "~standard": {
    version: 1,
    vendor: VENDOR,
    validate(value) {
      const parsed = parseThreadNotificationInputs(value);
      return parsed === null
        ? issue("invalid thread notification inputs")
        : { value: parsed };
    },
  },
};

export const threadNotificationsClientContract = defineRpcContract({
  "threadNotifications.keyed": {
    input: keyedInputSchema,
    output: keyedOutputSchema,
    keyTags: (key) => [`thread:${key}`],
  },
  "threadNotifications.set": {
    input: setInputSchema,
    output: setOutputSchema,
  },
});
