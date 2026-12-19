import { describe, expect, test } from "bun:test";
import {
  factKey,
  isMoreSpecificDate,
  normalizeDate,
  normalizeFactValue,
} from "../src";

describe("normalizeDate", () => {
  test.each([
    ["1985-03-03", "1985-03-03"],
    ["1985-03-03T00:00:00Z", "1985-03-03"],
    ["19850303", "1985-03-03"],
    ["--0303", "--03-03"],
    ["--03-03", "--03-03"],
    ["March 3", "--03-03"],
    ["March 3, 1985", "1985-03-03"],
    ["Mar. 3rd 1985", "1985-03-03"],
    ["3 March 1985", "1985-03-03"],
    ["3rd of March", "--03-03"],
    ["February 29", "--02-29"],
    ["1985-02-29", null],
    ["2000-02-29", "2000-02-29"],
    ["03/04/1985", null],
    ["April 31", null],
    ["Ma 3", null],
    ["someday", null],
  ])("%p → %p", (raw, expected) => {
    expect(normalizeDate(raw)).toBe(expected);
  });
});

describe("factKey", () => {
  test("the same birthday written two ways is the same fact", () => {
    expect(factKey("birthday", "March 3")).toBe(factKey("birthday", "--03-03"));
  });

  test("a birthday with the year and one without are the same fact", () => {
    expect(factKey("birthday", "1985-03-03")).toBe(
      factKey("birthday", "March 3"),
    );
    expect(isMoreSpecificDate("--03-03", "1985-03-03")).toBe(true);
    expect(isMoreSpecificDate("1985-03-03", "--03-03")).toBe(false);
  });

  test("case and spacing do not make a new fact", () => {
    expect(factKey("preference", "Prefers  oat milk")).toBe(
      factKey("preference", "prefers oat milk"),
    );
  });

  test("a note keeps its lines, but spacing still does not make a new fact", () => {
    expect(
      normalizeFactValue(
        "note",
        "Met at the meetup.  \r\n  Likes oat milk.\n\n\n\nCall in May.",
      ),
    ).toBe("Met at the meetup.\nLikes oat milk.\n\nCall in May.");
    expect(factKey("note", "a\nb")).toBe(factKey("note", "a  b"));
  });

  test("a birthday that is not a date is not a fact", () => {
    expect(factKey("birthday", "sometime in spring")).toBeNull();
    expect(normalizeFactValue("note", "   ")).toBeNull();
  });
});
