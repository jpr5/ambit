/**
 * Mail headers and calendar events into interactions: who you were in touch with, when, and which
 * way.
 *
 * Only headers are read (From, To, Cc, Date, Subject, and the list and auto-reply markers), never
 * message bodies. Bulk and automated mail is skipped, so newsletters and notifications never count as
 * relationships. docs/sync.md lists every rule.
 */
import { normalizeEmail } from "./normalize";

export type Address = { email: string; name: string | null };

/** Decode RFC 2047 encoded words, `=?UTF-8?B?...?=` and `=?ISO-8859-1?Q?...?=`, in a header. */
export function decodeEncodedWords(text: string): string {
  return text
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, "$1") // spaces between encoded words vanish
    .replace(
      /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
      (whole, charset: string, encoding: string, data: string) => {
        try {
          let bytes: Uint8Array;
          if (encoding.toUpperCase() === "B") {
            bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          } else {
            const raw = data
              .replace(/_/g, " ")
              .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
                String.fromCharCode(Number.parseInt(hex, 16)),
              );
            bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
          }
          return new TextDecoder(
            charset.toLowerCase().replace(/\*.*$/, ""),
          ).decode(bytes);
        } catch {
          return whole;
        }
      },
    );
}

/** Split on commas outside quotes, angle brackets and comments. */
function splitAddressList(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let angle = 0;
  let comment = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? "";
    if (char === "\\" && quoted) {
      current += char + (text[i + 1] ?? "");
      i++;
      continue;
    }
    if (char === '"' && comment === 0) quoted = !quoted;
    else if (!quoted && char === "<") angle++;
    else if (!quoted && char === ">") angle = Math.max(0, angle - 1);
    else if (!quoted && char === "(") comment++;
    else if (!quoted && char === ")") comment = Math.max(0, comment - 1);
    if (char === "," && !quoted && angle === 0 && comment === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * The addresses in a From, To or Cc header: `Name <a@b>`, `"Last, First" <a@b>`, bare `a@b`, and
 * groups such as `Team: a@b, c@d;`. Anything that is not an address is dropped.
 */
export function parseAddressList(header: string): Address[] {
  // Groups: "Name: a, b;" holds addresses; an empty group ("undisclosed-recipients:;") holds none.
  const flattened = decodeEncodedWords(header).replace(
    /(^|,)\s*[^,:<>"]+:([^;]*);/g,
    (_m, lead: string, members: string) => `${lead}${members}`,
  );
  const found: Address[] = [];
  for (const part of splitAddressList(flattened)) {
    const angled = /^(.*)<([^<>]+)>\s*(?:\(.*\))?$/.exec(part);
    const rawEmail = angled
      ? (angled[2] ?? "")
      : part.replace(/\(.*\)/g, "").trim();
    const email = normalizeEmail(rawEmail);
    if (!email) continue;
    let name = angled
      ? (angled[1] ?? "").trim()
      : (/\(([^)]*)\)/.exec(part)?.[1] ?? "").trim();
    if (name.startsWith('"') && name.endsWith('"'))
      name = name.slice(1, -1).replace(/\\(.)/g, "$1");
    name = name.trim();
    if (name === "" || normalizeEmail(name) !== null)
      found.push({ email, name: null });
    else found.push({ email, name });
  }
  return found;
}

/** Local parts that mean a machine, not a person. */
const AUTOMATED =
  /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|bounces?|newsletters?|automated|alerts?|calendar-notification)([+.-].*)?$/;

/** Whether an address belongs to a machine rather than a person. */
export function isAutomatedAddress(email: string): boolean {
  const local = email.slice(0, email.indexOf("@"));
  return (
    AUTOMATED.test(local) ||
    /(^|[.-])(noreply|no-reply)([.-]|$)/.test(
      email.slice(email.indexOf("@") + 1),
    )
  );
}

/**
 * Local parts of shared and role mailboxes: a team, a function or a desk, not one person. The
 * standard names (RFC 2142) and the ones companies most often use. Mail copied to your team's
 * privacy@ or sent to a vendor's support@ is not a relationship with someone.
 */
const SHARED =
  /^(info|contact|contactus|hello|hi|team|office|admin|administrator|support|supportmail|help|helpdesk|service|customerservice|customer-service|care|sales|marketing|billing|accounting|accounts|finance|invoices?|payments|ops|operations|devops|engops|it|security|privacy|legal|compliance|dpo|gdpr|data-?protection|unsubscribe|abuse|hostmaster|webmaster|noc|dmarc|hr|people|careers|jobs|recruiting|talent|press|media|pr|partners|partnerships|feedback|enquiries|inquiries|events|community|all|all-?hands|everyone|everybody|staff|notetaker|note-taker|billdept|(?:[a-z]+-)?docket(?:ing)?)([+].*)?$/;

/** Note-taking bots that join meetings under a person's name. */
const MEETING_BOTS = new Set(["fred@fireflies.ai"]);

/**
 * A meeting room invited as an ordinary account: a place and a number, such as `boston-1`. Calendars
 * mark a room only when it was set up as one.
 */
const NUMBERED_ROOM = /^\p{L}+-\d{1,2}$/u;

/** Whether an address is a shared or role mailbox rather than one person's. */
export function isSharedMailbox(email: string): boolean {
  return (
    SHARED.test(email.slice(0, email.indexOf("@")).toLowerCase()) ||
    MEETING_BOTS.has(email.toLowerCase())
  );
}

/** Whether an address can stand for a person in your network. */
export function isPersonAddress(email: string): boolean {
  return !isAutomatedAddress(email) && !isSharedMailbox(email);
}

/**
 * A name read off an address shaped like first.last, first_last or first-last (two or three parts,
 * letters only, none a lone initial), or null. Only a guess: it is shown as one and never stored, so
 * a real name from a contact or a message always takes its place.
 */
export function guessNameFromAddress(email: string): string | null {
  if (!isPersonAddress(email)) return null;
  const local = email.slice(0, email.indexOf("@")).replace(/[+].*$/, "");
  const parts = local.split(/[._-]/);
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((part) => /^\p{L}{2,}$/u.test(part))) return null;
  return parts
    .map(
      (part) =>
        `${part[0]?.toLocaleUpperCase() ?? ""}${part.slice(1).toLocaleLowerCase()}`,
    )
    .join(" ");
}

/** The name to show for someone: theirs, or one guessed from their address and marked as a guess. */
export function shownName(
  name: string | null | undefined,
  email: string | null | undefined,
): { name: string; guessed: boolean } | null {
  if (name) return { name, guessed: false };
  const guess = email ? guessNameFromAddress(email) : null;
  return guess ? { name: guess, guessed: true } : null;
}

/** Desks that only answer requests about someone's own data. */
const REQUEST_DESK =
  /^(privacy|dpo|gdpr|data-?protection|unsubscribe)([+].*)?$/;

const REQUEST_SUBJECTS = [
  // A request desk's group puts its name in front of the subject: "Re: [privacy] ...".
  /^(?:(?:re|fwd?|aw|wg)\s*:\s*)*\[(?:privacy|dpo|gdpr|data[- ]?protection|unsubscribe)\]/,
  /\b(?:gdpr|ccpa|cpra|dsgvo)\b.*\b(?:request|demand|erasure|deletion)\b/,
  /\b(?:request|demand|erasure|deletion)\b.*\b(?:gdpr|ccpa|cpra|dsgvo)\b/,
  /\bright to (?:erasure|be forgotten)\b|\bdata subject (?:access )?request\b/,
  /\b(?:delete|erase|close) (?:my|your)\b.{0,40}\b(?:account|data|information)\b/,
  /^(?:(?:re|fwd?|aw|wg)\s*:\s*)*(?:delete|close) account$/,
  /\b(?:account|data|information)\b.{0,20}\b(?:deletion|erasure|closure)\b.{0,20}\brequest\b/,
  /\brequest\b.{0,30}\b(?:account|data|information)\b.{0,20}\b(?:deletion|erasure|closure)\b/,
  /\bunsubscribed from\b|\bunsubscribe me\b|\bstop marketing (?:e-?mails?|messages)\b/,
];

/**
 * Whether mail is the handling of someone's request about their own data: to delete an account, to
 * erase what a company holds, to stop marketing mail. Read from its subject, and from a privacy desk
 * among its recipients. Answering one does not make the sender a contact: they asked to be forgotten.
 */
export function isRequestMail(
  subject: string | null,
  recipients: readonly Address[] = [],
): boolean {
  if (
    recipients.some((r) =>
      REQUEST_DESK.test(r.email.slice(0, r.email.indexOf("@")).toLowerCase()),
    )
  )
    return true;
  const text = subject?.trim().toLowerCase();
  return !!text && REQUEST_SUBJECTS.some((pattern) => pattern.test(text));
}

export type MailRules = {
  /** More counterparts than this makes it a broadcast, not a conversation. */
  maxRecipients: number;
};

export const DEFAULT_MAIL_RULES: MailRules = { maxRecipients: 15 };

export type MailHeaders = {
  /** The provider's id for the message, for de-duplication. */
  id: string;
  /** When it was sent or received, in milliseconds. */
  at: number;
  /** Header name to value. Names are matched without regard to case. */
  headers: Record<string, string>;
  /** Provider labels such as Gmail's SENT, SPAM or CATEGORY_PROMOTIONS, when there are any. */
  labels?: string[];
};

/** An interaction found in mail or a calendar, before it is tied to people. */
export type FoundInteraction = {
  externalId: string;
  kind: "email" | "meeting";
  direction: "sent" | "received" | "both";
  at: number;
  subject: string | null;
  counterparts: Address[];
  /**
   * Whether people not already known may be created from it. Only mail you sent and meetings you
   * attended do: being emailed by someone does not make them part of your network. Nor does
   * answering their request to be deleted or unsubscribed: see {@link isRequestMail}.
   */
  mayCreatePeople: boolean;
};

export type Skipped = { skipped: string };

const SKIP_LABELS = new Set([
  "SPAM",
  "TRASH",
  "DRAFT",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_UPDATES",
  "CATEGORY_FORUMS",
]);

function header(message: MailHeaders, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(message.headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return null;
}

/** What one message says about who you were in touch with, or why it does not count. */
export function interactionFromMail(
  message: MailHeaders,
  myAddresses: ReadonlySet<string>,
  rules: MailRules = DEFAULT_MAIL_RULES,
): FoundInteraction | Skipped {
  const skipLabel = message.labels?.find((label) => SKIP_LABELS.has(label));
  if (skipLabel) return { skipped: `label ${skipLabel}` };
  if (header(message, "List-Id") || header(message, "List-Unsubscribe"))
    return { skipped: "mailing list" };
  const precedence = header(message, "Precedence")?.toLowerCase();
  if (precedence && ["bulk", "list", "junk"].includes(precedence))
    return { skipped: `precedence ${precedence}` };
  const autoSubmitted = header(message, "Auto-Submitted")?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return { skipped: "automatic" };

  const from = parseAddressList(header(message, "From") ?? "")[0];
  if (!from) return { skipped: "no sender" };
  const recipients = [
    ...parseAddressList(header(message, "To") ?? ""),
    ...parseAddressList(header(message, "Cc") ?? ""),
  ];
  const sentByMe =
    myAddresses.has(from.email) || (message.labels?.includes("SENT") ?? false);
  const others = (sentByMe ? recipients : [from]).filter(
    (a) => !myAddresses.has(a.email) && isPersonAddress(a.email),
  );
  const counterparts = [...new Map(others.map((a) => [a.email, a])).values()];
  if (counterparts.length === 0)
    return {
      skipped: sentByMe
        ? "only to yourself or shared mailboxes"
        : "not from a person",
    };
  if (sentByMe && counterparts.length > rules.maxRecipients) {
    return { skipped: `${counterparts.length} recipients` };
  }
  const rawSubject = header(message, "Subject");
  const subject = rawSubject
    ? decodeEncodedWords(rawSubject).trim() || null
    : null;
  return {
    externalId: message.id,
    kind: "email",
    direction: sentByMe ? "sent" : "received",
    at: message.at,
    subject,
    counterparts,
    mayCreatePeople: sentByMe && !isRequestMail(subject, recipients),
  };
}

export type CalendarAttendee = {
  email: string;
  name?: string | null;
  self?: boolean;
  resource?: boolean;
  /** accepted, declined, tentative or needsAction, as calendars write them. */
  response?: string | null;
  organizer?: boolean;
};

export type CalendarEvent = {
  id: string;
  status?: string | null;
  /** Start in milliseconds, or null for an all-day event. */
  start: number | null;
  title?: string | null;
  attendees: CalendarAttendee[];
};

export type MeetingRules = { maxAttendees: number };

export const DEFAULT_MEETING_RULES: MeetingRules = { maxAttendees: 15 };

/** An attendee's name, or null when there is none or the calendar only repeats their address. */
function attendeeName(name: string | null | undefined): string | null {
  const text = name?.trim();
  return text && normalizeEmail(text) === null ? text : null;
}

/** What one calendar event says about who you met, or why it does not count. */
export function interactionFromEvent(
  event: CalendarEvent,
  myAddresses: ReadonlySet<string>,
  rules: MeetingRules = DEFAULT_MEETING_RULES,
): FoundInteraction | Skipped {
  if (event.status === "cancelled") return { skipped: "cancelled" };
  if (event.start === null) return { skipped: "all-day" };
  const isMe = (a: CalendarAttendee) =>
    a.self === true || myAddresses.has(normalizeEmail(a.email) ?? "");
  const me = event.attendees.find(isMe);
  if (me?.response === "declined") return { skipped: "you declined" };
  const people = event.attendees.filter(
    (a) => !isMe(a) && !a.resource && a.response !== "declined",
  );
  if (people.length === 0) return { skipped: "nobody else" };
  if (people.length > rules.maxAttendees)
    return { skipped: `${people.length} attendees` };
  const counterparts = people.flatMap((a) => {
    const email = normalizeEmail(a.email);
    return email &&
      isPersonAddress(email) &&
      !NUMBERED_ROOM.test(email.slice(0, email.indexOf("@")))
      ? [{ email, name: attendeeName(a.name) }]
      : [];
  });
  if (counterparts.length === 0) return { skipped: "nobody else" };
  return {
    externalId: event.id,
    kind: "meeting",
    direction: "both",
    at: event.start,
    subject: event.title?.trim() || null,
    counterparts,
    mayCreatePeople: true,
  };
}
