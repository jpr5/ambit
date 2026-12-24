/** Finding people by what is known about them, and who seems to know whom. */
import { describe, expect, test } from "bun:test";
import {
  explainShared,
  MAX_SHARED,
  mentions,
  namesPlace,
  normalizeAsOf,
  sharedContacts,
} from "../src";

describe("whether a text mentions a phrase", () => {
  test.each([
    ["Hired four designers last year", "hired designer", true],
    ["Head of Design at Example", "design head", true],
    ["Café owner in Köln", "cafe koln", true],
    ["Works on climate", "lima", false],
    ["Runs marketing", "art", false],
    ["Hired four engineers", "hired designers", false],
    ["Anything", "  ", false],
  ])("%p mentions %p: %p", (text, phrase, expected) => {
    expect(mentions(text, phrase)).toBe(expected);
  });
});

test.each([
  ["Santa Monica, California", "santa monica", true],
  ["Greater Los Angeles Area", "Los Angeles", true],
  ["Atlanta, Georgia", "LA", false],
  ["Los Alamos and Angeles City", "Los Angeles", false],
  ["Denver", "", false],
])("%p is in %p: %p", (location, place, expected) => {
  expect(namesPlace(location, place)).toBe(expected);
});

describe("who was on the same mail and meetings", () => {
  test("a small meeting says more than a mail to many, and a crowd says nothing", () => {
    const crowd = Array.from({ length: MAX_SHARED }, (_, i) => `guest${i}`);
    const found = sharedContacts(
      [
        { kind: "meeting", at: Date.UTC(2026, 10, 2), people: ["a", "b"] },
        { kind: "email", at: Date.UTC(2026, 9, 1), people: ["a", "b", "c"] },
        { kind: "meeting", at: 5, people: ["a", ...crowd] },
        { kind: "meeting", at: 6, people: ["b", "c"] },
        { kind: "email", at: 7, people: ["a"] },
      ],
      "a",
    );
    expect([...found.keys()].sort()).toEqual(["b", "c"]);
    const b = found.get("b");
    const c = found.get("c");
    if (!b || !c) throw new Error("expected both");
    expect(b.weight).toBeGreaterThan(c.weight);
    expect(explainShared(b)).toBe(
      "on 1 meeting and 1 email together with you, last 2026-11-02",
    );
  });
});

test.each([
  ["2026", "2026"],
  [" 2026-11 ", "2026-11"],
  ["2026-11-04", "2026-11-04"],
  ["2026-02-30", null],
  ["2026-13", null],
  ["last week", null],
])("as of %p is %p", (raw, expected) => {
  expect(normalizeAsOf(raw)).toBe(expected);
});
