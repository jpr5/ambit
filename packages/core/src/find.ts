/**
 * Finding people by what is known about them, and judging how well two people know each other from
 * the mail and meetings they were on together.
 */
import { foldText } from "./normalize";

/**
 * Whether a text mentions a phrase: every word of it, in any order, as whole words. A word of four
 * letters or more also finds its longer forms, so "design" finds "designers" and "Lima" does not
 * find "climate".
 */
export function mentions(text: string, phrase: string): boolean {
  const words = foldText(text).split(" ");
  const wanted = foldText(phrase).split(" ").filter(Boolean);
  return (
    wanted.length > 0 &&
    wanted.every((w) =>
      words.some((word) => word === w || (w.length >= 4 && word.startsWith(w))),
    )
  );
}

/** Whether a place someone lives or works in names one of these places, word for word. */
export function namesPlace(location: string, place: string): boolean {
  const wanted = foldText(place);
  return wanted !== "" && ` ${foldText(location)} `.includes(` ${wanted} `);
}

/**
 * The most people, besides the user, on one message or meeting for it to say that two of them know
 * each other. Twelve people on a call may never have spoken.
 */
export const MAX_SHARED = 8;

export type SharedEvent = {
  kind: "email" | "meeting";
  at: number;
  /** Everyone on it besides the user. */
  people: readonly string[];
};

export type SharedContact = {
  meetings: number;
  emails: number;
  last: number;
  /** How much it says they know each other: a small meeting most, a mail to many least. */
  weight: number;
};

/**
 * Who a person was on mail and in meetings with, and how much that says. Only what the user was on
 * too, so it is a floor: they may know many more people.
 */
export function sharedContacts(
  events: readonly SharedEvent[],
  personId: string,
): Map<string, SharedContact> {
  const found = new Map<string, SharedContact>();
  for (const event of events) {
    const people = new Set(event.people);
    if (!people.has(personId) || people.size < 2 || people.size > MAX_SHARED)
      continue;
    const weight = (event.kind === "meeting" ? 2 : 1) / (people.size - 1);
    for (const id of people) {
      if (id === personId) continue;
      const c = found.get(id) ?? { meetings: 0, emails: 0, last: 0, weight: 0 };
      if (event.kind === "meeting") c.meetings++;
      else c.emails++;
      c.last = Math.max(c.last, event.at);
      c.weight += weight;
      found.set(id, c);
    }
  }
  return found;
}

const times = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** In words: what two people were on together. */
export function explainShared(c: SharedContact): string {
  const parts = [
    ...(c.meetings > 0 ? [times(c.meetings, "meeting", "meetings")] : []),
    ...(c.emails > 0 ? [times(c.emails, "email", "emails")] : []),
  ];
  return `on ${parts.join(" and ")} together with you, last ${new Date(c.last).toISOString().slice(0, 10)}`;
}

/** A date as a source gives it: a year, a month or a day. Null for anything else. */
export function normalizeAsOf(raw: string): string | null {
  const text = raw.trim();
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(text);
  if (!m) return null;
  const month = m[2] === undefined ? 1 : Number(m[2]);
  const day = m[3] === undefined ? 1 : Number(m[3]);
  const date = new Date(Date.UTC(Number(m[1]), month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? text
    : null;
}
