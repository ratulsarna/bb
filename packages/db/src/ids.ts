import { randomFillSync } from "node:crypto";
import { customAlphabet } from "nanoid";
import { GENERATED_ID_ALPHABET, GENERATED_ID_SUFFIX_LENGTH } from "@bb/domain";

const generatePrettyIdSuffix = customAlphabet(
  GENERATED_ID_ALPHABET,
  GENERATED_ID_SUFFIX_LENGTH,
);

const EVENT_ID_TIMESTAMP_LENGTH = 10;
const EVENT_ID_RANDOM_LENGTH = 12;
const EVENT_ID_RADIX = GENERATED_ID_ALPHABET.length;
const EVENT_ID_MAX_TIMESTAMP = EVENT_ID_RADIX ** EVENT_ID_TIMESTAMP_LENGTH - 1;
const EVENT_ID_RANDOM_POOL_SIZE = 4096;

const eventIdRandomPool = new Uint8Array(EVENT_ID_RANDOM_POOL_SIZE);
let eventIdRandomPoolOffset = EVENT_ID_RANDOM_POOL_SIZE;
let lastEventTimestampMs = -1;
let lastEncodedEventTimestamp = "";
const lastEventRandomDigits = new Uint8Array(EVENT_ID_RANDOM_LENGTH);

function fillEventRandomDigits(target: Uint8Array): void {
  if (eventIdRandomPoolOffset + target.length > EVENT_ID_RANDOM_POOL_SIZE) {
    randomFillSync(eventIdRandomPool);
    eventIdRandomPoolOffset = 0;
  }
  for (let i = 0; i < target.length; i += 1) {
    target[i] = (eventIdRandomPool[eventIdRandomPoolOffset + i] ?? 0) & 31;
  }
  eventIdRandomPoolOffset += target.length;
}

function incrementEventRandomDigits(): boolean {
  for (let i = EVENT_ID_RANDOM_LENGTH - 1; i >= 0; i -= 1) {
    const next = (lastEventRandomDigits[i] ?? 0) + 1;
    if (next < EVENT_ID_RADIX) {
      lastEventRandomDigits[i] = next;
      return true;
    }
    lastEventRandomDigits[i] = 0;
  }
  return false;
}

function encodeEventTimestamp(timestampMs: number): string {
  let remaining = Math.min(
    Math.max(0, Math.floor(timestampMs)),
    EVENT_ID_MAX_TIMESTAMP,
  );
  let encoded = "";
  for (let i = 0; i < EVENT_ID_TIMESTAMP_LENGTH; i += 1) {
    encoded =
      GENERATED_ID_ALPHABET.charAt(remaining % EVENT_ID_RADIX) + encoded;
    remaining = Math.floor(remaining / EVENT_ID_RADIX);
  }
  return encoded;
}

function createId(prefix: string): string {
  return `${prefix}_${generatePrettyIdSuffix()}`;
}

export function createHostId(): string {
  return createId("host");
}

export function createProjectId(): string {
  return createId("proj");
}

export function createProjectSourceId(): string {
  return createId("src");
}

export function createProjectSourceFolderId(): string {
  return createId("psf");
}

export function createEnvironmentId(): string {
  return createId("env");
}

export function createThreadId(): string {
  return createId("thr");
}

export function createThreadSectionId(): string {
  return createId("sec");
}

export function createThreadProvisioningId(): string {
  return createId("tpv");
}

export function createEventId(): string {
  const nowMs = Math.min(
    Math.max(0, Math.floor(Date.now())),
    EVENT_ID_MAX_TIMESTAMP,
  );
  if (nowMs > lastEventTimestampMs) {
    lastEventTimestampMs = nowMs;
    lastEncodedEventTimestamp = encodeEventTimestamp(lastEventTimestampMs);
    fillEventRandomDigits(lastEventRandomDigits);
  } else if (!incrementEventRandomDigits()) {
    lastEventTimestampMs = Math.min(
      lastEventTimestampMs + 1,
      EVENT_ID_MAX_TIMESTAMP,
    );
    lastEncodedEventTimestamp = encodeEventTimestamp(lastEventTimestampMs);
  }
  let suffix = lastEncodedEventTimestamp;
  for (let i = 0; i < EVENT_ID_RANDOM_LENGTH; i += 1) {
    suffix += GENERATED_ID_ALPHABET.charAt(lastEventRandomDigits[i] ?? 0);
  }
  return `evt_${suffix}`;
}

export function createPromptHistoryEntryId(): string {
  return createId("phist");
}

export function createQueuedThreadMessageId(): string {
  return createId("qmsg");
}

export function createQueuedThreadMessageClaimToken(): string {
  return createId("qclaim");
}

export function createPendingInteractionId(): string {
  return createId("pint");
}

export function createHostDaemonSessionId(): string {
  return createId("hses");
}

export function createTerminalSessionId(): string {
  return createId("term");
}

export function createAccessCredentialId(): string {
  return createId("acc");
}
