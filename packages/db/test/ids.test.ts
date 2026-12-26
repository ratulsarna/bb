import { afterEach, describe, expect, it, vi } from "vitest";
import { GENERATED_ID_ALPHABET } from "@bb/domain";
import { createEventId } from "../src/ids.js";

const EVENT_ID_PATTERN = new RegExp(
  `^evt_[${GENERATED_ID_ALPHABET}]{22}$`,
  "u",
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createEventId", () => {
  it("uses the evt_ prefix and URL-safe sorted alphabet", () => {
    const id = createEventId();
    expect(id).toMatch(EVENT_ID_PATTERN);
  });

  it("is strictly monotonic across rapid calls in the same millisecond and across clock regressions", () => {
    let now = Date.now() + 60_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    let previous = createEventId();
    expect(previous).toMatch(EVENT_ID_PATTERN);
    for (let i = 0; i < 5_000; i += 1) {
      const next = createEventId();
      expect(next).toMatch(EVENT_ID_PATTERN);
      expect(next > previous).toBe(true);
      previous = next;
    }

    now -= 5_000;
    for (let i = 0; i < 100; i += 1) {
      const next = createEventId();
      expect(next > previous).toBe(true);
      previous = next;
    }

    now += 10_000;
    const afterAdvance = createEventId();
    expect(afterAdvance > previous).toBe(true);
  });

  it("generates 100,000 unique strictly increasing IDs", () => {
    const seen = new Set<string>();
    let previous = "";
    for (let i = 0; i < 100_000; i += 1) {
      const id = createEventId();
      expect(id.startsWith("evt_")).toBe(true);
      if (previous !== "") {
        expect(id > previous).toBe(true);
      }
      seen.add(id);
      previous = id;
    }
    expect(seen.size).toBe(100_000);
  });
});
