import { expect, test } from "bun:test";
import { nameKey, nameLikeness } from "../src";

const like = (a: string, b: string) => nameLikeness(nameKey(a), nameKey(b));

test("two names may be one person: the same name, a middle initial, or a nickname", () => {
  expect(like("Sam Rivera", "Sam Rivera")).toBe("the same name");
  expect(like("Jackson Palmer", "Jackson W Palmer")).toBe(
    "the same first and last name",
  );
  expect(like("Joe Hale", "Joseph Hale")).toBe(
    "Joe and Joseph are the same first name",
  );
  expect(like("Ben Hale", "Benjamin Hale")).not.toBeNull();
});

test("different people stay different: another last name, another first name, one word", () => {
  expect(like("Joe Hale", "Joseph Moss")).toBeNull();
  expect(like("Ada Hale", "Ana Hale")).toBeNull();
  expect(like("Hale", "Hale")).toBeNull();
});
