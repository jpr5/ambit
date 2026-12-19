/**
 * Facts about a person: a birthday, family, a preference, where they live.
 *
 * A fact is captured from a conversation, an import, or typed by the person. Each one keeps where it
 * came from, and removing one is final: the same fact from the same source is never captured again.
 * {@link factKey} is what makes "the same fact" precise.
 */
import type { FactKind } from "./model";

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function monthNumber(word: string): number | null {
  const lower = word.toLowerCase().replace(/\.$/, "");
  if (lower.length < 3) return null;
  const index = MONTHS.findIndex((month) => month.startsWith(lower));
  return index === -1 ? null : index + 1;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function formatDate(
  year: number | null,
  month: number,
  day: number,
): string | null {
  if (month < 1 || month > 12 || day < 1) return null;
  const max =
    month === 2 && year !== null && !isLeap(year)
      ? 28
      : (DAYS_IN_MONTH[month - 1] ?? 0);
  if (day > max) return null;
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return year === null
    ? `--${mm}-${dd}`
    : `${String(year).padStart(4, "0")}-${mm}-${dd}`;
}

/**
 * A date as `YYYY-MM-DD`, or `--MM-DD` when the year is unknown (the form vCard uses), or null.
 *
 * Accepts ISO dates and timestamps, vCard's `--MMDD` and `--MM-DD`, compact `YYYYMMDD`, and written
 * dates such as "March 3", "3 March 1985" and "Mar 3, 1985". Never guesses between day-first and
 * month-first numeric dates like 03/04: those return null.
 */
export function normalizeDate(raw: string): string | null {
  const text = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(text);
  if (m) return formatDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (m) return formatDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^--(\d{2})-?(\d{2})$/.exec(text);
  if (m) return formatDate(null, Number(m[1]), Number(m[2]));
  // "March 3", "March 3, 1985", "Mar 3rd 1985"
  m = /^([A-Za-z.]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/.exec(text);
  if (m) {
    const month = monthNumber(m[1] ?? "");
    return month
      ? formatDate(m[3] ? Number(m[3]) : null, month, Number(m[2]))
      : null;
  }
  // "3 March", "3 March 1985", "3rd of March"
  m =
    /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z.]+),?(?:\s+(\d{4}))?$/.exec(
      text,
    );
  if (m) {
    const month = monthNumber(m[2] ?? "");
    return month
      ? formatDate(m[3] ? Number(m[3]) : null, month, Number(m[1]))
      : null;
  }
  return null;
}

const DATED: ReadonlySet<FactKind> = new Set(["birthday", "anniversary"]);

/**
 * A fact's value as it is stored and shown: dates normalised, whitespace tidied. Null when a dated
 * fact's value is not a date.
 */
export function normalizeFactValue(
  kind: FactKind,
  value: string,
): string | null {
  if (DATED.has(kind)) return normalizeDate(value);
  // Notes keep their lines; everything else is one line.
  const tidy =
    kind === "note"
      ? value
          .replace(/\r\n?/g, "\n")
          .replace(/[^\S\n]+/g, " ")
          .replace(/ *\n */g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim()
      : value.replace(/\s+/g, " ").trim();
  return tidy === "" ? null : tidy;
}

/**
 * What makes two facts the same fact: the kind and the value, ignoring case and spacing. For dates,
 * the month and day: "March 3", "--03-03" and "1985-03-03" are the same birthday.
 */
export function factKey(kind: FactKind, value: string): string | null {
  const normal = normalizeFactValue(kind, value);
  if (normal === null) return null;
  if (DATED.has(kind)) return `${kind}:--${normal.slice(-5)}`;
  return `${kind}:${normal.replace(/\s+/g, " ").toLowerCase()}`;
}

/** Whether `candidate` says more than `current` about the same date: it has the year. */
export function isMoreSpecificDate(
  current: string,
  candidate: string,
): boolean {
  return current.startsWith("--") && !candidate.startsWith("--");
}
