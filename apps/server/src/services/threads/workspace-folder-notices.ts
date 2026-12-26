import { createEventId } from "@bb/db";
import { WORKSPACE_FOLDERS_MISSING_OPERATION, threadScope } from "@bb/domain";
import type { AppDeps } from "../../types.js";
import { appendThreadEvent } from "./thread-events.js";

const MAX_REPORTED_MISSING_FOLDERS_THREADS = 1_024;
const reportedMissingFolders = new WeakMap<object, Map<string, string>>();

interface ReportMissingWorkspaceFoldersArgs {
  environmentId: string;
  missingPaths: readonly string[];
  threadId: string;
}

export function forgetReportedMissingWorkspaceFolders(
  db: object,
  threadId: string,
): void {
  reportedMissingFolders.get(db)?.delete(threadId);
}

export function reportMissingWorkspaceFolders(
  deps: Pick<AppDeps, "db" | "hub">,
  args: ReportMissingWorkspaceFoldersArgs,
): void {
  let reportedByThread = reportedMissingFolders.get(deps.db);
  if (reportedByThread === undefined) {
    reportedByThread = new Map();
    reportedMissingFolders.set(deps.db, reportedByThread);
  }
  if (args.missingPaths.length === 0) {
    reportedByThread.delete(args.threadId);
    return;
  }
  const key = JSON.stringify(args.missingPaths);
  const existing = reportedByThread.get(args.threadId);
  if (existing === key) {
    reportedByThread.delete(args.threadId);
    reportedByThread.set(args.threadId, existing);
    return;
  }
  reportedByThread.delete(args.threadId);
  reportedByThread.set(args.threadId, key);
  while (reportedByThread.size > MAX_REPORTED_MISSING_FOLDERS_THREADS) {
    const oldest = reportedByThread.keys().next();
    if (oldest.done) break;
    reportedByThread.delete(oldest.value);
  }
  const pronoun = args.missingPaths.length === 1 ? "it exists" : "they exist";
  appendThreadEvent(deps, {
    threadId: args.threadId,
    environmentId: args.environmentId,
    type: "system/operation",
    scope: threadScope(),
    data: {
      operation: WORKSPACE_FOLDERS_MISSING_OPERATION,
      operationId: createEventId(),
      status: "failed",
      message: `${args.missingPaths.join(", ")}. The agent can't use this until ${pronoun}.`,
      metadata: { missingPaths: [...args.missingPaths] },
    },
  });
}
