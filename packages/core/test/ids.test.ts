import { expect, test } from "bun:test";
import { uuidv7, uuidv7Generator, uuidv7Time } from "../src";

const fixedRandom = (bytes: Uint8Array) => bytes.fill(0xff);

test("a UUIDv7 carries its time, version and variant", () => {
  const at = Date.UTC(2026, 11, 18, 23, 45, 0);
  const id = uuidv7(() => at, fixedRandom);
  expect(id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(uuidv7Time(id)).toBe(at);
});

test("later IDs sort after earlier ones", () => {
  const random = (bytes: Uint8Array) => {
    crypto.getRandomValues(bytes as Uint8Array<ArrayBuffer>);
    return bytes;
  };
  const ids = [1, 2, 3, 1_000, 1_000_000].map((ms) =>
    uuidv7(() => 1_766_000_000_000 + ms, random),
  );
  expect([...ids].sort()).toEqual(ids);
});

test("IDs made in the same millisecond still sort in the order they were made", () => {
  const random = (bytes: Uint8Array) => {
    crypto.getRandomValues(bytes as Uint8Array<ArrayBuffer>);
    return bytes;
  };
  const next = uuidv7Generator(() => 1_766_000_000_000, random);
  const ids = Array.from({ length: 10_000 }, next);
  expect([...ids].sort()).toEqual(ids);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids.slice(0, 50)) {
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  }
});

test("a clock that steps backwards does not break the order", () => {
  const times = [5_000, 6_000, 4_000, 6_000, 7_000];
  const next = uuidv7Generator(() => times.shift() ?? 0, fixedRandom);
  const ids = Array.from({ length: 5 }, next);
  expect([...ids].sort()).toEqual(ids);
});

test("a clock outside 48 bits is refused", () => {
  expect(() => uuidv7(() => -1, fixedRandom)).toThrow(RangeError);
  expect(() => uuidv7(() => 2 ** 48, fixedRandom)).toThrow(RangeError);
});
