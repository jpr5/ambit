/**
 * How strong a relationship is, from who you email and meet with, and why.
 *
 * Three parts, each between 0 and 1 (docs/scoring.md has the reasoning):
 * - recency: how lately you were in touch, halving every 90 days;
 * - frequency: how often, over the past year, with recent contact counting more and meetings counting
 *   double, on a log scale up to a ceiling, so a hundred meetings still score above forty;
 * - two-way: whether contact goes both ways. Email you only send, or only receive, scores low; a
 *   meeting counts as both; one side writing up to twice as much as the other is still fully two-way.
 *
 * The score is their weighted average, from 0 to 100. Interactions dated in the future (a meeting
 * next week) are not counted: they have not happened yet.
 */

const DAY = 86_400_000;

export type Interaction = {
  /** When it happened, in milliseconds since the Unix epoch. */
  at: number;
  kind: "email" | "meeting";
  /** For email, who wrote it. A meeting is "both". */
  direction: "sent" | "received" | "both";
};

export type ScoreSettings = {
  weights: { recency: number; frequency: number; twoWay: number };
  recencyHalfLifeDays: number;
  frequencyHalfLifeDays: number;
  /** The weighted count of interactions at which frequency reaches 1, on a log scale. */
  frequencyCeiling: number;
  /** The ratio of the smaller side to the larger at which contact counts as fully two-way. */
  twoWayFull: number;
  meetingWeight: number;
  windowDays: number;
};

export const DEFAULT_SCORE_SETTINGS: ScoreSettings = {
  weights: { recency: 0.4, frequency: 0.4, twoWay: 0.2 },
  recencyHalfLifeDays: 90,
  frequencyHalfLifeDays: 180,
  frequencyCeiling: 200,
  twoWayFull: 0.5,
  meetingWeight: 2,
  windowDays: 365,
};

export type RelationshipScore = {
  /** 0 to 100. */
  score: number;
  parts: { recency: number; frequency: number; twoWay: number };
  /** The most recent interaction that has happened, or null. */
  lastContact: number | null;
  /** Counts within the window, for the explanation. */
  window: {
    days: number;
    emailsSent: number;
    emailsReceived: number;
    meetings: number;
  };
};

const round = (value: number, places = 3) =>
  Math.round(value * 10 ** places) / 10 ** places;

/** Score one relationship as of `now`. */
export function scoreRelationship(
  interactions: readonly Interaction[],
  now: number,
  settings: ScoreSettings = DEFAULT_SCORE_SETTINGS,
): RelationshipScore {
  const past = interactions.filter((i) => i.at <= now);
  // A loop, not Math.max(...): years of mail can be more arguments than the stack allows.
  let lastContact: number | null = null;
  for (const i of past)
    if (lastContact === null || i.at > lastContact) lastContact = i.at;
  const recency =
    lastContact === null
      ? 0
      : 0.5 ** ((now - lastContact) / DAY / settings.recencyHalfLifeDays);

  const windowStart = now - settings.windowDays * DAY;
  const inWindow = past.filter((i) => i.at >= windowStart);
  let weighted = 0;
  let emailsSent = 0;
  let emailsReceived = 0;
  let meetings = 0;
  for (const i of inWindow) {
    const decay = 0.5 ** ((now - i.at) / DAY / settings.frequencyHalfLifeDays);
    weighted += decay * (i.kind === "meeting" ? settings.meetingWeight : 1);
    if (i.kind === "meeting") meetings++;
    else if (i.direction === "sent") emailsSent++;
    else if (i.direction === "received") emailsReceived++;
    else {
      emailsSent++;
      emailsReceived++;
    }
  }
  const frequency = Math.min(
    1,
    Math.log1p(weighted) / Math.log1p(settings.frequencyCeiling),
  );

  const outward = emailsSent + meetings;
  const inward = emailsReceived + meetings;
  const twoWay =
    Math.max(outward, inward) === 0
      ? 0
      : Math.min(
          1,
          Math.min(outward, inward) /
            Math.max(outward, inward) /
            settings.twoWayFull,
        );

  const { weights } = settings;
  const total = weights.recency + weights.frequency + weights.twoWay;
  const score =
    total <= 0
      ? 0
      : Math.round(
          (100 *
            (weights.recency * recency +
              weights.frequency * frequency +
              weights.twoWay * twoWay)) /
            total,
        );

  return {
    score,
    parts: {
      recency: round(recency),
      frequency: round(frequency),
      twoWay: round(twoWay),
    },
    lastContact,
    window: { days: settings.windowDays, emailsSent, emailsReceived, meetings },
  };
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** A UTC calendar date, YYYY-MM-DD. Hosts show it in the person's own time zone and words. */
function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * One sentence saying why a score is what it is. `historyStart` is when the mail and meetings held
 * begin, when that is inside the window: the counts then cover only that much, and the sentence says
 * so rather than "the past year".
 */
export function explainScore(
  result: RelationshipScore,
  historyStart: number | null = null,
): string {
  const { emailsSent, emailsReceived, meetings, days } = result.window;
  if (result.lastContact === null) return "No email or meetings yet.";
  const emails = emailsSent + emailsReceived;
  const period =
    historyStart !== null
      ? `since ${isoDate(historyStart)}, as far back as Ambit's mail and meetings go`
      : days === 365
        ? "the past year"
        : `the past ${days} days`;
  const counts: string[] = [];
  if (meetings > 0) counts.push(plural(meetings, "meeting", "meetings"));
  if (emails > 0) {
    counts.push(
      `${plural(emails, "email", "emails")} (you wrote ${emailsSent}, they wrote ${emailsReceived})`,
    );
  }
  const activity =
    counts.length > 0
      ? `${counts.join(" and ")} in ${period}`
      : `Nothing in ${period}`;
  return `${activity}; last in touch ${isoDate(result.lastContact)}.`;
}

export type CoolingSettings = {
  /** Interactions needed in the lookback before a gap means anything. */
  minInteractions: number;
  /**
   * How long, from first contact to last, the relationship must have run: a few busy weeks with a
   * vendor are a finished project, not a relationship gone quiet.
   */
  minSpanDays: number;
  /** How many times the usual gap counts as going cold. */
  gapFactor: number;
  /** Never cold before this many quiet days, however often you usually talk. */
  minQuietDays: number;
  lookbackDays: number;
};

export const DEFAULT_COOLING_SETTINGS: CoolingSettings = {
  minInteractions: 4,
  minSpanDays: 90,
  gapFactor: 3,
  minQuietDays: 60,
  lookbackDays: 730,
};

export type Cooling = {
  /** The median number of days between interactions in the lookback. */
  usualGapDays: number;
  /** Days since the last interaction. */
  quietDays: number;
  lastContact: number;
};

/**
 * Whether a relationship is going cold: you used to be in touch regularly, and the silence now is
 * several times longer than your usual gap. Null when it is not, or when there is too little history
 * to say.
 */
export function coolingOff(
  interactions: readonly Interaction[],
  now: number,
  settings: CoolingSettings = DEFAULT_COOLING_SETTINGS,
): Cooling | null {
  const since = now - settings.lookbackDays * DAY;
  const times = interactions
    .map((i) => i.at)
    .filter((at) => at <= now && at >= since)
    .sort((a, b) => a - b);
  if (times.length < settings.minInteractions) return null;
  if (((times.at(-1) ?? 0) - (times[0] ?? 0)) / DAY < settings.minSpanDays)
    return null;
  const gaps = times.slice(1).map((at, i) => (at - (times[i] ?? at)) / DAY);
  const sorted = [...gaps].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const usualGapDays =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  const lastContact = times.at(-1) ?? now;
  const quietDays = (now - lastContact) / DAY;
  const threshold = Math.max(
    settings.minQuietDays,
    settings.gapFactor * usualGapDays,
  );
  if (quietDays < threshold) return null;
  return {
    usualGapDays: round(usualGapDays, 1),
    quietDays: Math.floor(quietDays),
    lastContact,
  };
}

/** One sentence saying why a relationship looks like it is going cold. */
export function explainCooling(cooling: Cooling): string {
  const usual = Math.max(1, Math.round(cooling.usualGapDays));
  return `You were usually in touch every ${plural(usual, "day", "days")}; it has been ${plural(cooling.quietDays, "day", "days")} since ${isoDate(cooling.lastContact)}.`;
}
