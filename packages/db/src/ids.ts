import { randomBytes } from "node:crypto";
import { customAlphabet } from "nanoid";
import { GENERATED_ID_ALPHABET, GENERATED_ID_SUFFIX_LENGTH } from "@bb/domain";

const generatePrettyIdSuffix = customAlphabet(
  GENERATED_ID_ALPHABET,
  GENERATED_ID_SUFFIX_LENGTH,
);

const EVENT_ID_PREFIX = "evt_";
const EVENT_ID_RADIX = 36;
const EVENT_ID_TIMESTAMP_LENGTH = 9;
const EVENT_ID_COUNTER_LENGTH = 2;
const EVENT_ID_RANDOM_LENGTH = 5;
const EVENT_ID_TIMESTAMP_MAX = EVENT_ID_RADIX ** EVENT_ID_TIMESTAMP_LENGTH - 1;
const EVENT_ID_COUNTER_MAX = EVENT_ID_RADIX ** EVENT_ID_COUNTER_LENGTH - 1;
const EVENT_ID_RANDOM_SPACE = EVENT_ID_RADIX ** EVENT_ID_RANDOM_LENGTH;
const UINT32_SPACE = 0x1_0000_0000;
const UINT32_REJECTION_LIMIT =
  UINT32_SPACE - (UINT32_SPACE % EVENT_ID_RANDOM_SPACE);
const RANDOM_POOL_BYTES = 4096;

function createRandomBase36SuffixGenerator(
  getRandomBytes: (size: number) => Uint8Array = randomBytes,
): () => string {
  let view: DataView = new DataView(new ArrayBuffer(0));
  let offset = 0;

  return () => {
    for (;;) {
      if (offset + 4 > view.byteLength) {
        const bytes = getRandomBytes(RANDOM_POOL_BYTES);
        if (bytes.byteLength < 4) {
          throw new Error("Random byte generator returned fewer than 4 bytes");
        }
        view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        offset = 0;
      }
      const value = view.getUint32(offset, false);
      offset += 4;
      if (value < UINT32_REJECTION_LIMIT) {
        return (value % EVENT_ID_RANDOM_SPACE)
          .toString(EVENT_ID_RADIX)
          .padStart(EVENT_ID_RANDOM_LENGTH, "0");
      }
    }
  };
}

export interface MonotonicEventIdGeneratorOptions {
  now?: () => number;
  getRandomBytes?: (size: number) => Uint8Array;
}

export function createMonotonicEventIdGenerator(
  options: MonotonicEventIdGeneratorOptions = {},
): () => string {
  const now = options.now ?? Date.now;
  const nextRandomSuffix = createRandomBase36SuffixGenerator(
    options.getRandomBytes,
  );
  let lastTimestampMs = -1;
  let lastTimestampPart = "";
  let counter = 0;

  return () => {
    const rawNow = Math.trunc(now());
    const currentMs =
      Number.isFinite(rawNow) && rawNow > 0
        ? Math.min(rawNow, EVENT_ID_TIMESTAMP_MAX)
        : 0;

    if (currentMs > lastTimestampMs) {
      lastTimestampMs = currentMs;
      lastTimestampPart = lastTimestampMs
        .toString(EVENT_ID_RADIX)
        .padStart(EVENT_ID_TIMESTAMP_LENGTH, "0");
      counter = 0;
    } else if (counter < EVENT_ID_COUNTER_MAX) {
      counter += 1;
    } else {
      if (lastTimestampMs >= EVENT_ID_TIMESTAMP_MAX) {
        throw new Error("Monotonic event ID timestamp range exhausted");
      }
      lastTimestampMs += 1;
      lastTimestampPart = lastTimestampMs
        .toString(EVENT_ID_RADIX)
        .padStart(EVENT_ID_TIMESTAMP_LENGTH, "0");
      counter = 0;
    }

    const counterPart = counter
      .toString(EVENT_ID_RADIX)
      .padStart(EVENT_ID_COUNTER_LENGTH, "0");

    return `${EVENT_ID_PREFIX}${lastTimestampPart}${counterPart}${nextRandomSuffix()}`;
  };
}

const generateEventId = createMonotonicEventIdGenerator();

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
  return generateEventId();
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
