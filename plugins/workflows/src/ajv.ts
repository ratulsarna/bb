import { createRequire } from "node:module";
import type AjvInstance from "ajv";

type AjvConstructor = new (options?: {
  strict?: boolean;
  allErrors?: boolean;
}) => AjvInstance;

let cachedAjvConstructor: AjvConstructor | null = null;

function isAjvConstructor(value: unknown): value is AjvConstructor {
  return typeof value === "function";
}

function resolveAjvConstructor(loaded: unknown): AjvConstructor {
  if (isAjvConstructor(loaded)) return loaded;
  if (typeof loaded === "object" && loaded !== null) {
    const candidate: unknown = Reflect.get(loaded, "default");
    if (isAjvConstructor(candidate)) return candidate;
  }
  throw new Error("Could not load Ajv constructor");
}

export function createAjv(): AjvInstance {
  if (cachedAjvConstructor === null) {
    const loaded: unknown =
      typeof require === "function"
        ? require("ajv")
        : createRequire(import.meta.url)("ajv");
    cachedAjvConstructor = resolveAjvConstructor(loaded);
  }
  return new cachedAjvConstructor({ strict: false, allErrors: true });
}
