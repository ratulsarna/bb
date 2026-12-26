import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { PLUGIN_INTERACTION_MAX_TITLE_LENGTH } from "@get-bb/plugin-sdk/provider-bridge";
import {
  CODEX_ASYNC_QUESTION_EXTENSION_KIND,
  codexAsyncQuestionStateSchema,
  type CodexAsyncQuestionState,
} from "./extension-kinds.js";
import {
  CODEX_ASYNC_QUESTION_RENDERER_ID,
  asyncQuestionResponseSchema,
  formatAsyncQuestionAnswer,
} from "./async-question-form.js";
import { truncateCodePoints } from "./mcp-elicitation-permission.js";

const CODEX_PROVIDER_ID = "codex";
const QUESTION_TIMEOUT_MS = 60 * 60 * 1000;
const EVENT_PAGE_SIZE = 100;
const LATEST_EXTENSION_STATE_SEQUENCE_SYMBOL = Symbol.for(
  "bb:internal:latestExtensionStateSequence",
);
const THREAD_EVENT_FILTER_SYMBOL = Symbol.for("bb:internal:threadEventFilter");

function cursorKey(threadId: string): string {
  return `async-question-cursor:${threadId}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readLatestExtensionStateSequence(
  payload: unknown,
): number | null | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const value: unknown = Reflect.get(
    payload,
    LATEST_EXTENSION_STATE_SEQUENCE_SYMBOL,
  );
  if (value === null || typeof value === "number") return value;
  return undefined;
}

export function registerAsyncQuestions(bb: BbPluginApi): void {
  const threadWork = new Map<string, Promise<void>>();
  const cursors = new Map<string, number>();

  function enqueue(threadId: string, work: () => Promise<void>): void {
    const next = (threadWork.get(threadId) ?? Promise.resolve())
      .then(work)
      .catch((error: unknown) => {
        bb.log.warn(
          `async question handling failed for thread ${threadId}: ${errorMessage(error)}`,
        );
      });
    threadWork.set(threadId, next);
    void next.then(() => {
      if (threadWork.get(threadId) === next) threadWork.delete(threadId);
    });
  }

  async function loadCursor(threadId: string): Promise<number> {
    const cached = cursors.get(threadId);
    if (cached !== undefined) return cached;
    const stored = (await bb.storage.kv.get<number>(cursorKey(threadId))) ?? 0;
    cursors.set(threadId, stored);
    return stored;
  }

  async function readNewQuestions(
    threadId: string,
    latestExtensionStateSequence: number | null | undefined,
  ): Promise<CodexAsyncQuestionState[]> {
    if (latestExtensionStateSequence === null) return [];
    const storedCursor = await loadCursor(threadId);
    if (
      latestExtensionStateSequence !== undefined &&
      latestExtensionStateSequence <= storedCursor
    ) {
      return [];
    }
    let cursor = storedCursor;
    const questions: CodexAsyncQuestionState[] = [];
    for (;;) {
      const page = await bb.sdk.threads.events.list({
        threadId,
        afterSeq: String(cursor),
        order: "asc",
        limit: String(EVENT_PAGE_SIZE),
        types: ["thread/extensionState/updated"],
      });
      for (const row of page) {
        cursor = Math.max(cursor, row.seq);
        if (
          row.type !== "thread/extensionState/updated" ||
          row.data.kind !== CODEX_ASYNC_QUESTION_EXTENSION_KIND
        )
          continue;
        const state = codexAsyncQuestionStateSchema.safeParse(row.data.payload);
        if (state.success) questions.push(state.data);
      }
      if (page.length < EVENT_PAGE_SIZE) break;
    }
    if (cursor > storedCursor) {
      cursors.set(threadId, cursor);
      await bb.storage.kv.set(cursorKey(threadId), cursor);
    }
    return questions;
  }

  async function ask(
    threadId: string,
    state: CodexAsyncQuestionState,
  ): Promise<void> {
    const result = await bb.ui.requestInput({
      threadId,
      rendererId: CODEX_ASYNC_QUESTION_RENDERER_ID,
      title: truncateCodePoints(
        state.questions.length === 1
          ? state.questions[0].title
          : `${state.questions.length} questions`,
        PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
      ),
      payload: { questions: state.questions },
      timeoutMs: QUESTION_TIMEOUT_MS,
      presentation: {
        label: { pending: "Asking a question", completed: "Asked a question" },
        icon: { glyph: "MessageQuestion" },
      },
      describeSubmission: () => ({ title: "Answered" }),
    });
    if (result.outcome !== "submitted") return;
    const response = asyncQuestionResponseSchema.parse(result.value);
    await bb.sdk.threads.send({
      threadId,
      mode: "auto",
      input: [
        {
          type: "text",
          text: formatAsyncQuestionAnswer(state.questions, response),
          mentions: [],
        },
      ],
    });
  }

  function mayHaveNewQuestions(payload: {
    thread: { id: string; providerId: string };
  }): boolean {
    if (payload.thread.providerId !== CODEX_PROVIDER_ID) return false;
    const latestExtensionStateSequence =
      readLatestExtensionStateSequence(payload);
    if (latestExtensionStateSequence === null) return false;
    if (latestExtensionStateSequence !== undefined) {
      const cachedCursor = cursors.get(payload.thread.id);
      if (
        cachedCursor !== undefined &&
        latestExtensionStateSequence <= cachedCursor
      ) {
        return false;
      }
    }
    return true;
  }

  const onThreadEvents = (payload: {
    thread: { id: string; providerId: string };
    sequence: number;
  }) => {
    if (!mayHaveNewQuestions(payload)) return;
    const latestExtensionStateSequence =
      readLatestExtensionStateSequence(payload);
    const threadId = payload.thread.id;
    enqueue(threadId, async () => {
      for (const state of await readNewQuestions(
        threadId,
        latestExtensionStateSequence,
      )) {
        void ask(threadId, state).catch((error: unknown) => {
          bb.log.warn(
            `async question handling failed for thread ${threadId}: ${errorMessage(error)}`,
          );
        });
      }
    });
  };
  Object.defineProperty(onThreadEvents, THREAD_EVENT_FILTER_SYMBOL, {
    value: mayHaveNewQuestions,
    enumerable: false,
    configurable: true,
  });

  bb.events.on("experimental_thread.events", onThreadEvents);

  bb.events.on("thread.deleted", ({ thread }) => {
    cursors.delete(thread.id);
    void bb.storage.kv.delete(cursorKey(thread.id));
  });
}
