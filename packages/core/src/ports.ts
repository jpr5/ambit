/**
 * What the core needs from the world, passed in rather than reached for.
 *
 * The core has no I/O: no clock, no randomness, no storage. A host (Ambit's own app, or another
 * application that embeds the core) supplies these, and tests supply fixed ones so every result is
 * repeatable.
 */

/** The current time, in milliseconds since the Unix epoch. */
export type Clock = () => number;

/** Fills a buffer with cryptographically strong random bytes, as `crypto.getRandomValues` does. */
export type RandomBytes = (bytes: Uint8Array) => Uint8Array;

/** Who a record belongs to. Every stored row carries both, so a host can hold many people's networks. */
export type Scope = {
  tenantId: string;
  ownerId: string;
};
