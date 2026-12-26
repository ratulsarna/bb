import { z } from "zod";

export interface JsonObject {
  [key: string]: JsonValue;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | JsonObject;

const CYCLE_CHECK_DEPTH = 32;
const MAX_RECURSION_DEPTH = 256;
const INVALID_JSON = Symbol("INVALID_JSON");

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    return true;
  }
  return (
    typeof proto === "object" &&
    Object.getPrototypeOf(proto) === null &&
    Object.prototype.hasOwnProperty.call(proto, "isPrototypeOf")
  );
}

interface IterativeFrame {
  node: object;
  children: unknown[];
  index: number;
}

function validateJsonValueIterative(
  root: object,
  ancestors: Set<object>,
): boolean {
  const stack: IterativeFrame[] = [];

  const pushContainer = (node: object): boolean => {
    if (ancestors.has(node)) {
      return false;
    }
    let children: unknown[];
    if (Array.isArray(node)) {
      children = node;
    } else if (isPlainObject(node)) {
      const record = node as Record<string, unknown>;
      const values: unknown[] = [];
      for (const key in record) {
        if (Object.prototype.hasOwnProperty.call(record, key)) {
          values.push(record[key]);
        }
      }
      children = values;
    } else {
      return false;
    }
    ancestors.add(node);
    stack.push({ node, children, index: 0 });
    return true;
  };

  if (!pushContainer(root)) {
    return false;
  }

  try {
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) {
        break;
      }
      if (frame.index >= frame.children.length) {
        ancestors.delete(frame.node);
        stack.pop();
        continue;
      }
      const child = frame.children[frame.index++];
      if (child === null) {
        continue;
      }
      if (typeof child === "string" || typeof child === "boolean") {
        continue;
      }
      if (typeof child === "number") {
        if (!Number.isFinite(child)) {
          return false;
        }
        continue;
      }
      if (typeof child !== "object") {
        return false;
      }
      if (!pushContainer(child)) {
        return false;
      }
    }
    return true;
  } finally {
    for (const frame of stack) {
      ancestors.delete(frame.node);
    }
  }
}

function validateContainer(
  value: object,
  depth: number,
  ancestors: Set<object> | undefined,
): boolean {
  let activeAncestors = ancestors;
  let tracked = false;
  if (depth >= CYCLE_CHECK_DEPTH) {
    if (activeAncestors === undefined) {
      activeAncestors = new Set<object>();
    }
    if (depth >= MAX_RECURSION_DEPTH) {
      return validateJsonValueIterative(value, activeAncestors);
    }
    if (activeAncestors.has(value)) {
      return false;
    }
    activeAncestors.add(value);
    tracked = true;
  }

  let valid = true;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!validateJsonValue(value[i], depth + 1, activeAncestors)) {
        valid = false;
        break;
      }
    }
  } else if (isPlainObject(value)) {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (
        Object.prototype.hasOwnProperty.call(record, key) &&
        !validateJsonValue(record[key], depth + 1, activeAncestors)
      ) {
        valid = false;
        break;
      }
    }
  } else {
    valid = false;
  }

  if (tracked && activeAncestors !== undefined) {
    activeAncestors.delete(value);
  }
  return valid;
}

function validateJsonValue(
  value: unknown,
  depth: number,
  ancestors: Set<object> | undefined,
): boolean {
  if (value === null) {
    return true;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object") {
    return false;
  }
  return validateContainer(value, depth, ancestors);
}

interface IterativeCloneFrame {
  node: object;
  target: JsonValue[] | JsonObject;
  keys: string[] | null;
  source: unknown[] | Record<string, unknown>;
  index: number;
}

function cloneJsonContainerIterative(
  root: object,
  ancestors: Set<object>,
): JsonValue | typeof INVALID_JSON {
  const stack: IterativeCloneFrame[] = [];

  const createFrame = (node: object): IterativeCloneFrame | undefined => {
    if (ancestors.has(node)) {
      return undefined;
    }
    if (Array.isArray(node)) {
      const target: JsonValue[] = Array.from<JsonValue>({
        length: node.length,
      });
      ancestors.add(node);
      return { node, target, keys: null, source: node, index: 0 };
    }
    if (isPlainObject(node)) {
      const record = node as Record<string, unknown>;
      const keys: string[] = [];
      for (const key in record) {
        if (Object.prototype.hasOwnProperty.call(record, key)) {
          keys.push(key);
        }
      }
      const target: JsonObject = {};
      ancestors.add(node);
      return { node, target, keys, source: record, index: 0 };
    }
    return undefined;
  };

  const rootFrame = createFrame(root);
  if (rootFrame === undefined) {
    return INVALID_JSON;
  }
  stack.push(rootFrame);

  try {
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) {
        break;
      }
      const limit =
        frame.keys === null
          ? (frame.source as unknown[]).length
          : frame.keys.length;
      if (frame.index >= limit) {
        ancestors.delete(frame.node);
        stack.pop();
        continue;
      }

      const currentIndex = frame.index++;
      let rawChild: unknown;
      let objectKey: string | undefined;
      if (frame.keys === null) {
        rawChild = (frame.source as unknown[])[currentIndex];
      } else {
        objectKey = frame.keys[currentIndex];
        if (objectKey === undefined) {
          continue;
        }
        rawChild = (frame.source as Record<string, unknown>)[objectKey];
      }

      if (objectKey === "__proto__") {
        if (!validateJsonValue(rawChild, MAX_RECURSION_DEPTH, ancestors)) {
          return INVALID_JSON;
        }
        continue;
      }

      let resolved: JsonValue;
      if (rawChild === null) {
        resolved = null;
      } else if (
        typeof rawChild === "string" ||
        typeof rawChild === "boolean"
      ) {
        resolved = rawChild;
      } else if (typeof rawChild === "number") {
        if (!Number.isFinite(rawChild)) {
          return INVALID_JSON;
        }
        resolved = rawChild;
      } else if (typeof rawChild === "object") {
        const childFrame = createFrame(rawChild);
        if (childFrame === undefined) {
          return INVALID_JSON;
        }
        resolved = childFrame.target;
        stack.push(childFrame);
      } else {
        return INVALID_JSON;
      }

      if (frame.keys === null) {
        (frame.target as JsonValue[])[currentIndex] = resolved;
      } else if (objectKey !== undefined) {
        (frame.target as JsonObject)[objectKey] = resolved;
      }
    }
    return rootFrame.target;
  } finally {
    for (const frame of stack) {
      ancestors.delete(frame.node);
    }
  }
}

function cloneJsonContainer(
  value: object,
  depth: number,
  ancestors: Set<object> | undefined,
): JsonValue | typeof INVALID_JSON {
  let activeAncestors = ancestors;
  let tracked = false;
  if (depth >= CYCLE_CHECK_DEPTH) {
    if (activeAncestors === undefined) {
      activeAncestors = new Set<object>();
    }
    if (depth >= MAX_RECURSION_DEPTH) {
      return cloneJsonContainerIterative(value, activeAncestors);
    }
    if (activeAncestors.has(value)) {
      return INVALID_JSON;
    }
    activeAncestors.add(value);
    tracked = true;
  }

  let result: JsonValue | typeof INVALID_JSON;
  if (Array.isArray(value)) {
    const out: JsonValue[] = Array.from<JsonValue>({ length: value.length });
    result = out;
    for (let i = 0; i < value.length; i++) {
      const cloned = cloneJsonValue(value[i], depth + 1, activeAncestors);
      if (cloned === INVALID_JSON) {
        result = INVALID_JSON;
        break;
      }
      out[i] = cloned;
    }
  } else if (isPlainObject(value)) {
    const record = value as Record<string, unknown>;
    const out: JsonObject = {};
    result = out;
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) {
        continue;
      }
      if (key === "__proto__") {
        if (!validateJsonValue(record[key], depth + 1, activeAncestors)) {
          result = INVALID_JSON;
          break;
        }
        continue;
      }
      const cloned = cloneJsonValue(record[key], depth + 1, activeAncestors);
      if (cloned === INVALID_JSON) {
        result = INVALID_JSON;
        break;
      }
      out[key] = cloned;
    }
  } else {
    result = INVALID_JSON;
  }

  if (tracked && activeAncestors !== undefined) {
    activeAncestors.delete(value);
  }
  return result;
}

function cloneJsonValue(
  value: unknown,
  depth: number,
  ancestors: Set<object> | undefined,
): JsonValue | typeof INVALID_JSON {
  if (value === null) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : INVALID_JSON;
  }
  if (typeof value !== "object") {
    return INVALID_JSON;
  }
  return cloneJsonContainer(value, depth, ancestors);
}

function cloneJsonObject(value: unknown): JsonObject | typeof INVALID_JSON {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return INVALID_JSON;
  }
  const cloned = cloneJsonContainer(value, 0, undefined);
  if (
    cloned === INVALID_JSON ||
    typeof cloned !== "object" ||
    cloned === null ||
    Array.isArray(cloned)
  ) {
    return INVALID_JSON;
  }
  return cloned;
}

export function isJsonValue(value: unknown): value is JsonValue {
  return validateJsonValue(value, 0, undefined);
}

export function isJsonObject(value: unknown): value is JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return validateContainer(value, 0, undefined);
}

function withJsonSchemaRepresentation<T extends z.ZodType>(
  schema: T,
  getShape: () => z.ZodType,
  customize?: (inst: z.core.$ZodType) => void,
): T {
  let cachedShape: z.ZodType | undefined;
  const resolveShape = (): z.ZodType => {
    cachedShape ??= getShape();
    return cachedShape;
  };
  const BaseConstr = schema._zod.constr;
  const bind = <S extends z.core.$ZodType>(inst: S): S => {
    inst._zod.constr = Constr;
    inst._zod.processJSONSchema = (ctx, _json, params) => {
      const shape = resolveShape();
      z.core.processSchema(shape, ctx, params);
      const seen = ctx.seen.get(inst);
      if (seen) {
        seen.ref = shape;
      }
    };
    customize?.(inst);
    return inst;
  };
  const Constr = function JsonSchemaConstr(def: unknown): z.core.$ZodType {
    return bind(new BaseConstr(def));
  } as unknown as typeof BaseConstr;
  return bind(schema);
}

export const jsonValueSchema: z.ZodType<JsonValue> =
  withJsonSchemaRepresentation(
    z.custom<JsonValue>(isJsonValue, "Invalid JSON value"),
    () =>
      z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.null(),
        z.array(jsonValueSchema),
        z.record(z.string(), jsonValueSchema),
      ]),
  );

export const jsonObjectSchema: z.ZodType<JsonObject> =
  withJsonSchemaRepresentation(
    z.custom<JsonObject>(() => true),
    () => z.record(z.string(), jsonValueSchema),
    (inst) => {
      inst._zod.parse = (payload) => {
        const cloned = cloneJsonObject(payload.value);
        if (cloned === INVALID_JSON) {
          payload.issues.push({
            code: "custom",
            input: payload.value,
            inst,
            message: "Invalid JSON object",
            continue: false,
          });
          return payload;
        }
        payload.value = cloned;
        return payload;
      };
    },
  );
