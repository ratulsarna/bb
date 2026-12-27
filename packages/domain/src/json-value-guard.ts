import type { JsonValue } from "./json-value.js";

function isJsonValueInner(value: unknown, seen: Set<object>): boolean {
  if (value === null) return true;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return true;
  if (kind === "number") return Number.isFinite(value);
  if (kind !== "object") return false;
  const obj = value as object;
  if (seen.has(obj)) return false;
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      for (let index = 0; index < obj.length; index += 1) {
        if (!isJsonValueInner(obj[index], seen)) return false;
      }
      return true;
    }
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) return false;
    for (const key of Object.keys(obj)) {
      if (!isJsonValueInner((obj as Record<string, unknown>)[key], seen)) {
        return false;
      }
    }
    return true;
  } finally {
    seen.delete(obj);
  }
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return true;
  if (kind === "number") return Number.isFinite(value);
  if (kind !== "object") return false;
  return isJsonValueInner(value, new Set());
}
