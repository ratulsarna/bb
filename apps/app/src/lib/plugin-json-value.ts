import { isJsonValue } from "@bb/domain/json-value-guard";
import type { JsonValue } from "@get-bb/plugin-sdk";

export function serializePluginPanelParams(
  params: JsonValue | undefined,
): string | null {
  if (params === undefined) return null;
  if (!isJsonValue(params)) {
    throw new Error('"params" must be a JSON value');
  }
  const serialized = JSON.stringify(params);
  if (serialized === undefined) {
    throw new Error('"params" must be a JSON value');
  }
  return serialized;
}

export function parsePersistedPluginPanelParams(
  paramsJson: string | null,
): JsonValue | null {
  if (paramsJson === null) return null;
  try {
    const parsed: unknown = JSON.parse(paramsJson);
    return isJsonValue(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
