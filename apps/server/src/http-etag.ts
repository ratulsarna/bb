import { createHash } from "node:crypto";
import { requestMatchesEntityTag } from "./services/files/entity-tag.js";

const REVALIDATED_JSON_CACHE_CONTROL = "private, no-cache";

export interface ConditionalJsonContext {
  req: {
    header(name: string): string | undefined;
  };
}

export function weakEntityTagForText(text: string): string {
  return `W/"${createHash("sha256").update(text).digest("hex").slice(0, 32)}"`;
}

export function conditionalJsonResponse<T>(
  context: ConditionalJsonContext,
  payload: T,
): Response {
  const json = JSON.stringify(payload);
  const etag = weakEntityTagForText(json);
  const headers = new Headers();
  headers.set("cache-control", REVALIDATED_JSON_CACHE_CONTROL);
  headers.set("etag", etag);
  headers.set("vary", "Accept-Encoding");
  if (requestMatchesEntityTag(context.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(json, { status: 200, headers });
}
