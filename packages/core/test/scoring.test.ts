import { describe, expect, test } from "bun:test";
import {
  coolingOff,
  DEFAULT_SCORE_SETTINGS,
  explainCooling,
  explainScore,
  type Interaction,
  scoreRelationship,
} from "../src";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 12);
const daysAgo = (days: number) => NOW - days * DAY;

/** An email every `every` days for `count` times, alternating who wrote it, the latest `latest` days ago. */
function thread(count: number, every: number, latest = 0): Interaction[] {
  return Array.from({ length: count }, (_, i) => ({
    at: daysAgo(latest + i * every),
    kind: "email" as const,
    direction: i % 2 === 0 ? ("sent" as const) : ("received" as const),
  }));
}

describe("scoreRelationship", () => {
  test("nobody you have never been in touch with scores zero", () => {
    const result = scoreRelationship([], NOW);
    expect(result.score).toBe(0);
    expect(explainScore(result)).toBe("No email or meetings yet.");
  });

  test("regular two-way contact this month scores high, and says why", () => {
    const result = scoreRelationship(
      [
        ...thread(24, 7),
        { at: daysAgo(3), kind: "meeting", direction: "both" },
      ],
      NOW,
    );
    expect(result.score).toBeGreaterThanOrEqual(80);
    expect(result.parts.twoWay).toBe(1);
    expect(explainScore(result)).toBe(
      "1 meeting and 24 emails (you wrote 12, they wrote 12) in the past year; last in touch 2026-12-18.",
    );
  });

  test("the same history a year ago scores far lower", () => {
    const recent = scoreRelationship(thread(24, 7), NOW).score;
    const old = scoreRelationship(thread(24, 7, 300), NOW).score;
    expect(old).toBeLessThan(recent / 2);
  });

  test("mail that only goes one way scores lower than a conversation", () => {
    const oneWay = thread(20, 7).map((i) => ({
      ...i,
      direction: "received" as const,
    }));
    const both = scoreRelationship(thread(20, 7), NOW);
    const onlyTheirs = scoreRelationship(oneWay, NOW);
    expect(onlyTheirs.parts.twoWay).toBe(0);
    expect(onlyTheirs.score).toBeLessThan(both.score);
  });

  test("a meeting counts for more than an email", () => {
    const email = scoreRelationship(
      [{ at: daysAgo(10), kind: "email", direction: "sent" }],
      NOW,
    );
    const meeting = scoreRelationship(
      [{ at: daysAgo(10), kind: "meeting", direction: "both" }],
      NOW,
    );
    expect(meeting.parts.frequency).toBeGreaterThan(email.parts.frequency);
  });

  test("a meeting next week has not happened yet", () => {
    const result = scoreRelationship(
      [{ at: NOW + 7 * DAY, kind: "meeting", direction: "both" }],
      NOW,
    );
    expect(result.score).toBe(0);
    expect(result.lastContact).toBeNull();
  });

  test("weights are the person's to change", () => {
    const history = thread(4, 30, 100);
    const recencyOnly = scoreRelationship(history, NOW, {
      ...DEFAULT_SCORE_SETTINGS,
      weights: { recency: 1, frequency: 0, twoWay: 0 },
    });
    expect(recencyOnly.score).toBe(Math.round(100 * 0.5 ** (100 / 90)));
  });

  // Found on a real mailbox: a teammate with 45 meetings and an email scored 99, the CEO with 395
  // meetings and 684 emails scored 94. Everyone active looked the same.
  test("much more contact scores higher than a good amount, and writing more than you is still two-way", () => {
    const meetings = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        at: daysAgo(1 + (i % 300)),
        kind: "meeting" as const,
        direction: "both" as const,
      }));
    const some = scoreRelationship(
      [...meetings(45), { at: daysAgo(2), kind: "email", direction: "sent" }],
      NOW,
    );
    const lots = scoreRelationship(
      [
        ...meetings(395),
        ...thread(684, 0.5).map((i, n) => ({
          ...i,
          direction: n % 3 === 0 ? ("sent" as const) : ("received" as const),
        })),
      ],
      NOW,
    );
    expect(lots.score).toBeGreaterThan(some.score + 5);
    expect(lots.parts.twoWay).toBe(1);
    expect(some.score).toBeLessThan(95);
  });

  test("years of mail do not overflow", () => {
    const lots = thread(200_000, 0.01);
    expect(() => scoreRelationship(lots, NOW)).not.toThrow();
  });
});

describe("coolingOff", () => {
  test("weekly contact that stopped two months ago is going cold, and says why", () => {
    const cooling = coolingOff(thread(16, 7, 60), NOW);
    expect(cooling).toEqual({
      usualGapDays: 7,
      quietDays: 60,
      lastContact: daysAgo(60),
    });
    expect(cooling && explainCooling(cooling)).toBe(
      "You were usually in touch every 7 days; it has been 60 days since 2026-10-19.",
    );
  });

  test("a quarterly catch-up a month ago is not going cold", () => {
    expect(coolingOff(thread(6, 90, 30), NOW)).toBeNull();
  });

  test("a quarterly catch-up that missed two quarters is", () => {
    expect(coolingOff(thread(6, 90, 280), NOW)?.usualGapDays).toBe(90);
  });

  // Found on a real mailbox: a vendor's six busy weeks of contract mail kept coming back as someone
  // to get back in touch with.
  test("a burst of mail that ended is a finished project, not a relationship gone quiet", () => {
    expect(coolingOff(thread(40, 1, 90), NOW)).toBeNull();
  });

  test("too little history says nothing", () => {
    expect(coolingOff(thread(3, 7, 200), NOW)).toBeNull();
  });
});
