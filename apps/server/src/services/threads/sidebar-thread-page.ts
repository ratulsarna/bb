import { listSidebarCompactSummaryPage, listSidebarThreadPage } from "@bb/db";
import {
  DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT,
  MAX_SIDEBAR_THREAD_PAGE_LIMIT,
  type SidebarThreadPageQuery,
} from "@bb/server-contract";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { parseBoundedPositiveOptionalInteger } from "../lib/validation.js";

const cursorSchema = z.object({
  inactive: z.union([z.literal(0), z.literal(1)]),
  attentionAt: z.number().int(),
  createdAt: z.number().int(),
  id: z.string().min(1),
  sectionId: z.string().nullable().optional(),
});

function decodeCursor(
  value: string | undefined,
  sectionId: string | null | undefined,
) {
  if (value === undefined) return null;
  try {
    const result = cursorSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
    if (result.sectionId === sectionId) return result;
  } catch {}
  throw new ApiError(400, "invalid_request", "Invalid sidebar page cursor");
}

export function readSidebarThreadPage(
  deps: Pick<AppDeps, "db">,
  query: SidebarThreadPageQuery & {
    includePinnedRoots?: boolean;
    expandedThreadIds?: readonly string[];
    includeThreadIds?: readonly string[];
  },
) {
  if (query.sectionId !== undefined && query.unsectioned === "true") {
    throw new ApiError(
      400,
      "invalid_request",
      "sectionId and unsectioned cannot be used together",
    );
  }
  const sectionId = query.unsectioned === "true" ? null : query.sectionId;
  const limit = parseBoundedPositiveOptionalInteger({
    name: "limit",
    value: query.limit,
    defaultValue: DEFAULT_SIDEBAR_THREAD_PAGE_LIMIT,
    max: MAX_SIDEBAR_THREAD_PAGE_LIMIT,
  });
  const cursor = decodeCursor(query.cursor, sectionId);
  if (query.children === "summary") {
    const { threads, childCounts, nextCursor } = listSidebarCompactSummaryPage(
      deps.db,
      {
        cursor,
        limit,
        ...(sectionId !== undefined ? { sectionId } : {}),
        includePinnedRoots: query.includePinnedRoots === true,
        expandedThreadIds: query.expandedThreadIds,
        includeThreadIds: query.includeThreadIds,
      },
    );
    return {
      rows: threads,
      childCounts,
      nextCursor:
        nextCursor === null
          ? null
          : Buffer.from(JSON.stringify({ ...nextCursor, sectionId })).toString(
              "base64url",
            ),
    };
  }
  const { threads, nextCursor } = listSidebarThreadPage(deps.db, {
    cursor,
    limit,
    ...(sectionId !== undefined ? { sectionId } : {}),
  });
  return {
    rows: threads,
    childCounts: undefined,
    nextCursor:
      nextCursor === null
        ? null
        : Buffer.from(JSON.stringify({ ...nextCursor, sectionId })).toString(
            "base64url",
          ),
  };
}
