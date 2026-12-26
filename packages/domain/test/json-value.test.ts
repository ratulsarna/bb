import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  isJsonObject,
  isJsonValue,
  jsonObjectSchema,
  jsonValueSchema,
  type JsonObject,
  type JsonValue,
} from "../src/json-value.js";
import { parseStoredThreadEvent } from "../src/stored-thread-event.js";
import { threadScope, turnScope } from "../src/thread-event-scope.js";

const referenceJsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(referenceJsonValueSchema),
    z.record(z.string(), referenceJsonValueSchema),
  ]),
);

const referenceJsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  referenceJsonValueSchema,
);

class CustomThing {
  a = 1;
}

class ArraySubclass extends Array<unknown> {}

function makeDeepObject(depth: number, leaf: unknown): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current = root;
  for (let i = 0; i < depth; i++) {
    const next: Record<string, unknown> = {};
    current.child = next;
    current = next;
  }
  current.leaf = leaf;
  return root;
}

function makeDeepArray(depth: number, leaf: unknown): unknown[] {
  const root: unknown[] = [];
  let current = root;
  for (let i = 0; i < depth; i++) {
    const next: unknown[] = [];
    current.push(next);
    current = next;
  }
  current.push(leaf);
  return root;
}

describe("jsonValueSchema and jsonObjectSchema", () => {
  const sparseArray: unknown[] = [];
  sparseArray[2] = 1;

  const arrayWithExtraProp = Object.assign([1, "two"], {
    extra: () => {},
  });

  const nullProtoValid = Object.assign(
    Object.create(null) as Record<string, unknown>,
    {
      a: 1,
      b: [true, null, "ok"],
    },
  );

  const nullProtoInvalid = Object.assign(
    Object.create(null) as Record<string, unknown>,
    {
      a: undefined,
    },
  );

  const nonEnumerableInvalid = { ok: true };
  Object.defineProperty(nonEnumerableInvalid, "hidden", {
    value: () => {},
    enumerable: false,
  });

  const foreignObjectProto = Object.create(null) as Record<string, unknown>;
  foreignObjectProto.isPrototypeOf = Object.prototype.isPrototypeOf;
  const crossRealmObject = Object.assign(
    Object.create(foreignObjectProto) as Record<string, unknown>,
    { a: 1, b: [true, null, "x"], c: { nested: 2 } },
  );

  const shared = { x: 1, y: ["a", null] };
  const sharedDag = { first: shared, second: [shared, { third: shared }] };

  const parityCases: readonly [string, unknown][] = [
    ["empty string", ""],
    ["string", "hello"],
    ["unicode string", "rocket 🚀"],
    ["zero", 0],
    ["negative zero", -0],
    ["integer", 42],
    ["float", -3.14159],
    ["MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER],
    ["MIN_VALUE", Number.MIN_VALUE],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["true", true],
    ["false", false],
    ["null", null],
    ["undefined", undefined],
    ["bigint", 1n],
    ["symbol", Symbol("s")],
    ["function", () => {}],
    ["Date", new Date(0)],
    ["Map", new Map([["a", 1]])],
    ["Set", new Set([1, 2])],
    ["RegExp", /abc/u],
    ["Error", new Error("boom")],
    ["Uint8Array", new Uint8Array([1, 2, 3])],
    ["boxed Number", new Number(1)],
    ["boxed String", new String("a")],
    ["boxed Boolean", new Boolean(true)],
    ["class instance", new CustomThing()],
    ["empty array", []],
    ["array of primitives", [1, "a", true, false, null]],
    ["nested array", [[1, [2, { a: [null] }]]]],
    ["array subclass", ArraySubclass.from([1, "a"])],
    ["array with undefined", [1, undefined]],
    ["array with NaN", [1, Number.NaN]],
    ["array with function", [() => {}]],
    ["array with Date", [new Date(0)]],
    ["sparse array", sparseArray],
    ["array with extra non-index property", arrayWithExtraProp],
    ["empty object", {}],
    ["nested plain object", { a: 1, b: { c: [true, null, "x"] } }],
    ["object with undefined value", { a: undefined }],
    ["object with nested NaN", { a: { b: [Number.NaN] } }],
    ["object with nested Infinity", { a: { b: Number.POSITIVE_INFINITY } }],
    ["object with function value", { fn: () => {} }],
    ["object with symbol value", { sym: Symbol("v") }],
    ["object with bigint value", { big: 2n }],
    ["object with Date value", { at: new Date(0) }],
    ["object with Map value", { map: new Map() }],
    ["object with Set value", { set: new Set() }],
    ["object with class instance", { custom: new CustomThing() }],
    ["null-prototype valid object", nullProtoValid],
    ["null-prototype invalid object", nullProtoInvalid],
    ["non-enumerable invalid property", nonEnumerableInvalid],
    ["cross-realm plain object", crossRealmObject],
    ["shared non-cyclic DAG", sharedDag],
  ];

  it.each(parityCases)(
    "matches reference recursive Zod schema for %s",
    (_name, input) => {
      const refVal = referenceJsonValueSchema.safeParse(input);
      const fastVal = jsonValueSchema.safeParse(input);
      expect(fastVal.success).toBe(refVal.success);
      expect(isJsonValue(input)).toBe(refVal.success);

      const refObj = referenceJsonObjectSchema.safeParse(input);
      const fastObj = jsonObjectSchema.safeParse(input);
      expect(fastObj.success).toBe(refObj.success);
      expect(isJsonObject(input)).toBe(refObj.success);
    },
  );

  it("rejects objects with non-plain inherited prototypes", () => {
    const withCustomProto = Object.create({ inherited: 1 }) as Record<
      string,
      unknown
    >;
    withCustomProto.own = 2;

    expect(jsonValueSchema.safeParse(withCustomProto).success).toBe(false);
    expect(jsonObjectSchema.safeParse(withCustomProto).success).toBe(false);
    expect(isJsonValue(withCustomProto)).toBe(false);
    expect(isJsonObject(withCustomProto)).toBe(false);
  });

  it("handles own __proto__ keys safely without prototype pollution", () => {
    const parsedFromJson: unknown = JSON.parse(
      '{"__proto__":{"polluted":true},"a":1}',
    );
    const valid = jsonObjectSchema.safeParse(parsedFromJson);
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(Object.getPrototypeOf(valid.data)).toBe(Object.prototype);
      expect(valid.data.a).toBe(1);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const invalidProtoValue = Object.defineProperty({ a: 1 }, "__proto__", {
      value: () => {},
      enumerable: true,
      configurable: true,
    });
    expect(jsonValueSchema.safeParse(invalidProtoValue).success).toBe(false);
    expect(jsonObjectSchema.safeParse(invalidProtoValue).success).toBe(false);
  });

  it("rejects circular references cleanly without throwing RangeError", () => {
    const selfObj: Record<string, unknown> = { a: 1 };
    selfObj.self = selfObj;
    expect(jsonValueSchema.safeParse(selfObj).success).toBe(false);
    expect(jsonObjectSchema.safeParse(selfObj).success).toBe(false);

    const selfArr: unknown[] = [1];
    selfArr.push(selfArr);
    expect(jsonValueSchema.safeParse(selfArr).success).toBe(false);

    const nodeA: Record<string, unknown> = {};
    const nodeB: Record<string, unknown> = { a: nodeA };
    nodeA.b = nodeB;
    expect(jsonValueSchema.safeParse({ root: nodeA }).success).toBe(false);

    const deepCycleRoot = makeDeepObject(300, null);
    let tail = deepCycleRoot;
    while (tail.child !== undefined) {
      tail = tail.child as Record<string, unknown>;
    }
    tail.cycle = deepCycleRoot;
    expect(jsonValueSchema.safeParse(deepCycleRoot).success).toBe(false);
    expect(jsonObjectSchema.safeParse(deepCycleRoot).success).toBe(false);
  });

  it("handles deeply nested valid structures and deep shared DAGs without stack overflow", () => {
    const deepValidObj = makeDeepObject(400, { ok: true, count: 400 });
    expect(jsonValueSchema.safeParse(deepValidObj).success).toBe(true);
    expect(jsonObjectSchema.safeParse(deepValidObj).success).toBe(true);

    const deepInvalidObj = makeDeepObject(400, Number.NaN);
    expect(jsonValueSchema.safeParse(deepInvalidObj).success).toBe(false);

    const deepValidArr = makeDeepArray(400, "leaf");
    expect(jsonValueSchema.safeParse(deepValidArr).success).toBe(true);

    const deepInvalidArr = makeDeepArray(400, undefined);
    expect(jsonValueSchema.safeParse(deepInvalidArr).success).toBe(false);

    const deepShared = { leaf: [1, 2, 3] };
    const deepDag = makeDeepObject(300, { a: deepShared, b: [deepShared] });
    expect(jsonValueSchema.safeParse(deepDag).success).toBe(true);
  });

  it("emits byte-for-byte identical JSON Schema to the recursive Zod definition", () => {
    const fingerprintOpts = {
      unrepresentable: "any" as const,
      io: "input" as const,
      cycles: "ref" as const,
      reused: "inline" as const,
    };

    const pairs: readonly [string, z.ZodType, z.ZodType][] = [
      ["jsonValueSchema", referenceJsonValueSchema, jsonValueSchema],
      ["jsonObjectSchema", referenceJsonObjectSchema, jsonObjectSchema],
      [
        "jsonValueSchema.nullable()",
        referenceJsonValueSchema.nullable(),
        jsonValueSchema.nullable(),
      ],
      [
        "jsonValueSchema.optional()",
        referenceJsonValueSchema.optional(),
        jsonValueSchema.optional(),
      ],
      [
        "jsonValueSchema.refine()",
        referenceJsonValueSchema.refine((v) => v !== null),
        jsonValueSchema.refine((v) => v !== null),
      ],
      [
        "jsonObjectSchema.superRefine()",
        referenceJsonObjectSchema.superRefine(() => {}),
        jsonObjectSchema.superRefine(() => {}),
      ],
      [
        "jsonObjectSchema.default({})",
        referenceJsonObjectSchema.default({}),
        jsonObjectSchema.default({}),
      ],
      [
        "composite object",
        z.object({
          payload: referenceJsonValueSchema,
          meta: referenceJsonObjectSchema,
          refined: referenceJsonValueSchema.refine(() => true),
          record: z.record(z.string(), referenceJsonValueSchema),
        }),
        z.object({
          payload: jsonValueSchema,
          meta: jsonObjectSchema,
          refined: jsonValueSchema.refine(() => true),
          record: z.record(z.string(), jsonValueSchema),
        }),
      ],
    ];

    for (const [label, expectedSchema, actualSchema] of pairs) {
      expect(
        z.toJSONSchema(actualSchema, fingerprintOpts),
        `${label} (fingerprint options)`,
      ).toEqual(z.toJSONSchema(expectedSchema, fingerprintOpts));
      expect(
        z.toJSONSchema(actualSchema),
        `${label} (default options)`,
      ).toEqual(z.toJSONSchema(expectedSchema));
    }
  });

  it("validates real parseStoredThreadEvent boundaries with nested JSON payloads", () => {
    const extensionEvent = parseStoredThreadEvent({
      type: "thread/extensionState/updated",
      threadId: "thr_1",
      providerThreadId: "pthr_1",
      scope: threadScope(),
      data: {
        kind: "bb--git/status",
        payload: {
          branch: "main",
          files: [{ path: "a.ts", staged: true, additions: 3 }],
          empty: null,
        },
      },
    });
    expect(extensionEvent.type).toBe("thread/extensionState/updated");

    expect(() =>
      parseStoredThreadEvent({
        type: "thread/extensionState/updated",
        threadId: "thr_1",
        providerThreadId: "pthr_1",
        scope: threadScope(),
        data: {
          kind: "bb--git/status",
          payload: { broken: Number.NaN },
        },
      }),
    ).toThrow();

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() =>
      parseStoredThreadEvent({
        type: "thread/extensionState/updated",
        threadId: "thr_1",
        providerThreadId: "pthr_1",
        scope: threadScope(),
        data: {
          kind: "bb--git/status",
          payload: cyclic,
        },
      }),
    ).toThrow();

    const toolEvent = parseStoredThreadEvent({
      type: "item/completed",
      threadId: "thr_1",
      providerThreadId: "pthr_1",
      scope: turnScope("turn_1"),
      data: {
        item: {
          type: "toolCall",
          id: "call_1",
          tool: "search",
          status: "completed",
          arguments: { query: "jsonValueSchema", filters: ["ts"], limit: 20 },
          output: "ok",
        },
      },
    });
    expect(toolEvent.type).toBe("item/completed");
  });
});
