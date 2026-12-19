import type { Clock, RandomBytes } from "./ports";

/**
 * A UUIDv7 (RFC 9562): 48 bits of Unix milliseconds, then random bits.
 *
 * Time-ordered, so new rows land at the end of an index, and globally unique, so a local database can
 * later be moved into another host without IDs clashing.
 */
export function uuidv7(now: Clock, random: RandomBytes): string {
  const ms = now();
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 0xffff_ffff_ffff) {
    throw new RangeError(
      `uuidv7: the clock gave ${ms}, which is not a 48-bit millisecond time`,
    );
  }
  const bytes = new Uint8Array(16);
  bytes.set(random(new Uint8Array(10)), 6);
  // 48-bit big-endian timestamp. Division, not bit shifts: shifts in JavaScript are 32-bit.
  let rest = ms;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f); // version 7
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f); // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * A UUIDv7 maker whose IDs always sort in the order they were made, even many in one millisecond.
 *
 * RFC 9562's fixed-length counter (section 6.2, method 1): the 12 bits after the version hold a
 * counter that starts at a random value below 2048 each new millisecond and counts up within it.
 * If it runs out, the time is moved on a millisecond. A clock that goes backwards is held at the
 * latest time seen.
 */
export function uuidv7Generator(now: Clock, random: RandomBytes): () => string {
  let lastMs = -1;
  let counter = 0;
  return () => {
    const ms = now();
    if (ms > lastMs) {
      lastMs = ms;
      const seed = random(new Uint8Array(2));
      counter = (((seed[0] ?? 0) << 8) | (seed[1] ?? 0)) & 0x7ff;
    } else {
      counter++;
      if (counter > 0xfff) {
        lastMs++;
        counter = 0;
      }
    }
    const id = uuidv7(() => lastMs, random);
    const hex = (counter | 0x7000).toString(16);
    return `${id.slice(0, 14)}${hex}${id.slice(18)}`;
  };
}

/** The millisecond time a UUIDv7 was made at. */
export function uuidv7Time(id: string): number {
  const hex = id.replaceAll("-", "").slice(0, 12);
  if (!/^[0-9a-f]{12}$/i.test(hex)) throw new TypeError(`Not a UUID: ${id}`);
  return Number.parseInt(hex, 16);
}
